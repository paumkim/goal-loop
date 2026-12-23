/**
 * Public surface for provider communication: the normalized signal, the classifier, the verbatim reason
 * and the wait. `src/core/errors/index.ts` re-exports this, so importers keep their existing paths.
 */
export { readProviderSignal, parseRetryAfter, type ProviderSignal } from "./signal.ts"
export { classifyFailure, isUsageLimitError, isNotFoundError, isSessionNotFoundError, type Classified, type FailureClass } from "./classify.ts"
export { providerReason, providerCode } from "./render.ts"
export { retryDelayMs } from "./retry.ts"
export { createSponsoredSseFilter, type SponsoredSseFilter } from "./sponsored-sse.ts"