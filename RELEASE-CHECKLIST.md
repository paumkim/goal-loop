> **Do not follow the 1.1.0 steps below.** They are frozen history under the old
> `opencode-goalv2` / `opencode-goal` names — do not rename-and-rerun them. For a current
> release use "Current release procedure" immediately below.

> **2026-11-25 branch synchronization.** `dev` and `main` were merged to a common tip and
> pushed to `origin`, so both branches resolve to the same commit. Integration continues on
> `dev`; releases are promoted from `main` by merging `dev` into it and pushing the merge.
>
> **1.2.0 release (2026-11-19).** The repository is renamed to `paumkim/goal-loop` and
> `package.json` is `1.2.0`. The install specifier is `github:paumkim/goal-loop#v1.2.0`; the
> one-liner now lives on `main`. The pre-rename compatibility surface (the old bin alias,
> package spec and GitHub slug) has since been removed: a config still carrying the old
> specifier must be edited to the current one before upgrading. The 1.1.0-era text below is
> kept as the historical record.

# Release checklist

## Current release procedure
Run from the clean `dev` main checkout. `bun run release` automates every step below:
1. `bun run release patch` (or `minor`, `major`, or an exact `x.y.z`) claims the
   `release-<version>` lease, bumps `version` in `package.json` (the single source of truth for
   release pins), runs `bun run release:prepare` (`version-pins --write`) and `bun run check`,
   adds the release SPEC/changelog pending notes, commits `chore(release): prepare v<version>`,
   and lands on `dev` through the coordinator flow (`claim` → `land --wait`). `--dry-run` prints
   the steps; `bun run docs:once` is run by merge-next on the merged tree.
2. `bun run release publish` promotes: merges `dev` into `main`, tags `v<package.json version>`
   on the merge commit, pushes `main` and the tag to `origin`, and creates the GitHub release.
   It prompts for confirmation (`--yes` for non-interactive, `--dry-run` to print commands).
   Confirm the tag installs via the specifier documented in `docs/install.html`. Releases are
   GitHub-only: do not run `npm publish` or require npm registry credentials.
## Historical record — opencode-goalv2 1.1.0 (do not run)

> **Naming note (2026-11-19, Workstream LXXVIII/LXXIX).** The product, package, plugin id and CLI are
> now `goal-loop`; the CLI file is `bin/goal-loop.mjs`. The pre-rename names in the statements below
> describe the 1.1.0-era artifact and are kept verbatim. Do not re-run these steps under the new names;
> use the current procedure at the top of this file.

Status as of 2026-11-16. Complete as shipped: this is a GitHub-only release. The npm registry publish is
not part of the 1.1.0 release (see step 7, skipped by maintainer decision). The release ships from `aff3a49`
(the merge of the docs release lease into `dev`), tagged in git as `v1.1.0` and published as a GitHub
release; `dev` has since moved past it (proof session merged `3011b6a`) and is not the content of the 1.1.0
artifact.

What is shipped and verified:

- `v1.1.0` tag on `aff3a49` pushed to `origin`; GitHub release `paumkim/opencode-goalv2/releases/tag/v1.1.0`
  carries `opencode-goalv2-1.1.0.tgz` (bundle of 41 files, `shasum 908fb7ce85f8c4555c842648b48583e5682d818e`).
- The tarball installs and runs: anonymous download md5-identical to the packed artifact; `npm i -g` into a
  scratch prefix; `opencode-goal --version` prints `opencode-goal 1.1.0`; `install --dry-run` works in a scratch scope.
- `bun run e2e` against a detached export of the release tree: goal set and achieved in 1 turn,
  evaluator-verified (`status: achieved`).
- GitHub install route documented and verified: `opencode plugin add github:paumkim/opencode-goalv2#v1.1.0`
  (scratch config) — registers the specifier in the global config.
- npm-registry journey rehearsed end-to-end with the published upstream package (`@el4cteo/opencode-goal@1.0.1`)
  in a scratch config + cold `XDG_CACHE_HOME`: `opencode plugin add` resolved it from npmjs.org into
  `<cache>/opencode/npm/@el4cteo/opencode-goal@latest/<hash>/node_modules/...`, and a fresh standalone
  `opencode serve` loaded it per location
  (`loading plugin id=@el4cteo/opencode-goal entrypoint=file:///<cache>/opencode/npm/@el4cteo/opencode-goal@latest/.../index.ts`).
  The machinery `opencode-goalv2` will use once it is on the registry is proven working on this machine.
