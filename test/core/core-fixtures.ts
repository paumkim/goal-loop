import type { CommitPolicy } from "../../src/core/foundation/types.ts"

export const COMMIT: CommitPolicy = { required: true, branch: "dev", reason: "test" }
/** Test-only fixture: the no-git policy is a stub for prompt assertions, not a production export. */
export const NO_COMMIT: CommitPolicy = { required: false, branch: "dev", mode: "direct", reason: "not a git repository" }
