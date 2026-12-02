# packages/local-context/test/

Focused unit + integration tests (`bun test test`).

| File | What it checks |
| --- | --- |
| `redact.test.ts` | Secret redaction; `redactDeep`; extra patterns. |
| `json-parse.test.ts` | Shell-telemetry JSON parsing; timestamp parsing. |
| `ignore.test.ts` | Default + custom ignore rules; sensitive files. |
| `debounce.test.ts` | Rapid-save debounce; noise/sensitive/generated filtering; no content capture. |
| `store.test.ts` | Event writes; WAL; one async writer; FTS5; recency/source/repo/since; payload separate + capped. |
| `retrieval.test.ts` | Hard caps/truncation; snippet; total output; raw-event fetch; filters; output size. |
| `no-secret-leakage.test.ts` | End-to-end no-secret guarantee across DB + all retrieval outputs. |
| `no-automatic-injection.test.ts` | No injection; pure read-only retrieval; data-never-instructions. |
| `mcp.test.ts` | MCP read-only tools; no unsolicited output. |
| `graceful-shutdown.test.ts` | Stop drains writer; socket removal; safe restart; invalid lines. |
| `smoke.test.ts` | Temp repo + temp HOME end-to-end smoke. |
