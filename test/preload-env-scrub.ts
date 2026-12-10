// Scrub coordinator merge-control switches from the test process environment.
//
// The coordinator test helpers build their child env by spreading
// `process.env` (GIT_ENV), so an ambient COORDINATOR_SKIP_* (or a check-command
// override) in the shell that launched `bun test` would silently disable the
// inner guards those suites pin — the same leak the merged-tree gate scrubs
// for its check child in merge-next.sh. Deleting the switches here, at preload
// time and before any test file captures its env, closes the direct-run path
// too. Per-spawn overrides are unaffected: a test that passes a switch
// explicitly in its child env still sets it.
export const COORDINATOR_CONTROL_ENV_VARS = [
  "COORDINATOR_SKIP_SPEC_WRITE",
  "COORDINATOR_SKIP_CHANGELOG_FOLD",
  "COORDINATOR_SKIP_DOCS_AUTO",
  "COORDINATOR_SKIP_DOCS_WATCH",
  "COORDINATOR_SKIP_TERM_MIGRATION",
  "COORDINATOR_CHECK_CMD",
  "CHECK_COMMAND",
  "COORDINATOR_TEST_FF_FAIL",
] as const

export function scrubCoordinatorControlEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  for (const name of COORDINATOR_CONTROL_ENV_VARS) delete env[name]
  return env
}

scrubCoordinatorControlEnv()
