export type PluginFatalErrorInput = {
  message: string
  status?: number
  type?: string
  param?: string
  source?: string
  hint?: string
  resetsAt?: number
}

export class PluginFatalError extends Error {
  readonly status: number
  readonly type: string
  readonly param?: string
  readonly source?: string
  readonly hint?: string
  readonly resetsAt?: number

  constructor(input: PluginFatalErrorInput) {
    super(input.message)
    this.name = "PluginFatalError"
    this.status = input.status ?? 400
    this.type = input.type ?? "hard_stop"
    this.param = input.param
    this.source = input.source
    this.hint = input.hint
    this.resetsAt = input.resetsAt
  }
}

export function isPluginFatalError(value: unknown): value is PluginFatalError {
  return value instanceof PluginFatalError
}

export function createSyntheticErrorResponse(
  message: string,
  status = 400,
  type = "hard_stop",
  param?: string,
  source?: string,
  hint?: string,
  resetsAt?: number
): Response {
  const errorPayload: {
    error: {
      message: string
      type: string
      param?: string
      source?: string
      hint?: string
      resets_at?: number
    }
  } = {
    error: {
      message,
      type
    }
  }

  if (param) {
    errorPayload.error.param = param
  }
  if (source) {
    errorPayload.error.source = source
  }
  if (hint) {
    errorPayload.error.hint = hint
  }
  if (typeof resetsAt === "number" && Number.isFinite(resetsAt) && resetsAt > 0) {
    errorPayload.error.resets_at = Math.ceil(resetsAt / 1000)
  }

  return new Response(JSON.stringify(errorPayload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  })
}

export function toSyntheticErrorResponse(error: PluginFatalError): Response {
  return createSyntheticErrorResponse(
    error.message,
    error.status,
    error.type,
    error.param,
    error.source,
    error.hint,
    error.resetsAt
  )
}

export function formatWaitTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}
