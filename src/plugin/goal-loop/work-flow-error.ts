import { isRecord } from "../../core/foundation/record.ts"

/** A config or target error that must not be hidden by a maintain-flow fallback. */
export class WorkFlowResolutionError extends Error {
  readonly code = "WORK_FLOW_RESOLUTION_ERROR"

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "WorkFlowResolutionError"
  }
}

/** Distinguish fail-closed config errors from transient reads, including across plugin module copies. */
export function isWorkFlowResolutionError(error: unknown): error is WorkFlowResolutionError {
  return isRecord(error) && error.code === "WORK_FLOW_RESOLUTION_ERROR"
}

/** Reject ill-formed UTF-16 before path or URI operations can leak a raw error or fallback. */
export function assertWellFormedUnicode(value: string, label = "reaTarget"): void {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) {
        throw new WorkFlowResolutionError(`Invalid ${label}: ill-formed Unicode`)
      }
      index++
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      throw new WorkFlowResolutionError(`Invalid ${label}: ill-formed Unicode`)
    }
  }
}
