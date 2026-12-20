import { resetStubbedGlobals, stubGlobalForTest } from "./helpers/mock-policy.js"
import { afterEach, expect, it, vi } from "vitest"
import { loadSnapshots, saveSnapshots } from "../lib/codex-status-storage.js"
import { defaultSnapshotsPath } from "../lib/paths.js"
import { ensureOpenAIOAuthDomain, loadAuthStorage, saveAuthStorage } from "../lib/storage.js"
import fixture from "./fixtures/auth-multi.json"

afterEach(() => {
  resetStubbedGlobals()
})

const account = fixture.openai.accounts[0]
const key = account.identityKey

async function setup(offset = 0) {
  vi.resetModules()
  const now = Date.now()
  const reset = now + 86_400_000
  await saveAuthStorage(undefined, (file) => {
    file.openai = { type: "oauth", accounts: [] }
    const domain = ensureOpenAIOAuthDomain(file, "native")
    domain.accounts.push({ ...account, expires: reset, cooldownUntil: reset + offset })
  })
  await saveSnapshots(defaultSnapshotsPath(), () => ({
    [key]: {
      modelFamily: "codex",
      updatedAt: now - 3_600_000,
      limits: [{ name: "weekly", leftPct: 0, resetsAt: reset }]
    }
  }))
  const fetch = vi.fn(async () =>
    Response.json({
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 45, limit_window_seconds: 18000 },
        secondary_window: { used_percent: 23, limit_window_seconds: 604800 }
      }
    })
  )
  stubGlobalForTest("fetch", fetch)
  const { acquireOpenAIAuth, createAcquireOpenAIAuthInputDefaults } = await import(
    "../lib/codex-native/acquire-auth.js"
  )
  const acquire = () =>
    acquireOpenAIAuth({
      ...createAcquireOpenAIAuthInputDefaults(),
      authMode: "native",
      isSubagentRequest: false,
      pidOffsetEnabled: false,
      seenSessionKeys: new Map(),
      persistSessionAffinityState: () => {}
    })
  return { acquire, fetch, reset }
}

it("recovers a cooling account when both live quota windows have reset early", async () => {
  const { acquire } = await setup()
  expect((await acquire()).identityKey).toBe(key)
  const domain = ensureOpenAIOAuthDomain(await loadAuthStorage(), "native")
  expect(domain.accounts[0].cooldownUntil).toBeUndefined()
  expect((await loadSnapshots(defaultSnapshotsPath()))[key].limits.map((limit) => limit.leftPct)).toEqual([55, 77])
})

it("leaves unrelated retry deadlines alone", async () => {
  const { acquire, fetch } = await setup(1000)
  await expect(acquire()).rejects.toThrow(/cooling down/)
  expect(fetch).not.toHaveBeenCalled()
})

it("keeps the cooldown when the backend denies access and throttles retries", async () => {
  const { acquire, fetch } = await setup()
  fetch.mockResolvedValueOnce(
    Response.json({
      rate_limit: {
        allowed: false,
        limit_reached: true,
        primary_window: { used_percent: 45, limit_window_seconds: 18000 },
        secondary_window: { used_percent: 23, limit_window_seconds: 604800 }
      }
    })
  )
  await expect(acquire()).rejects.toThrow(/cooling down/)
  await expect(acquire()).rejects.toThrow(/cooling down/)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it("preserves a newer cooldown written during the live check", async () => {
  const { acquire, fetch, reset } = await setup()
  const respond = fetch.getMockImplementation()!
  fetch.mockImplementationOnce(async () => {
    await saveAuthStorage(undefined, (file) => {
      ensureOpenAIOAuthDomain(file, "native").accounts[0].cooldownUntil = reset + 1000
    })
    return respond()
  })
  await expect(acquire()).rejects.toThrow(/cooling down/)
  expect(ensureOpenAIOAuthDomain(await loadAuthStorage(), "native").accounts[0].cooldownUntil).toBe(reset + 1000)
})

it("retains exhaustion evidence if the access token changes during the check", async () => {
  const { acquire, fetch } = await setup()
  const respond = fetch.getMockImplementation()!
  fetch.mockImplementationOnce(async () => {
    await saveAuthStorage(undefined, (file) => {
      ensureOpenAIOAuthDomain(file, "native").accounts[0].access = account.access + "-rotated"
    })
    return respond()
  })
  await expect(acquire()).rejects.toThrow(/cooling down/)
  expect((await loadSnapshots(defaultSnapshotsPath()))[key].limits[0].leftPct).toBe(0)
})
