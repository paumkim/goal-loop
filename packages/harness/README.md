# harness

Harness providers for goal-loop: detection, headless generation, hook
dialects, install plans, and an external goal driver for coding-agent
harnesses beyond OpenCode v2. The full plan and capability record is
[`docs/harness-providers.md`](../../docs/harness-providers.md); this README
is the command reference.

## Commands

```bash
bun packages/harness/bin/harness.mjs list
bun packages/harness/bin/harness.mjs detect [--json]
bun packages/harness/bin/harness.mjs doctor [--harness <id>] [--json]
bun packages/harness/bin/harness.mjs install --harness <id> [--scope project|global] [--dry-run]
bun packages/harness/bin/harness.mjs uninstall --harness <id> [--scope project|global]
bun packages/harness/bin/harness.mjs arm --harness <id> "<condition>"     # hook-mode and Cline journal harnesses
bun packages/harness/bin/harness.mjs disarm --harness <id>                # hook-mode and Cline journal harnesses
bun packages/harness/bin/harness.mjs goal --harness <id> "<condition>"    # driver mode (any headless harness)
bun packages/harness/bin/harness.mjs generate --harness <id> "<prompt>" [--no-tools]
```

`--harness` ids: `opencode`, `claude-code`, `codex`, `pi`, `kilo`,
`cline`, `kiro`, `oh-my-pi`. Omitted, the first harness found on PATH is
used (except `doctor`, which then reports every provider). Requires bun.

### Doctor compatibility checks

`harness doctor` checks CLI/provider compatibility only: it detects the binary,
runs its version probe, and reports named `binary`, `version-probe`, and (when a
provider declares one) `minimum-version` checks. OpenCode requires CLI version
`>=2.0.29`; other providers do not invent a version floor. The human report
keeps the `ok (<version>)` / `not on PATH` lines and adds the compatibility
status plus indented check details and remediation. JSON keeps the existing
fields and adds `compatibility: { status, checks }`, where status is
`compatible`, `incompatible`, or `unknown`.

A selected `doctor --harness <id>` exits 1 for missing, incompatible, or unknown
compatibility; an all-provider doctor report remains informational and exits 0.
These checks do not install a plugin, modify an installation, or run live
generation.

### Automatic compatibility checks

`bun run check:harness-compatibility` runs the same detection, one bounded
detailed version probe per detected provider, and the shared evaluator without
spawning `harness.mjs` or running generation. It is part of the main check chain
and the maintain belt. Missing optional providers are informational/skipped; if
no providers are detected, the gate prints a skipped message and exits 0. A
detected incompatible or unknown provider prints its named checks and remediation
and exits 1; compatible providers pass.

`goal-loop status` also prints an OpenCode compatibility line from its bounded
probe: versions at or above 2.0.29 are compatible, an older version is
incompatible with upgrade remediation, and a missing, failed, or unparseable
probe is unknown. Install's
old-version warning remains non-blocking.

## Tiers

- **A (native)**: OpenCode plugin (existing), Pi extension
  (`pi-extension/goal-loop.ts`, installed by `harness install --harness pi`).
- **B (hook)**: Claude Code and Codex `Stop` hooks judge each finished turn
  and continue it while the goal is not met (`harness arm`).
- **C (driver)**: `harness goal` drives any headless harness from outside
  the session, one worker generation plus one evaluator generation per turn.
  Cline additionally accepts `arm`/`disarm` so its file hooks can journal
  goal state; they cannot continue a finished run.

Per-harness capability flags and live-smoke status live in the evidence
table in `docs/harness-providers.md` — including the honest gaps (Kilo
live run hangs on the reference machine, Cline needs re-authentication,
`oh-my-pi` has a pinned v19.8.9 loopback smoke result; real providers
remain unverified).

## Tests

```bash
cd packages/harness && bun test test
```
