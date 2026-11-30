# src/core/judging/

Evaluation gate, evaluator identity, judge dispatch, verdict, transcript digest, planner, context size, mirror, failure signatures.

| File | What it is |
| --- | --- |
| `context-size.ts` | Estimates the model-visible context size of a session from loosely typed messages. |
| `evaluation-gate.ts` | The pre-verdict abstention gate. |
| `evaluator-agent.ts` | The fixed, machine-readable report the evaluator emits. |
| `failure-signature.ts` | Repeated failure-signature detection for goal evaluations. |
| `judge-dispatch.ts` | The single dispatch point for judge text. |
| `mirror.ts` | Last-resort convergence file: a byte copy of the newest goal snapshot, written by the server plugin on every `changed` emission and read by the TUI… |
| `planner.ts` | Arm-time planner facade: role helpers and the plan completion-kind marker (no planner agent). |
| `transcript.ts` | Renders session context into a compact, evidence-first digest for an independent evaluator. |
| `verdict.ts` | Novelty / advancement gate, decidable from the verdict text alone. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
