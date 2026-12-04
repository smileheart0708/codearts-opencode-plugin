import assert from "node:assert/strict"
import { test } from "node:test"
import { canonicalRequest, signedHeaders } from "./signer.js"

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
const CREDENTIAL = { accessKeyID: "AKID", secretAccessKey: "SECRET", securityToken: "ST" }

test("canonical request follows the official six segments", () => {
  const url = new URL(
    "https://snap-access.cn-north-4.myhuaweicloud.com/v1/agent-center/agents/useragents?offset=0&limit=100&is_primary_agent=true",
  )
  const actual = canonicalRequest({
    method: "GET",
    url,
    headers: { "X-Language": "zh-cn", "Agent-Type": "AgentCenter" },
    body: new Uint8Array(),
  })
  const expected = [
    "GET",
    "/v1/agent-center/agents/useragents/",
    "is_primary_agent=true&limit=100&offset=0",
    "agent-type:AgentCenter\nhost:snap-access.cn-north-4.myhuaweicloud.com\nx-language:zh-cn\n",
    "agent-type;host;x-language",
    EMPTY_SHA256,
  ].join("\n")
  assert.equal(actual, expected)
})

test("canonical query sorts keys and values and encodes spaces as %20", () => {
  const url = new URL("https://example.com/a/b?b=2&a=1&a=0&q=a+b")
  const actual = canonicalRequest({
    method: "GET",
    url,
    headers: { host: "ignored.example.com" },
    body: new Uint8Array(),
  })
  assert.match(actual, /\na=0&a=1&b=2&q=a%20b\n/)
  // 调用方传入的 host 被实际 URL 覆盖，不会造成签名与上送值不一致。
  assert.match(actual, /host:example\.com\n/)
})

test("signature is stable across query parameter order", () => {
  const now = new Date("2026-12-04T09:30:46.000Z")
  const first = sign("https://example.com/v1/items?a=1&b=2", now)
  const second = sign("https://example.com/v1/items?b=2&a=1", now)
  assert.equal(first.authorization, second.authorization)
  assert.equal(first["x-sdk-date"], "20261204T093046Z")
})

test("signature changes with the request body", () => {
  const now = new Date("2026-12-04T09:30:46.000Z")
  const empty = signedHeaders({
    method: "POST",
    url: new URL("https://example.com/v1/items"),
    headers: {},
    body: new Uint8Array(),
    credential: CREDENTIAL,
    now,
  })
  const body = signedHeaders({
    method: "POST",
    url: new URL("https://example.com/v1/items"),
    headers: {},
    body: new TextEncoder().encode("{}"),
    credential: CREDENTIAL,
    now,
  })
  assert.notEqual(empty.authorization, body.authorization)
})

test("authorization header lists every signed header", () => {
  const headers = signedHeaders({
    method: "GET",
    url: new URL("https://example.com/v1/items?x=1"),
    headers: { "Agent-Type": "AgentCenter", "X-Language": "zh-cn" },
    body: new Uint8Array(),
    credential: CREDENTIAL,
    now: new Date("2026-12-04T09:30:46.000Z"),
  })
  assert.equal(headers.authorization?.startsWith("SDK-HMAC-SHA256 Access=AKID, SignedHeaders="), true)
  assert.match(headers.authorization ?? "", /SignedHeaders=agent-type;host;x-language;x-sdk-date;x-security-token, Signature=[0-9a-f]{64}$/)
  assert.equal(headers["x-security-token"], "ST")
  assert.equal(headers.host, undefined)
})

function sign(raw: string, now: Date) {
  return signedHeaders({
    method: "GET",
    url: new URL(raw),
    headers: {},
    body: new Uint8Array(),
    credential: CREDENTIAL,
    now,
  })
}