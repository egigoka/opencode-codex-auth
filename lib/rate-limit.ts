export type HeaderMap = Record<string, string | undefined>

export function parseRetryAfterMs(headers: HeaderMap, nowMs: number): number | undefined {
  let raw: string | undefined
  for (const key in headers) {
    if (key.toLowerCase() === "retry-after") {
      raw = headers[key]
      break
    }
  }
  if (raw === undefined) return undefined

  const trimmed = raw.trim()
  if (!trimmed) return undefined

  if (/^[0-9]+$/.test(trimmed)) {
    return parseInt(trimmed, 10) * 1000
  }

  if (!isNaN(Number(trimmed))) {
    return undefined
  }

  const dateMs = Date.parse(trimmed)
  if (!Number.isFinite(dateMs)) return undefined

  return Math.max(0, dateMs - nowMs)
}

export function computeBackoffMs(input: {
  attempt: number
  baseMs: number
  maxMs: number
  jitterMaxMs: number
}): number {
  const attempt = Math.max(0, Math.floor(input.attempt))
  const exp = input.baseMs * Math.pow(2, attempt)
  const capped = Math.min(exp, input.maxMs)
  const jitter = input.jitterMaxMs > 0 ? Math.floor(Math.random() * (input.jitterMaxMs + 1)) : 0
  return capped + jitter
}

function toResetEpochMs(raw: unknown): number | undefined {
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw.trim()) : Number.NaN
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return parsed >= 1_000_000_000_000 ? Math.ceil(parsed) : Math.ceil(parsed * 1000)
}

function toResetAfterMs(raw: unknown, nowMs: number): number | undefined {
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw.trim()) : Number.NaN
  if (!Number.isFinite(parsed) || parsed < 0) return undefined
  return nowMs + Math.ceil(parsed * 1000)
}

function getHeaderCaseInsensitive(headers: HeaderMap, target: string): string | undefined {
  const lower = target.toLowerCase()
  for (const key in headers) {
    if (key.toLowerCase() === lower) {
      return headers[key]
    }
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseRateLimitResetAtMsFromParts(
  headers: HeaderMap,
  bodyText: string | undefined,
  nowMs: number
): number | undefined {
  const retryAfterMs = parseRetryAfterMs(headers, nowMs)
  if (retryAfterMs !== undefined) {
    return nowMs + retryAfterMs
  }

  const candidates: number[] = []

  for (const prefix of ["x-codex-primary", "x-codex-secondary"]) {
    const usedRaw = getHeaderCaseInsensitive(headers, `${prefix}-used-percent`)
    const usedPct = usedRaw !== undefined && usedRaw.trim() !== "" ? Number(usedRaw.trim()) : Number.NaN
    if (!Number.isFinite(usedPct) || usedPct < 100) continue

    const resetAt =
      toResetEpochMs(getHeaderCaseInsensitive(headers, `${prefix}-reset-at`)) ??
      toResetAfterMs(getHeaderCaseInsensitive(headers, `${prefix}-reset-after-seconds`), nowMs)
    if (resetAt !== undefined && resetAt > nowMs) {
      candidates.push(resetAt)
    }
  }

  const trimmedBody = bodyText?.trim()
  if (trimmedBody?.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmedBody)
      if (isRecord(parsed)) {
        const errorObj = isRecord(parsed.error) ? parsed.error : undefined
        const bodyResetAt =
          toResetEpochMs(errorObj?.resets_at ?? errorObj?.reset_at ?? parsed.resets_at ?? parsed.reset_at) ??
          toResetAfterMs(
            errorObj?.resets_in_seconds ??
              errorObj?.reset_after_seconds ??
              parsed.resets_in_seconds ??
              parsed.reset_after_seconds,
            nowMs
          )
        if (bodyResetAt !== undefined && bodyResetAt > nowMs) {
          candidates.push(bodyResetAt)
        }
      }
    } catch {
      // Ignore malformed JSON error bodies.
    }
  }

  return candidates.length > 0 ? Math.max(...candidates) : undefined
}

export async function parseRateLimitResetAtMs(response: Response, nowMs: number): Promise<number | undefined> {
  const headers: HeaderMap = {}
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value
  })

  const retryAfterMs = parseRetryAfterMs(headers, nowMs)
  if (retryAfterMs !== undefined) {
    return nowMs + retryAfterMs
  }

  let bodyText: string | undefined
  try {
    bodyText = await response.clone().text()
  } catch {
    bodyText = undefined
  }

  return parseRateLimitResetAtMsFromParts(headers, bodyText, nowMs)
}
