# src/core/

Pure, stateless logic: parsing, config, prompts, errors, telemetry and view-model helpers. No loop state.

| Folder | What lives there |
| --- | --- |
| `foundation/` | Startup workflow, config, shared types, workspace lifecycle, the serial queue and abortable sleep. |
| `coordinator/` | Coordinator identity and wait, changed paths, advancement ledger, merge-wake failed checks, RPC narrows and git inspection. |
| `telemetry/` | File log, learning-journal read path, outcome telemetry and TODO triage. |
| `ui/` | Formatting, stripe text and the RPC pump. |
| `errors/` | Public error surface: value/message formatting, user-facing error text and the provider re-exports. |
| `provider/` | What a provider said and how long it said to wait. |
| `parse/` | Boolean, work-trigger and sponsored-block parsers. |
| `prompts/` | Prompt builders by audience. |
| `credentials/` | `@api` directive parsing, AES-256-GCM provider key encryption, request shaping/auth headers and credential redaction. |

| Public facade | Re-exports |
| --- | --- |
| `parse.ts` | `parse/` |
| `credentials/index.ts` | `credentials/` |

Folders here carry no generated per-folder `README.md` indexes; this hand-written map is the entry point. Open this README first; open a file second.