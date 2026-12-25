# Harness providers — support plan and capability record

goal-loop's OpenCode integration is the Tier A plugin in `src/plugin/`; this page is the plan for
the other coding-agent harnesses and the honest record of what each target can do today.
"Supported" below always means a named tier with tested behavior — never a bare provider row.
The OpenCode plugin no longer registers a `/goal` command (the host ships its own native one);
the harness package's own `arm`/`goal` commands are a separate surface described below.

## Terms

- **Harness**: the coding agent that owns the session (OpenCode, Claude Code,
  Codex, Pi, Kilo Code, Cline, Kiro CLI). One canonical word; do not call a
  harness a host, backend, or runtime.
- **Harness provider**: goal-loop's adapter for one harness — detection,
  headless generation, hook dialect, install plan. One per harness id in
  `packages/harness/src/providers/`.
- **Tier A (native)**: goal-loop runs in-process in the harness (OpenCode
  plugin, Pi extension). Turn-end, continuation, and session context are real
  harness signals.
- **Tier B (hook)**: the harness fires a lifecycle hook at turn end and lets
  the hook continue the turn (Claude Code `Stop`, Codex `Stop`). A goal-loop
  hook handler judges the finished turn and blocks/allow-stops in the
  harness's own decision dialect.
- **Tier C (external driver)**: no usable turn-end continuation. The
  `harness goal` command drives the loop from outside: one headless worker
  generation per turn, one headless evaluator generation per turn, until the
  evaluator returns `met`, `impossible`, or the turn cap. Every Tier B/C
  harness also gets Tier C — it is the portable fallback and the smoke path.

## Current coupling (what changes and what does not)

- `src/plugin/`, `src/plugin/host-adapters.ts`: OpenCode v2
  plugin wiring. **Unchanged.** Tier A for OpenCode is the existing plugin;
  the provider only describes it and drives it headlessly for Tier C.
- `src/runtime/ports.ts`: already host-agnostic. **Unchanged.**
- `bin/goal-loop.mjs`: OpenCode installer. **Unchanged**; `harness install`
  is a separate, smaller installer for the new providers.
- New: `packages/harness/` — provider contract, registry, detection,
  headless runner/parsers, install plans, hook handler, external driver,
  CLI, and the Pi extension. A separate package so the `src/` boundary graph
  is untouched.

## Provider contract

Each provider is a pure descriptor plus two pure functions; process execution
lives in one shared runner, so every command builder and output parser is
unit-testable with recorded fixtures and no live binary.

```ts
interface HarnessProvider {
  id: HarnessId;                 // "opencode" | "claude-code" | "codex" | "pi" | "kilo" | "cline" | "kiro" | "oh-my-pi"
  displayName: string;
  binaries: string[];            // detection probes, first hit wins
  versionArgs: string[];         // argv for the doctor version probe
  compatibility?: {              // optional CLI version floor; no floor for other providers
    minimumVersion?: string;     // OpenCode: "2.0.29"
  };
  capabilities: {
    nativeExtension: boolean;    // Tier A in-process integration exists
    stopHook: boolean;           // Tier B: hook can continue the turn
    journalHooks: boolean;       // file hooks journal goal state but cannot continue the turn (Cline only)
    headless: boolean;           // Tier C generation CLI exists
    evaluatorNoTools: boolean;   // headless flag disables tools for the judge
    sessionResume: boolean;      // headless runs can resume a session
  };
  instructionFiles: string[];    // project files the shared instruction block merges into
  generateCommand(req): { file: string; args: string[] };
  parseGenerateOutput(stdout: string): string;   // throws on error records
  renderStopDecision(decision): string;          // hook stdout dialect
  installPlan(scope, roots): InstallFile[];      // write | json-merge | append-block
}
```

Detection is data, not guessing: a harness counts as detected when its binary
is on `PATH` (config-dir presence is reported as a hint only). `doctor`
probes `--version` per provider and reports, never repairs.

### Compatibility checks

Each compatibility check evaluates the detected binary and its detailed version
probe. In the manual doctor report, a missing binary is `incompatible`; a failed
or unparseable probe is `unknown`; a successful probe with a parseable version
can be `compatible`.
OpenCode additionally requires `>=2.0.29`, so an older version is
`incompatible` and a prerelease of that release is below the floor. Providers
without a declared floor get the binary and version-probe checks only. A
nonzero probe is never called compatible even when its output looks like a
version.

Human `doctor` output retains the existing `ok (<version>)` and `not on PATH`
lines, then shows `compatibility: <status>` and indented named check results
with remediation. JSON retains the existing report fields and adds a
`compatibility` object containing `status` and `checks`. Selecting one provider
with `doctor --harness <id>` exits 1 for missing, incompatible, or unknown
compatibility; without `--harness`, the all-provider report is informational
and exits 0. These compatibility checks inspect the CLI/provider only: they do
not check plugin installation, modify installs, or run live generation.