- `npm publish --access public --dry-run` from the `v1.1.0` checkout: green (prepublishOnly compile+test pass,
  41 files) and prints `+ opencode-goalv2@1.1.0` (dry-run). `npm view opencode-goalv2` returns 404 (name free).
- `npm whoami` on this machine now prints `paukim` (user ran `npm login` on 2026-11-16).

Not pending anything. The npm publish was attempted on 2026-11-16 and rejected with `403 E403` (the
`npm login` session token cannot publish; npm requires an account OTP or a bypass-2fa granular token).
Maintainer decision on 2026-11-16: drop the registry publish from the 1.1.0 release. The canonical install
is the GitHub one — see README and `docs/install.html`. If a registry publish is ever wanted later, the
unblock is unchanged: `npm publish --access public --otp=<code>` or a granular token with bypass-2fa;
`npm publish --access public --dry-run` from the `v1.1.0` tag is green and the package passes the gate.
The v1.1.0 installer writes the bare npm specifier — fixed on `dev` in Workstream BF (registers the
GitHub specifier; uninstall migrates v1.1.0-installed configs), ships in the next release.

## Historical 2026-11-16 evidence snapshot — do not use for current release decisions

- `dev` @ `fd8abb9` (2026-11-17), 907 commits ahead of `origin/main` (`main` @ `1f00860`) — the count drifts by roughly one coordinator bookkeeping merge per workstream; measure with `git rev-list --count origin/main..dev`. Since the 2026-11-16 stamp here, dev gained the EM2 composer-grammar HUD card reframe with the dialog ErrorBoundaries (Workstream EM2), the scrollbar-options root-cause fix for the live dialog crash (Workstream EN), the mount-width card fix (Workstream EO), the cross-process snapshot/re-pull hardening (Workstreams FF/GG/HH), the silent evaluating/waiting flip announces and keep-open dialog refresh (Workstream II), the docs `file:line` → `file · symbol` citation re-anchor with its rewritten reference guard (Workstream III), the first-class EM2 channel routing, the in-modal copy/acknowledge affordances, the EG/EX executable-surface sweeps, a build-tool comment normalization, and the tui recent-terminal re-pull (Workstream VI), along with each workstream's docs/changelog refreshes; none of this is in `main` or the v1.1.0 artifact.
- Feature merge `f26a758` (2026-11-15 16:45) — not contained in `main`, `origin/main`, `upstream/main`, or tag `v1.0.1` (`git merge-base --is-ancestor f26a758 <ref>` fails for each).
- `main` and `origin/main` are both @ `1f00860` (2026-11-15); main is not ahead of the remote. It was merged from dev on 2026-11-15 in two `merge dev into main` commits, so it carries the v1.1.0-era feature work merged into dev earlier that month (including the goal-loop merges), but it does NOT contain the `v1.1.0` tag (`aff3a49`) and is ~907 commits behind dev (`git rev-list --count origin/main..dev`).
- npm: latest is `1.0.1` (published 2026-10-15). The published tarball has 25 files and zero occurrences of `goal-loop` (verified by downloading `@el4cteo/opencode-goal@1.0.1` and grepping).
- GitHub default branch (`origin` HEAD → `main` @ `1f00860`): `opencode plugin add github:paumkim/opencode-goalv2` at the default ref now installs the v1.1.0-era feature work merged on 2026-11-15 (it contains the goal-loop feature), but it is NOT the released `v1.1.0` artifact — it lacks the `v1.1.0` tag content (the installer/`PLUGIN_SPEC` work, Workstream BF and later) and is not dev either. The documented, verified install remains the `#v1.1.0` specifier; the default-branch ref is unsupported and untested as an install source.
- Release artifacts: `.github/workflows/` has only `check.yml` (build/test, no publish); no `CHANGELOG` file; the `v1.1.0` tag IS pushed to `origin` (annotated `f92d1af` → `aff3a49`) alongside `v1.0.1` — it just precedes the dev-only block above. Docs changelog page (`docs/changelog.html`) exists and is git-derived.
- The locally installed plugin is loaded from this repository (`~/.config/opencode/opencode.jsonc`, "Local clone of the goal plugin"), so local sessions run dev code — that is not a release.

## Automated release mechanics (current)

Version pins are no longer bumped by hand: `package.json` is the single source of truth,
`bun run release:prepare` rewrites README, install docs and the CLI fallback from it, and
`bun run check` fails on any drift (`check:version`). `spec-check` computes pack/test counts at
gate time — there is no `<!-- spec-check ... -->` marker to update. See `script/README.md` for
the full gate catalog.

## Historical steps to ship 1.1.0 (do not run — current release is 1.2.0)

