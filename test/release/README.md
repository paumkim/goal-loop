# test/release/

Files in `test/release`.

| File | What it is |
| --- | --- |
| `bin-types.test.ts` | Pins the shipped CLI type declaration (bin/goal-loop.d.mts). |
| `ci-workflow.test.ts` | Pins .github/workflows/check.yml — the CI gate documented in README.md and SPEC.md Workstream D. |
| `cli-installer.test.ts` | Tests for bin/goal-loop.mjs — the install/uninstall CLI for the goal-loop plugin on OpenCode v2. |
| `e2e-lib.test.ts` | Unit tests for the pure decision points of script/release/e2e.ts (extracted to script/release/e2e-lib.ts so they can be pinned without spawning a… |
| `e2e.test.ts` | Spawn-based tests for the failure paths of `script/release/e2e.ts` — the parts that must stop before any server is spawned. |
| `package-integrity.test.ts` | Package integrity: pins package.json to the ACTUAL tarball npm would publish. |
| `version-pins.test.ts` | — |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
