# src/runtime/

Stateful machinery: controller, evaluator, compactor, event router, storage, messaging.

| File | What it is |
| --- | --- |
| `background.ts` | — |
| `compactor.ts` | — |
| `controller.ts` | Re-export facade for the controller folder. |
| `evaluator.ts` | — |
| `events.ts` | Server-event router: fans provider/session events into the controller and background tracker. |
| `messaging.ts` | Minimal agent-to-agent messaging for parallel goal-loop sessions. |
| `ports.ts` | Narrow interfaces the controller depends on. |
| `rpc-handlers.ts` | Structural view of the controller surface the RPC handlers need (GoalController satisfies it). |
| `rpc.ts` | — |
| `session-reports.ts` | Automatic session-report feed. |
| `store.ts` | Re-exported from core/wire.ts (the boundary-validation module) so existing importers and tests keep working. |

| Folder | What lives there |
| --- | --- |
| `controller/` | See `controller/README.md`. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
