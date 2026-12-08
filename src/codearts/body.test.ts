import assert from "node:assert/strict"
import { test } from "node:test"
import { boundChatBody, IMAGE_REMOVED, wasOverGatewayLimit } from "./body.js"

const MAX_BODY_BYTES = 10 * 1024 * 1024
const URL = "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions"
const ONE_MIB = 1024 * 1024

function chatRequest(payload: unknown) {
  const body = JSON.stringify(payload)
  return new Request(URL, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(new TextEncoder().encode(body).byteLength) },
    body,
  })
}

function image(index: number, bytes: number) {
  return { type: "image_url", image_url: { url: `data:image/jpeg;base64,${String(index).padStart(2, "0")}${"A".repeat(bytes)}` } }
}

function imageContent(body: string) {
  const payload = JSON.parse(body) as { messages: { content: Array<Record<string, unknown>> | string | null }[] }
  return payload.messages.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.filter((part) => part.type === "image_url" || part.text === IMAGE_REMOVED)
      : [],
  )
}

test("leaves a body below the trim threshold untouched", async () => {
  const request = chatRequest({ messages: [{ role: "user", content: [{ type: "text", text: "hi" }, image(1, 1000)] }] })
  assert.equal(await boundChatBody(request), request)
})

test("leaves non-chat requests untouched", async () => {
  const request = new Request("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/models", {
    method: "POST",
    body: JSON.stringify({ messages: [{ role: "user", content: [image(1, 12 * ONE_MIB)] }] }),
  })
  assert.equal(await boundChatBody(request), request)
})

test("replaces only the oldest images until the dynamic budget fits", async () => {
  const images = Array.from({ length: 12 }, (_, index) => image(index, ONE_MIB))
  const request = chatRequest({
    model: "deepseek-v4.1-flash-1017",
    messages: [
      { role: "user", content: [{ type: "text", text: "keep this" }, ...images] },
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.png"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "Image read successfully" },
    ],
  })
  assert.ok((await request.clone().arrayBuffer()).byteLength > MAX_BODY_BYTES)

  const bounded = await boundChatBody(request)
  assert.equal(bounded.headers.get("content-length"), null)
  assert.equal(wasOverGatewayLimit(bounded), false)
  const body = await bounded.text()
  assert.ok(new TextEncoder().encode(body).byteLength < MAX_BODY_BYTES)

  const parts = imageContent(body)
  assert.equal(parts.slice(0, 3).every((part) => part.text === IMAGE_REMOVED), true)
  assert.equal(parts.slice(3).every((part) => part.type === "image_url"), true)
  assert.equal(parts.length, 12)

  const payload = JSON.parse(body) as Record<string, unknown>
  assert.equal(JSON.stringify(payload).includes("keep this"), true)
  const messages = payload.messages as Array<Record<string, unknown>>
  assert.deepEqual(messages[1]?.tool_calls, [
    { id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.png"}' } },
  ])
  assert.equal(messages[2]?.content, "Image read successfully")
})

test("offloads every image when non-image content already exceeds the gateway", async () => {
  const request = chatRequest({
    messages: [
      { role: "user", content: [{ type: "text", text: "A".repeat(11 * ONE_MIB) }, image(1, ONE_MIB)] },
    ],
  })
  const bounded = await boundChatBody(request)
  assert.equal(wasOverGatewayLimit(bounded), true)
  const body = await bounded.text()
  const parts = imageContent(body)
  assert.equal(parts.length, 1)
  assert.equal(parts[0]?.text, IMAGE_REMOVED)
  assert.equal(body.includes("A".repeat(1000)), true)
})

test("does not count remote image URLs as inline budget", async () => {
  const request = chatRequest({
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "A".repeat(10 * ONE_MIB) },
          { type: "image_url", image_url: { url: "https://example.com/screenshot.png" } },
        ],
      },
    ],
  })
  assert.equal(await boundChatBody(request), request)
})

test("leaves a body that has no inline image untouched", async () => {
  const request = chatRequest({
    messages: [{ role: "user", content: [{ type: "text", text: "A".repeat(12 * ONE_MIB) }] }],
  })
  assert.equal(await boundChatBody(request), request)
  assert.equal(wasOverGatewayLimit(request), true)
})

test("leaves malformed JSON untouched", async () => {
  const request = new Request(URL, { method: "POST", body: "x".repeat(12 * ONE_MIB) })
  assert.equal(await boundChatBody(request), request)
  assert.equal(wasOverGatewayLimit(request), false)
})