1. **Claim the release worktree.** `coordinator claim release-1.1.0 --agent orchestrator --paths package.json,SPEC.md,docs`. Never edit `dev` directly.
2. **Bump** `package.json` `version` `1.0.1` → `1.1.0` (semver minor: new feature, no breaking changes). Confirm `bin` still points at `bin/opencode-goal.mjs` (ships the installer from Workstream AZ).
3. **Refresh docs**: `bun script/gate/docs-watch.ts once` so stamps reflect the release commit; changelog page updates itself from `git log`.
4. **SPEC.md honesty gate**: `bun run check` computes the pack/test counts at gate time via `spec-check`; there is no stored marker to bump. Keep it green (historical note: this step used to require editing a `spec-check` marker in SPEC.md).
5. **Commit** on `wt/release-1.1.0`, `coordinator submit`. Coordinator merge-next lands it on `dev` (do not self-merge).
6. **Land on `main`**: only via the sanctioned path for this repo (open a `dev` → `main` merge through the coordinator/owner's process). Tag `v1.1.0` on the merge commit on `main`. Push `main` and the tag to `origin`.
7. **Publish** — SKIPPED (maintainer decision, 2026-11-16). Attempt on 2026-11-16 failed with `403 E403` (session token from `npm login` has no publish grant). Unblock one of two ways: (a) `npm publish --access public --otp=<code from your authenticator>`; (b) create a granular access token on npmjs.com with publish permission on `opencode-goalv2` and bypass 2fa, then `npm publish --access public`. Verify afterwards: `npm view opencode-goalv2 version` prints `1.1.0`, `npm view opencode-goalv2 dist-tags` points `latest` at it, then run the registry install journey check (step 8 analog with the new package). Note for the fork: this checklist's publish under `@el4cteo/opencode-goal` is superseded — the package ships as unscoped `opencode-goalv2` (the name every artifact now uses).
8. **Verify the GitHub install path** — DONE 2026-11-16 (scratch config; specifier registered). Originally: after `main` and `v1.1.0` are pushed, run from a scratch directory `opencode plugin add github:paumkim/opencode-goalv2@v1.1.0` (or the ref documented in `docs/install.html`) and confirm the installed ref contains `parseGoalLoopDirective` (e.g. `grep -r "goal-loop-188" node_modules/... | head`), and that `/goal-loop-3 test objective` arms a loop with `max="3"`. Note: `docs/install.html` now advertises the v1.1.0 GitHub route (`opencode plugin add github:paumkim/opencode-goalv2#v1.1.0`); the release ships from the `paumkim/opencode-goalv2` fork.
9. **Smoke-test the published package** — registry install path rehearsed with `@el4cteo/opencode-goal@1.0.1` (plugin add → cache layout → `opencode serve` loads it). Re-run against `opencode-goalv2@1.1.0` after step 7. Originally: `npm i -g @el4cteo/opencode-goal@1.1.0` in a scratch prefix, `opencode-goal status`, `opencode-goal install --dry-run`, then one real `/goal-loop-2` cycle under a probe session (`OPENCODE_GOAL_PROBE=1` for anything touching live plugin storage).
10. **Verify the npm tarball** contains the feature and installer: `npm pack @el4cteo/opencode-goal@1.1.0` → `tar tzf` lists `src/core/parse.ts` with `parseGoalLoopDirective` (grep after extract) and `bin/opencode-goal.mjs`.
11. **Do not** rebuild or replace the installed binary at `~/.opencode/bin/opencode`; `opencode plugin add` paths above are config-level only.
12. **Close the loop**: mark the release lease done, update SPEC.md release notes, and record the tag/provenance in the changelog.

## Historical pre-release gate for the 1.1.0 branch (do not run)

- `bun run check` green on the merged tree with these fixes: raw-prompt `maxConditionChars` enforcement (review finding 1), sanitized `invalidCount` echo (finding 3), readable empty-count warning (finding 5), per-iteration toast shows the effective cap (finding 2), legacy records render a real fallback max in `/goal` status (finding 4). Findings 6–8 remain open (documented as acceptable or folded into a hygiene iteration).
- Fresh `bun run check` output must be attached to the release PR before step 6.

## Dev carries ongoing improvements that are NOT for public release yet (maintainer decision 2026-11-16)

- v1.1.0 remains the stable live artifact. Release steps (merge to main, tag, GitHub release, optional npm publish) are to be run only when the maintainer declares a major milestone.
- PLUGIN_SPEC is derived from package.json in dev, so a future release never ships a stale install pin.
