import { describe, expect, it } from "vitest"
import {
  parseRetryAfterMs,
  computeBackoffMs,
  parseRateLimitResetAtMs,
  parseRateLimitResetAtMsFromParts
} from "../lib/rate-limit"

describe("rate-limit", () => {
  it("parses Retry-After seconds", () => {
    const ms = parseRetryAfterMs({ "retry-after": "10" }, 1000)
    expect(ms).toBe(10_000)
  })

  it("parses Retry-After HTTP date", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z")
    const retryAt = "Wed, 01 Jan 2026 00:00:05 GMT"
    const ms = parseRetryAfterMs({ "retry-after": retryAt }, now)
    expect(ms).toBe(5_000)
  })

  it("returns undefined when missing/invalid", () => {
    expect(parseRetryAfterMs({}, 0)).toBeUndefined()
    expect(parseRetryAfterMs({ "retry-after": "nope" }, 0)).toBeUndefined()
  })

  it("handles case-insensitive headers and trimmed values", () => {
    // Case-insensitive header
    expect(parseRetryAfterMs({ "RETRY-AFTER": "5" }, 1000)).toBe(5000)
    // Trimmed value
    expect(parseRetryAfterMs({ "retry-after": "  10  " }, 1000)).toBe(10000)
  })

  it("rejects fractional numeric seconds", () => {
    expect(parseRetryAfterMs({ "retry-after": "1.5" }, 1000)).toBeUndefined()
    expect(parseRetryAfterMs({ "retry-after": "10.0" }, 1000)).toBeUndefined()
  })

  it("rejects negative numeric seconds", () => {
    expect(parseRetryAfterMs({ "retry-after": "-5" }, 1000)).toBeUndefined()
  })

  it("clamps past HTTP-date to 0", () => {
    const now = Date.parse("2026-01-01T00:00:10.000Z")
    const pastRetryAt = "Wed, 01 Jan 2026 00:00:05 GMT"
    const ms = parseRetryAfterMs({ "retry-after": pastRetryAt }, now)
    expect(ms).toBe(0)
  })
})

describe("backoff", () => {
  it("caps exponential backoff", () => {
    expect(computeBackoffMs({ attempt: 10, baseMs: 1000, maxMs: 5000, jitterMaxMs: 0 })).toBe(5000)
  })

  it("adds bounded jitter", () => {
    const ms = computeBackoffMs({ attempt: 0, baseMs: 1000, maxMs: 5000, jitterMaxMs: 250 })
    expect(ms).toBeGreaterThanOrEqual(1000)
    expect(ms).toBeLessThanOrEqual(1250)
  })

  it("handles negative or non-integer attempts", () => {
    expect(computeBackoffMs({ attempt: -1, baseMs: 1000, maxMs: 5000, jitterMaxMs: 0 })).toBe(1000)
    expect(computeBackoffMs({ attempt: 1.5, baseMs: 1000, maxMs: 5000, jitterMaxMs: 0 })).toBe(2000)
  })
})

describe("parseRateLimitResetAtMs", () => {
  it("prefers Retry-After header when present", async () => {
    const now = 1_797_769_000_000
    const res = new Response(JSON.stringify({ error: { resets_at: 1_797_782_801 } }), {
      status: 429,
      headers: { "Retry-After": "12", "content-type": "application/json" }
    })
    expect(await parseRateLimitResetAtMs(res, now)).toBe(now + 12_000)
  })

  it("extracts resets_at from Codex 429 JSON body and exhausted x-codex headers", async () => {
    const now = 1_797_769_000_000
    const res = new Response(
      JSON.stringify({
        error: {
          type: "usage_limit_reached",
          message: "The usage limit has been reached",
          resets_at: 1_797_782_801,
          resets_in_seconds: 13_801
        }
      }),
      {
        status: 429,
        headers: {
          "content-type": "application/json",
          "x-codex-primary-used-percent": "100",
          "x-codex-primary-reset-at": "1797782802",
          "x-codex-secondary-used-percent": "31",
          "x-codex-secondary-reset-at": "1798346964"
        }
      }
    )
    // Secondary is only 31% used so it is ignored; primary 100% (1797782802s) wins over 1797782801s.
    expect(await parseRateLimitResetAtMs(res, now)).toBe(1_797_782_802_000)
  })

  it("uses the later reset when both primary and secondary windows are exhausted", () => {
    const now = 1_797_769_000_000
    const resetAt = parseRateLimitResetAtMsFromParts(
      {
        "x-codex-primary-used-percent": "100",
        "x-codex-primary-reset-at": "1797782802",
        "x-codex-secondary-used-percent": "100",
        "x-codex-secondary-reset-at": "1798346964"
      },
      undefined,
      now
    )
    expect(resetAt).toBe(1_798_346_964_000)
  })

  it("falls back to resets_in_seconds when resets_at is absent", () => {
    const now = 1_797_769_000_000
    const resetAt = parseRateLimitResetAtMsFromParts({}, JSON.stringify({ error: { resets_in_seconds: 120 } }), now)
    expect(resetAt).toBe(now + 120_000)
  })

  it("returns undefined when no reset signal is present", async () => {
    const now = 1_797_769_000_000
    const res = new Response("Too Many Requests", { status: 429 })
    expect(await parseRateLimitResetAtMs(res, now)).toBeUndefined()
  })
})
