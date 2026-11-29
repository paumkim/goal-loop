// Conditions that name production of a thing: tests/files/merges/commits/artifacts. Used by the zero-tool
// met-rejection in evaluate(); "all tests pass" included — met with zero tool use is never accepted for these.
export const PRODUCING_CONDITION = /\b(tests?|files?|merge|merged|commit|create|created|implement|write|fix|build|refactor)\b/i
