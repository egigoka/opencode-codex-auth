import test from "node:test"
import assert from "node:assert/strict"
import {
  buildV2OAuthMethodRegistration,
  commandArgsForTool,
  createV1EventForwarder,
  isV2OAuthMethodExposed,
  oauthCredential,
  shouldSuppressRetryForCooldown
} from "../server.js"

test("oauthCredential maps success results and rejects failures", async () => {
  assert.deepEqual(
    await oauthCredential({ type: "success", access: "a", refresh: "r", expires: 123 }, "codex-auth-0"),
    { type: "oauth", methodID: "codex-auth-0", access: "a", refresh: "r", expires: 123 }
  )
  await assert.rejects(oauthCredential({ type: "failed" }, "codex-auth-0"), /OpenAI authorization failed/)
})

test("command args parse account index and remove confirmation", () => {
  assert.deepEqual(commandArgsForTool("codex-switch-accounts", "codex-switch-accounts 2"), { index: 2 })
  assert.deepEqual(commandArgsForTool("codex-toggle-account", "/codex-toggle-account 3"), { index: 3 })
  assert.deepEqual(commandArgsForTool("codex-remove-account", "codex-remove-account 2 confirm"), {
    index: 2,
    confirm: true
  })
  assert.deepEqual(commandArgsForTool("codex-remove-account", "codex-remove-account 2"), {
    index: 2,
    confirm: false
  })
  assert.deepEqual(commandArgsForTool("codex-status", "codex-status"), {})
})

test("v2 hides Manage accounts oauth method", () => {
  const methods = [
    { type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
    { type: "oauth", label: "Manage accounts" },
    { type: "api", label: "Manually enter API Key" }
  ]
  assert.deepEqual(methods.filter(isV2OAuthMethodExposed), [{ type: "oauth", label: "ChatGPT Pro/Plus (browser)" }])
})

test("v2 registration keeps authorize top-level and callback lazy", async () => {
  let releaseCallback
  const gate = new Promise((resolve) => {
    releaseCallback = resolve
  })
  const v1method = {
    label: "ChatGPT Pro/Plus (browser)",
    authorize: async () => ({
      url: "https://auth.example/authorize",
      instructions: "Complete authorization in your browser.",
      method: "auto",
      callback: () => gate.then(() => ({ type: "success", access: "a", refresh: "r", expires: 123 }))
    })
  }
  const registration = buildV2OAuthMethodRegistration(v1method, "codex-auth-0")
  assert.equal(registration.integrationID, "openai")
  assert.deepEqual(registration.method, { id: "codex-auth-0", type: "oauth", label: "ChatGPT Pro/Plus (browser)" })
  assert.equal(typeof registration.authorize, "function")
  assert.equal("authorize" in registration.method, false)

  const pending = registration.authorize()
  const authorization = await pending
  assert.equal(authorization.url, "https://auth.example/authorize")
  assert.equal(authorization.mode, "auto")
  assert.ok(authorization.callback instanceof Promise)
  releaseCallback()
  assert.deepEqual(await authorization.callback, {
    type: "oauth",
    methodID: "codex-auth-0",
    access: "a",
    refresh: "r",
    expires: 123
  })
})

test("v2 registration surfaces authorization failure through callback", async () => {
  const v1method = {
    label: "ChatGPT Pro/Plus (browser)",
    authorize: async () => ({
      url: "",
      instructions: "Authorization failed.",
      method: "auto",
      callback: async () => ({ type: "failed" })
    })
  }
  const authorization = await buildV2OAuthMethodRegistration(v1method, "codex-auth-0").authorize()
  await assert.rejects(authorization.callback, /OpenAI authorization failed/)
})

test("v2 registration asks the v1 flow not to auto-open", async () => {
  let seenInputs
  const v1method = {
    label: "ChatGPT Pro/Plus (browser)",
    authorize: async (inputs) => {
      seenInputs = inputs
      return {
        url: "https://auth.example/authorize",
        instructions: "Complete authorization in your browser.",
        method: "auto",
        callback: async () => ({ type: "success", access: "a", refresh: "r", expires: 123 })
      }
    }
  }
  const authorization = await buildV2OAuthMethodRegistration(v1method, "codex-auth-0").authorize({})
  assert.equal(seenInputs?.autoOpen, "false")
  assert.equal(authorization.mode, "auto")
  await authorization.callback.catch(() => {})
})

test("v2 registration forwards host answers to the v1 flow", async () => {
  let seenInputs
  const v1method = {
    label: "ChatGPT Pro/Plus (browser)",
    authorize: async (inputs) => {
      seenInputs = inputs
      return {
        url: "https://auth.example/authorize",
        instructions: "Complete authorization in your browser.",
        method: "auto",
        callback: async () => ({ type: "success", access: "a", refresh: "r", expires: 123 })
      }
    }
  }
  const authorization = await buildV2OAuthMethodRegistration(v1method, "codex-auth-0").authorize({ extra: "1" })
  assert.deepEqual(seenInputs, { extra: "1", autoOpen: "false" })
  await authorization.callback.catch(() => {})
})

test("v1 event forwarder translates session deletion cleanup", async () => {
  const received = []
  const forward = createV1EventForwarder({ event: async (input) => void received.push(input) })
  await forward({ type: "session.execution.interrupted", data: { sessionID: "s1" } })
  await forward({ type: "session.step.started", data: { sessionID: "s1" } })
  await forward({ type: "session.deleted", data: {} })
  assert.equal(received.length, 1)
  assert.deepEqual(received[0], {
    event: { type: "session.deleted", properties: { info: { id: "s1" } } }
  })
})

test("v2 retry hook suppresses retries for long all-account cooldowns and keeps short ones", () => {
  const now = 1_797_769_000_000
  const longReset = Math.ceil((now + 120_000) / 1000)
  const shortReset = Math.ceil((now + 5_000) / 1000)

  assert.equal(
    shouldSuppressRetryForCooldown(
      {
        error: {
          status: 429,
          response: { body: JSON.stringify({ error: { type: "all_accounts_cooling_down", resets_at: longReset } }) }
        },
        decision: { retry: true, delay: 2000 }
      },
      now
    ),
    true
  )

  assert.equal(
    shouldSuppressRetryForCooldown(
      {
        error: {
          status: 429,
          response: { body: JSON.stringify({ error: { type: "all_accounts_rate_limited", resets_at: longReset } }) }
        },
        decision: { retry: true, delay: 2000 }
      },
      now
    ),
    true
  )

  assert.equal(
    shouldSuppressRetryForCooldown(
      {
        error: {
          status: 429,
          response: { body: JSON.stringify({ error: { type: "all_accounts_cooling_down", resets_at: shortReset } }) }
        },
        decision: { retry: true, delay: 2000 }
      },
      now
    ),
    false
  )

  assert.equal(
    shouldSuppressRetryForCooldown(
      {
        error: {
          status: 500,
          response: { body: JSON.stringify({ error: { type: "all_accounts_cooling_down", resets_at: longReset } }) }
        },
        decision: { retry: true, delay: 2000 }
      },
      now
    ),
    false
  )
})
