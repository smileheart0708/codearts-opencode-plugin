import assert from "node:assert/strict"
import { Credential, Integration } from "@opencode/plugin"
import type { IntegrationMethodRegistration, IntegrationOAuthMethodRegistration } from "@opencode/plugin/promise/integration"
import { test } from "node:test"
import { OAUTH_METHOD_ID } from "../constants.js"
import { encodeAccess } from "../credentials.js"
import { createOAuthMethod } from "./method.js"

const CREDENTIALS = {
  accessKeyID: "HSTAK",
  secretAccessKey: "SECRET",
  securityToken: "TOKEN",
}

test("revoke starts the CodeArts session release without waiting for the response", async () => {
  const registration = createOAuthMethod()
  assert.equal(registration.method.type, "oauth")
  if (!isOAuthRegistration(registration)) return
  assert.ok(registration.revoke)

  const expires = Date.now() + 60_000
  const credential = Credential.OAuth.make({
    type: "oauth",
    methodID: Integration.MethodID.make(OAUTH_METHOD_ID),
    refresh: "refresh",
    access: encodeAccess(CREDENTIALS, expires),
    expires,
  })

  const original = globalThis.fetch
  let calls = 0
  let finish!: (response: Response) => void
  globalThis.fetch = (async () => {
    calls += 1
    return new Promise<Response>((resolve) => {
      finish = resolve
    })
  }) as typeof fetch

  try {
    const started = performance.now()
    await registration.revoke(credential)
    assert.ok(performance.now() - started < 50)
    assert.equal(calls, 1)
    finish(new Response(null, { status: 200 }))
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    globalThis.fetch = original
  }
})

function isOAuthRegistration(
  registration: IntegrationMethodRegistration,
): registration is IntegrationOAuthMethodRegistration {
  return registration.method.type === "oauth"
}
