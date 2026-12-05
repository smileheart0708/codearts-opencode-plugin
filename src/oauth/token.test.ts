import assert from "node:assert/strict"
import { test } from "node:test"
import { oauth } from "./config.js"
import { createDPoPKey } from "./dpop.js"
import { exchangeCode, refreshTokens } from "./token.js"

const ENDPOINT = `${oauth.sts}${oauth.tokenPath}`
const EXPIRES = "2026-12-05T12:00:00Z"
const CREDENTIALS = { accessKeyID: "HSTAK", secretAccessKey: "SECRET", securityToken: "TOKEN" }

/** token.ts 没有注入点：按仓库约定临时替换全局 fetch，用完恢复。 */
async function withFetch<T>(
  respond: (input: unknown, init: RequestInit) => Response | Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = ((input: unknown, init?: RequestInit) =>
    Promise.resolve(respond(input, init ?? {}))) as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

function ok(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })
}

function form(init: RequestInit): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(String(init.body)))
}

test("refreshTokens posts the refresh grant with a DPoP proof bound to the token endpoint", async () => {
  let captured: { readonly url: unknown; readonly init: RequestInit } | undefined
  const tokens = await withFetch(
    (url, init) => {
      captured = { url, init }
      return ok({
        credentials: {
          access_key_id: "HSTAK",
          secret_access_key: "SECRET",
          security_token: "TOKEN",
          expiration: EXPIRES,
        },
        refresh_token: "refresh-1",
      })
    },
    () => refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey() }),
  )

  assert.ok(captured)
  assert.equal(String(captured.url), ENDPOINT)
  assert.equal(captured.init.method, "POST")
  const headers = captured.init.headers as Record<string, string>
  assert.equal(headers["content-type"], "application/x-www-form-urlencoded")
  // htu 必须与随后请求的 URL 逐字符一致，否则 STS 判 proof 无效。
  const proof = headers.DPoP.split(".")
  assert.equal(proof.length, 3)
  const claims = JSON.parse(Buffer.from(proof[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>
  assert.equal(claims.htm, "POST")
  assert.equal(claims.htu, ENDPOINT)
  assert.ok(captured.init.signal instanceof AbortSignal)
  assert.deepEqual(form(captured.init), {
    client_id: oauth.clientID,
    code_verifier: "verifier",
    grant_type: "refresh_token",
    refresh_token: "refresh-1",
  })
  assert.deepEqual(tokens, { credentials: CREDENTIALS, refresh: "refresh-1", expires: Date.parse(EXPIRES) })
})

test("exchangeCode posts the authorization_code grant with the redirect uri", async () => {
  let body: Record<string, string> | undefined
  await withFetch(
    (_url, init) => {
      body = form(init)
      return ok({
        credential: { access: "HSTAK", secret: "SECRET", securitytoken: "TOKEN", expires_at: EXPIRES },
      })
    },
    () =>
      exchangeCode({
        code: "auth-code",
        codeVerifier: "verifier",
        redirectUri: "http://127.0.0.1:5173/oauth/callback",
        dpop: createDPoPKey(),
      }),
  )

  assert.deepEqual(body, {
    client_id: oauth.clientID,
    code: "auth-code",
    code_verifier: "verifier",
    grant_type: "authorization_code",
    redirect_uri: "http://127.0.0.1:5173/oauth/callback",
  })
})

test("the legacy credential shape maps onto the same triple and keeps no refresh token", async () => {
  const tokens = await withFetch(
    () =>
      ok({
        credential: { access: "HSTAK", secret: "SECRET", securitytoken: "TOKEN", expires_at: EXPIRES },
      }),
    () => refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey() }),
  )

  assert.deepEqual(tokens, { credentials: CREDENTIALS, refresh: "", expires: Date.parse(EXPIRES) })
})

test("an absent expiration falls back to one hour so the token is refreshed early", async () => {
  const before = Date.now()
  const tokens = await withFetch(
    () => ok({ credentials: { access_key_id: "HSTAK", secret_access_key: "SECRET", security_token: "TOKEN" } }),
    () => refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey() }),
  )
  const after = Date.now()

  assert.ok(tokens.expires >= before + 3_600_000 && tokens.expires <= after + 3_600_000)
})

test("a response without the temporary credential is rejected", async () => {
  await withFetch(
    () => ok({ credentials: { access_key_id: "HSTAK" }, refresh_token: "refresh-1" }),
    () =>
      assert.rejects(
        refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey() }),
        /缺少临时凭证/,
      ),
  )
})

test("a non-OK response reports only the OAuth error fields", async () => {
  await withFetch(
    () =>
      new Response(
        JSON.stringify({ error_description: "invalid_grant: refresh token already used", access: "SECRET" }),
        { status: 400 },
      ),
    () =>
      assert.rejects(
        refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey() }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /令牌接口返回 400：invalid_grant/)
          assert.equal(error.message.includes("SECRET"), false)
          return true
        },
      ),
  )
})

test("gives up when the token endpoint hangs", async () => {
  await withFetch(
    (_url, init) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
      }),
    () =>
      assert.rejects(
        refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey(), timeoutMs: 20 }),
        /令牌接口响应超时/,
      ),
  )
})

test("a runtime AbortError is reported as a timeout as well", async () => {
  await withFetch(
    () => Promise.reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })),
    () =>
      assert.rejects(
        refreshTokens({ refresh: "refresh-1", codeVerifier: "verifier", dpop: createDPoPKey() }),
        /令牌接口响应超时/,
      ),
  )
})