The automatic `check:harness-compatibility` gate composes that detection and
bounded probe without invoking `harness.mjs` or generation. It runs in the main
check chain and as the maintain belt's `compatibility` step. Missing optional
providers are informational/skipped; when none are detected, the gate prints a
skipped message and exits 0. A detected incompatible or unknown provider prints
its named check messages and remediation and makes the gate exit 1.

`goal-loop status` automatically prints the OpenCode compatibility line from its
existing bounded `opencode --version` probe: versions at or above 2.0.29 are
compatible, older versions are incompatible with upgrade remediation, and
missing, failed, or unparseable probes are unknown. This status line does not
change status's exit code, and install retains its non-blocking old-version
warning.

## Capability matrix (verified 2026-12-10 against installed binaries and vendor docs)

| Harness | Tier | Headless generation | Evaluator no-tools | Live smoke on this machine |
| --- | --- | --- | --- | --- |
| OpenCode v2 (`opencode` 2.5.1) | A (existing plugin) + C | `opencode run --format json` | prompt-only (no flag) | Ran: provider transport down; error-event shapes captured as fixtures |
| Claude Code (`claude`) | B + C | `claude -p --output-format json` | `--tools ""` | Not installed; commands/parsers from vendor docs, fixture-tested |
| Codex (`codex`) | B + C | `codex exec --json` | read-only sandbox | Not installed; vendor-docs JSONL sample is the parser fixture |
| Pi (`pi` 1.7.0) | A (extension, this change) + C | `pi -p --mode json` | `--no-tools` | **Passed**: final text reconstructed from `message_end` records |
| Kilo Code (`kilo` 7.4.16 installed; 7.10.0 isolated repro) | C | `kilo run --format json` | prompt-only | 7.4.16 **hangs with no output** on this machine (3 attempts, `--auto`, logs); 7.10.0 passed the isolated loopback stdin comparison below |
| Cline (`cline` 3.0.74) | C (+ journal hooks) | `cline --json "<prompt>"` | prompt-only | Ran: `{"type":"error","message":"cline requires re-authentication."}` — error shape captured live; success record is documented `run_result` (parser fixture-tested, plus `run_aborted` and stderr error records) until a live re-authenticated run |
| Kiro CLI (`kiro-cli` 2.35.1) | C | `kiro-cli chat --no-interactive --output-format stream-json` | prompt-only | **Passed**: final text from `runFinished.data.finalText` |
| Oh My Pi (`omp` 19.8.9) | C (external driver) | `omp -p --no-session --mode json [--model ...] [--no-tools]` | `--no-tools` | **Passed 2026-12-22**: isolated v19.8.9 install with a loopback fake provider; the control project tool wrote markers, while the exact evaluator argv returned final text with neither marker. Parser is Pi's own; real providers and other versions remain unverified |

Tier notes:

- Kilo stdin follow-up (2026-12-21): an isolated official 7.10.0 install, with no credentials and a loopback-only mock provider, ran `kilo run --format json --auto 'Reply with exactly OK.'` with both closed DEVNULL and a launcher-held-open pipe. Both exited 0 without a 30 s timeout and emitted `step_start`, text `OK`, and `step_finish`; stderr was empty. The v7.4.16 hang was not reproduced in this setup, which does not rule out real-provider or other-version failures. Evidence: `docs/improvement-backlog.json` item `kilo-headless-live-repro`.
- Oh My Pi v19.8.9 (2026-12-22): an isolated official
  `@oh-my-pi/pi-coding-agent` 19.8.9 install with local Bun 1.4.4 and a
  loopback-only fake OpenAI-compatible provider ran without credentials.
  The control argv `omp -p --no-session --mode json --tools echo_host echo_host`
  exited 0 and wrote `marker.loaded` plus `marker=hello`. The exact evaluator
  argv `omp -p --no-session --mode json --no-tools echo_host` exited 0, returned
  final text `pong`, and left neither marker nor `marker.loaded`; the project
  tool module was not loaded or called. Evidence: `/tmp/opencode/omp-v19.8.9-smoke.S9bMSD`
  and backlog item `oh-my-pi-evaluator-tool-isolation`. This does not cover real
  providers or other OMP versions.
- Claude Code `Stop` hooks return `{"decision":"block","reason":…}` to
  continue (vendor hooks docs). Claude Code also ships a native `/goal`
  prompt-based Stop hook; the goal-loop hook exists for a file-backed
  condition judged by goal-loop's own evaluator contract.
- Codex `Stop` hooks use the same decision shape; hooks live in
  `.codex/hooks.json` (project, trusted) or `$CODEX_HOME/hooks.json`, and
  non-managed hooks need a one-time trust review (`/hooks`).
- Pi's `agent_before_settle` may append entries and request continuation —
  the native extension evaluates there and continues with a custom message,
  mirroring the vendor docs example.
- Kilo's plugin API is an OpenCode-v1 fork; v2 plugin code does not load
  there. Native Kilo support is future work, stated here instead of faked.
- Cline file hooks (`TaskStart`/`TaskComplete` scripts in the hooks dir)
  cannot continue a finished run in the CLI 3.x protocol we could verify;
  they journal goal state only. Continuation is Tier C.
