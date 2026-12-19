import { extractEmailFromClaims, extractPlanFromClaims, parseJwtClaims } from "../claims.js"
import { buildIdentityKey, normalizeEmail, normalizePlan } from "../identity.js"
import { ensureOpenAIOAuthDomain, saveAuthStorage } from "../storage.js"
import type { AccountRecord, OpenAIAuthMode } from "../types.js"
import { upsertAccount } from "./accounts.js"
import { extractAccountId, type TokenResponse } from "./oauth-utils.js"

export async function persistOAuthTokensForMode(tokens: TokenResponse, authMode: OpenAIAuthMode): Promise<void> {
  const now = Date.now()
  const expires = now + (tokens.expires_in ?? 3600) * 1000
  const claims = parseJwtClaims(tokens.id_token ?? tokens.access_token)

  const account: AccountRecord = {
    enabled: true,
    refresh: tokens.refresh_token,
    access: tokens.access_token,
    expires,
    accountId: extractAccountId(tokens),
    email: extractEmailFromClaims(claims),
    plan: extractPlanFromClaims(claims),
    lastUsed: now
  }

  await saveAuthStorage(undefined, async (authFile) => {
    if (!authFile.openai || authFile.openai.type !== "oauth") {
      authFile.openai = {
        type: "oauth",
        accounts: []
      }
    }
    const domain = ensureOpenAIOAuthDomain(authFile, authMode)
    const stored = upsertAccount(domain, { ...account, authTypes: [authMode] })
    // Plan changes create a distinct identity. Keep its predecessor out of rotation.
    if (buildIdentityKey(account)) {
      for (const previous of domain.accounts) {
        const plan = normalizePlan(previous.plan)
        if (
          plan &&
          plan !== stored.plan &&
          previous.accountId?.trim() === stored.accountId &&
          normalizeEmail(previous.email) === stored.email
        ) {
          previous.enabled = false
        }
      }
    }
    delete stored.refreshLeaseUntil
    delete stored.cooldownUntil
    if (stored.identityKey) {
      domain.activeIdentityKey = stored.identityKey
    }
    return authFile
  })
}
