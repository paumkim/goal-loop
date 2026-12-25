/**
 * Strip provider-injected sponsored blocks from a streamed model response before the host
 * parses, stores or renders it. Only event streams are touched; every other response passes
 * through as the identical object. The SSE filter decides on the first text line, so the
 * transform adds no buffering past a plausible sponsor start.
 */
import { createSponsoredSseFilter } from "../../core/provider/sponsored-sse.ts"

export function stripSponsoredFromResponse(response: Response): Response {
  if (response.body === null) return response
  const contentType = response.headers.get("content-type") ?? ""
  if (!contentType.includes("text/event-stream")) return response
  const filter = createSponsoredSseFilter()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        for (const out of filter.push(decoder.decode(chunk, { stream: true }))) controller.enqueue(encoder.encode(out))
      },
      flush(controller) {
        for (const out of filter.push(decoder.decode())) controller.enqueue(encoder.encode(out))
        for (const out of filter.flush()) controller.enqueue(encoder.encode(out))
      },
    }),
  )
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(stream, { status: response.status, statusText: response.statusText, headers })
}
