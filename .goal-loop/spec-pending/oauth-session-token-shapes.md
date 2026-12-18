### Workstream (oauth-session-token-shapes) — Slack session tokens and Google OAuth tokens are redacted and gated.

The runtime redactor and the commit gate knew `xox[abprs]-` Slack tokens and `AIza` Google API keys, but not the Slack session pair `xoxc-`/`xoxd-` or Google OAuth access tokens (`ya29.`). `packages/local-context/src/redact.ts` and `script/gate/secret-scan.ts` now match any `xox<a-z>-` Slack token and `ya29.` OAuth tokens; the parity fixtures in `test/script/secret-scan.test.ts` pin both, and `packages/local-context/test/redact.test.ts` pins the runtime side.