- Kiro agent files (`.kiro/agents/*.json`) are installed with the shared
  instructions as the agent prompt. Agent `hooks` blocks were probed
  against `kiro-cli agent validate` in four shapes and rejected in all of
  them, so the installed agent carries no hooks and Kiro stays Tier C.
  Live-verified on the reference machine: the installed agent validates
  and lists, a headless generation returns its final text, the Pi
  extension loads in a real Pi run, and the Tier C driver reached `met`
  on turn 1 through real Pi worker+evaluator generations.

## Flows

- **Install** (`harness install --harness <id> [--scope project|global]`):
  instructions merged into the harness's instruction files between
  `<!-- goal-loop:harness:start -->` / `<!-- goal-loop:harness:end -->` markers (append-block, idempotent, user text
  untouched); hook configs merged by exact handler-command identity
  (json-merge: Claude `.claude/settings.json`, Codex `.codex/hooks.json`);
  per-harness scripts written (hook wrapper, Pi extension copy, Kiro agent).
  Every modified file gets a timestamped `.bak-…` sibling first; uninstall
  removes exactly the entries/files install created.
- **Hook mode** (`harness arm --harness <id> "<condition>"`, then the
  harness runs): the Stop hook reads stdin JSON, loads
  `.goal-loop/harness/<id>-state.json`, judges `last_assistant_message` with
  one headless evaluator generation, and renders the provider dialect:
  allow-stop on `met`/`impossible` (state cleared; removal failures surface as errors) or cap (goal paused), block+reason on
  `not_met` (counter incremented; Claude's own 8-continuation cap still
  applies upstream). Unreadable verdicts fail closed: allow-stop with the
  goal paused in state, never an infinite block loop. Cline is the
  journal-only exception: `arm`/`disarm --harness cline` are accepted so
  its `TaskComplete` hook can journal verdicts into the same state file,
  but its hook stdout stays empty — it cannot continue a finished run;
  `harness goal --harness cline` remains the continuation path.
- **Driver mode** (`harness goal --harness <id> "<condition>"`): stateless
  headless turns — worker prompt carries condition + last evaluator reason;
  evaluator prompt carries condition + last worker text. Bounded by
  `--max-turns` (default 8); `met`/`impossible` end the run; unreadable
  verdict counts as `not_met` with reason, twice-unreadable ends `failed`.

## Stopping goal-loop without uninstalling

`goal-loop stop` writes an empty run-state marker and `goal-loop start`
removes it. Every integration checks the markers at load and registers
nothing while one is present, so the OpenCode server and TUI plugins, the Pi
extension, and the harness Stop hooks all go quiet without touching any
installed file or config entry:

```sh
goal-loop stop            # stop everywhere on this machine
goal-loop start           # let it load again
goal-loop stop --project  # stop only this checkout
goal-loop start --project # clear this checkout's marker
goal-loop stop --dry-run  # print what would change; write nothing
goal-loop status          # prints the effective run state and marker paths
```

- Global marker: `$XDG_CONFIG_HOME/goal-loop/stopped` when XDG_CONFIG_HOME
  is absolute, else `~/.config/goal-loop/stopped`. Project marker:
  `<project>/.goal-loop/stopped`. Either marker means stopped; `start` on one
  scope prints a note while the other scope still stops goal-loop.
- It takes effect on the next agent start: a running session keeps its
  already-registered plugin until the harness restarts.
- An armed goal's state is kept. A stopped harness hook allows the stop
  without spending an evaluator generation, so `start` resumes judging on
  the next turn instead of losing the goal.
- The marker is empty and presence is the whole signal. `uninstall` is still
  the way to remove the plugin entry itself; start/stop never edit config.

## Verification

- Unit: every provider's command builder and parser against recorded
  fixtures (including the live-captured error shapes above); detection with
  fake PATH/env; install merge idempotency + uninstall exactness on temp
  trees; hook decisions per dialect; driver loop against a fake generate;
  Pi extension handlers driven by a fake Pi API.
- Live (this machine): `doctor` for all providers; `generate` smoke for Pi
  and Kiro (expected pass), OpenCode/Kilo/Cline attempted and recorded
  above. Oh My Pi v19.8.9 passed the isolated loopback control/evaluator
  smoke described above. Claude Code and Codex smokes require installations
  this machine does not have — stated, not skipped silently.
- Gates: per-package tests, `bun run check` in full. The bloat budget caps
  are raised in this change by exactly the measured growth (reviewed-diff
  path the gate documents).

## Non-goals

- No native Kilo/Cline/Kiro in-process plugin (APIs verified insufficient or
  divergent; Tier C is the honest support level).
- No omp claims beyond the pinned v19.8.9 loopback smoke: Oh My Pi still reuses Pi's parser, and real providers and other versions are not covered.
- No change to the OpenCode plugin or harness installation behavior; the standalone CLI's status compatibility line is additive and install remains non-blocking.
