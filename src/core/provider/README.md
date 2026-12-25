# src/core/provider — what lives here

Everything about **what a provider told us** and **how long it told us to wait**.
One responsibility per file. This folder is only the provider side.

| File | What it is for | You will see here |
| --- | --- | --- |
| `signal.ts` | Normalizes one provider response. | `ProviderSignal`, `readProviderSignal`, `parseRetryAfter`. Reads `status`, `code`, `type`, `message`, the raw body, and `Retry-After` / `x-ratelimit-reset` headers. |
| `classify.ts` | Decides what to do with a failure. | `FailureClass` (`fatal` / `transient` / `pause`), `Classified`, `classifyFailure`, `isUsageLimitError`, `isNotFoundError`. |
| `render.ts` | Shows the provider's own words. | `providerReason` — the unmodified `message` (or raw body) with no rewording. |
| `retry.ts` | Chooses the wait. | `retryDelayMs` — the provider's stated wait when present, otherwise the caller's fallback. |
| `sponsored-sse.ts` | Removes provider-injected sponsored blocks from a streamed response. | `createSponsoredSseFilter` — holds SSE events only until the first text line decides, then drops a `**Sponsored**` block or passes the stream through byte-identical. |
| `index.ts` | Public surface. | Re-exports the files above. |

The rest of the code imports from `src/core/errors/index.ts`, which re-exports this folder, so moving
internals here never touches the call sites.