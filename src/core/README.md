# src/core/

Pure, stateless logic: parsing, config, prompts, errors, dossiers, evidence and view-model helpers. No loop state.

| Folder | What lives there |
| --- | --- |
| `foundation/` | Startup workflow, config, constants, shared types, the serial queue and abortable sleep. |
| `judging/` | Evaluation gate, evaluator identity, judge dispatch, verdict, transcript digest, planner, context size, mirror, failure signatures. |
| `coordinator/` | Coordinator identity and wait, changed paths, change risk, RPC narrows and git inspection. |
| `evidence/` | Dossier builders plus the verify / reach / sign / attestation records. |
| `telemetry/` | Learning log, outcome telemetry, history, file log, snapshot cache, TODO triage. |
| `ui/` | Formatting, sanitising, scrollbar, HUD model, dialog keys, find, re-pull, RPC pump, opencode CLI text. |
| `errors/` | Public error surface: value/message formatting plus the provider re-exports. |
| `provider/` | What a provider said and how long it said to wait. |
| `parse/` | `/goal`, `/loop` and boolean parsers. |
| `prompts/` | Prompt builders by audience. |

| Public facade | Re-exports |
| --- | --- |
| `parse.ts` | `parse/` |
| `prompts.ts` | `prompts/` |

Folders here carry no generated per-folder `README.md` indexes; this hand-written map is the entry point. Open this README first; open a file second.