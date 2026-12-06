// Conditions that name production of a thing: files/merges/commits/artifacts and test suites. Used by the
// zero-tool met-rejection in evaluate(); "all tests pass" included — met with zero tool use is never accepted
// for these. A bare `test(s)` is NOT production: in "a test message" it names the message, not a suite to run,
// so test words count only in suite contexts (pass/green/run/suite).
export const PRODUCING_CONDITION =
  /\b(files?|merge|merged|commit|create|created|implement|write|fix|build|refactor)\b|\btests?\s+(?:(?:are\s+)?(?:pass|passing|green|succeed)\w*)|\bpassing\s+tests?\b|\brun\s+(?:the\s+)?tests?\b|\btest\s+suite\b|\b(?:add|create|write)\s+(?:a\s+|an\s+|the\s+)?(?:\w+\s+)?tests?\b/i

// A response-shaped condition's deliverable is the reply text itself, which the judge reads in the digest: a
// zero-tool turn is the legitimate way to satisfy it, so naming a production word ("Write a reply
// confirming…") must not force a wasted worked turn. A hard artifact anywhere in the condition (a file to
// create, a commit to land, a test suite to pass) overrides the response shape — a text reply cannot produce
// those. Live evidence: session ses_db3cd9… ("Respond with a short confirmation that this is a test
// message…") — the judge said met on turn 1, the gate downgraded it over the word "test", and the goal
// burned a second turn plus a second judge generation to land the same met.
const RESPONSE_CONDITION =
  /^\s*(?:please\s+)?(?:respond|reply|answer|confirm|summari[sz]e|report|state|tell|notify|explain|describe|send)\b|\b(?:write|draft|give|provide|post|send)\s+(?:a\s+|an\s+|the\s+|your\s+)?(?:\w+\s+)?(?:reply|response|confirmation|answer|summary|message)\b|\byour\s+(?:reply|response|answer)\b/i
const HARD_ARTIFACT_CONDITION =
  /\b(?:files?|merge[ds]?|commits?|committed|created?|implement\w*|refactor\w*|fix(?:es|ed|ing)?)\b|\btests?\s+(?:(?:are\s+)?(?:pass|passing|green|succeed)\w*)|\bpassing\s+tests?\b|\brun\s+(?:the\s+)?tests?\b|\btest\s+suite\b/i

/** True when a zero-tool turn cannot have produced what the condition names, so a turn-1 `met` is state inspection. */
export function conditionRequiresToolWork(condition: string): boolean {
  if (!PRODUCING_CONDITION.test(condition)) return false
  if (RESPONSE_CONDITION.test(condition) && !HARD_ARTIFACT_CONDITION.test(condition)) return false
  return true
}
