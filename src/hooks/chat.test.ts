import assert from "node:assert/strict"
import { test } from "node:test"
import { encodeAccess } from "../credentials.js"
import { signRequest } from "./chat.js"

const ACCESS = encodeAccess(
  { accessKeyID: "AKID", secretAccessKey: "SECRET", securityToken: "TOKEN" },
  Date.now() + 60_000,
)

test("replaces the injected bearer with CodeArts signing headers", async () => {
  const request = new Request("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${ACCESS}`,
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({ model: "glm-5.3-flash", stream: true }),
  })

  await signRequest(request)

  assert.equal(request.headers.get("x-auth-token"), "TOKEN")
  assert.equal(request.headers.get("x-security-token"), "TOKEN")
  assert.equal(request.headers.get("app-id"), "CodeAgent3.0")
  assert.equal(request.headers.get("is_confidential"), "false")
  assert.equal(request.headers.get("x-language"), "zh-cn")
  assert.match(request.headers.get("x-snap-traceid") ?? "", /^[0-9a-f]{32}$/)
  assert.match(request.headers.get("x-sdk-date") ?? "", /^\d{8}T\d{6}Z$/)
  assert.match(request.headers.get("authorization") ?? "", /^SDK-HMAC-SHA256 Access=AKID, SignedHeaders=.*Signature=[0-9a-f]{64}$/)
})

test("leaves requests from other credential types untouched", async () => {
  const request = new Request("https://example.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer sk-not-codearts" },
    body: "{}",
  })
  await signRequest(request)
  assert.equal(request.headers.get("authorization"), "Bearer sk-not-codearts")
})

test("signing depends on the request body", async () => {
  const make = (body: string) =>
    new Request("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${ACCESS}`, "content-type": "application/json" },
      body,
    })
  const first = make('{"model":"a"}')
  const second = make('{"model":"b"}')
  await signRequest(first)
  await signRequest(second)
  assert.notEqual(first.headers.get("authorization"), second.headers.get("authorization"))
})

test("includes user-session-id in SignedHeaders", async () => {
  const request = new Request("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${ACCESS}`, "content-type": "application/json" },
    body: "{}",
  })
  request.headers.set("user-session-id", "ses_root")

  await signRequest(request)

  assert.match(request.headers.get("authorization") ?? "", /SignedHeaders=.*user-session-id/)
})