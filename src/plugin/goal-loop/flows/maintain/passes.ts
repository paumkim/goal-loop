/**
 * Maintain pass rotation: the high-level improvement intents a repeat maintain cycle rotates
 * through. The belt rotates machine checks on an empty hunt; once the belt has been offered
 * once (a repeat pass), the cycle instead owes one bounded pass, chosen here by pass number so
 * successive cycles do different work instead of repeating the same hunt.
 *
 * Each instruction is deliberately short: it replaces the generic feature clause inside
 * `workRecap`, whose whole text must fit the `goal_reset_context` cap (10 lines / 900 chars,
 * setup.ts). Every pass is bounded and evidence-first: it names one unit of work and how that
 * work is proved, so a pass cannot become an open-ended rewrite or manufactured churn.
 */

/** One repeat-cycle improvement: a short id for the recap and one bounded instruction. */
export interface MaintainPass {
  /** Stable short id, shown in the recap as `Pass <id>`. */
  readonly id: string
  /** One bounded instruction, no longer than the feature clause it replaced. */
  readonly instruction: string
}

/**
 * The rotation, in order. The first entry is the first repeat pass (pass 2). Ids are stable:
 * the recap names them and a later pass set may only append, never renumber.
 */
export const MAINTAIN_PASSES: readonly MaintainPass[] = [
  { id: "state-machines", instruction: "map implicit state (flag/timestamp clusters) to one explicit typed state; test every transition." },
  { id: "simplify", instruction: "re-implement one tangled area smaller behind its public surface; pin behavior before and after." },
  { id: "plain-language", instruction: "rewrite one user- or agent-facing text in plain language; short sentences, concrete nouns." },
  { id: "performance", instruction: "measure one hot path, cut its biggest cost with identical output, measure again." },
  { id: "dead-code", instruction: "delete only code proved unreachable (no importer, test, or runtime path); full check after." },
  { id: "property-tests", instruction: "generalize one fixed bug's regression test into a property over the inputs it guards." },
  { id: "executable-text", instruction: "replace agent-facing prose a type, lint, or test can enforce; delete what earns nothing." },
]

/**
 * The pass a repeat cycle owes. Pass 2 is the first repeat and maps to the first entry; later
 * passes wrap. `runs` is the recap's own pass counter, always a finite number at least 1.
 */
export const maintainPassFor = (runs: number): MaintainPass =>
  MAINTAIN_PASSES[(Math.max(2, Math.trunc(runs)) - 2) % MAINTAIN_PASSES.length]!
