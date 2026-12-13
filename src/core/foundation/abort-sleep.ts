/** One abortable delay for the plugin entry point and the RPC pump. Resolves on abort rather than rejecting. */
export const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, Math.min(ms, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
    signal.addEventListener("abort", onAbort, { once: true })
  })
