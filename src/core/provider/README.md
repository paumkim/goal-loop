# src/core/provider — what lives here

Everything about **what a provider told us** and **how long it told us to wait**.
One responsibility per file. If you are looking for the plugin's own retry schedule, it is
`src/runtime/controller/loop.ts`; this folder is only the provider side.

| File | What it is for | You will see here |
| --- | --- | --- |
| `signal.ts` | Normalizes one provider response. | `ProviderSignal`, `readProviderSignal`, `parseRetryAfter`. Reads `status`, `code`, `type`, `message`, the raw body, and `Retry-After` / `x-ratelimit-reset` headers. |
| `classify.ts` | Decides what to do with a failure. | `FailureClass` (`fatal` / `transient` / `pause`), `Classified`, `classifyFailure`, `isUsageLimitError`, `isNotFoundError`. |
| `render.ts` | Shows the provider's own words. | `providerReason` — the unmodified `message` (or raw body) with no rewording. |
| `retry.ts` | Chooses the wait. | `retryDelayMs` — the provider's stated wait when present, otherwise the caller's fallback. |
| `index.ts` | Public surface. | Re-exports the four files above. |

The rest of the code imports from `src/core/errors/index.ts`, which re-exports this folder, so moving
internals here never touches the call sites.