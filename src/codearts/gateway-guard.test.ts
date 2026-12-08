import assert from "node:assert/strict"
import { test } from "node:test"
import { rewriteGatewayOverflow } from "./gateway-guard.js"

function sse(...parts: string[]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(new TextEncoder().encode(part))
        controller.close()
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  )
}

const DISGUISED = 'data: {"text":"[DONE]","error_code":"InferHub.001001005.400"}\n\n'

test("rewrites the disguised gateway overflow into a 413 context_length_exceeded", async () => {
  const response = await rewriteGatewayOverflow(sse(DISGUISED))
  assert.equal(response.status, 413)
  const payload = JSON.parse(await response.text()) as { error: { code: string } }
  assert.equal(payload.error.code, "context_length_exceeded")
})

test("detects an overflow code split across chunks", async () => {
  const response = await rewriteGatewayOverflow(
    sse('data: {"text":"[DONE]","error_code":"InferHub.00', '1001005.400"}\n\n'),
  )
  assert.equal(response.status, 413)
})

test("detects an overflow event after a role-only chunk", async () => {
  const response = await rewriteGatewayOverflow(
    sse('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n', DISGUISED),
  )
  assert.equal(response.status, 413)
})

test("does not rewrite the code when it only appears in model text", async () => {
  const normal = 'data: {"choices":[{"delta":{"content":"error InferHub.001001005.400 happened"}}]}\n\n'
  const response = await rewriteGatewayOverflow(sse(normal))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), normal)
})

test("leaves the event alone when the request did not exceed the gateway limit", async () => {
  const response = await rewriteGatewayOverflow(sse(DISGUISED), false)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), DISGUISED)
})

test("passes a normal SSE stream through unchanged", async () => {
  const normal = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'
  const response = await rewriteGatewayOverflow(sse(normal))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), normal)
})

test("does not misfire on an error_code that is not the gateway code", async () => {
  const normal = 'data: {"choices":[{"delta":{"content":"{\\"error_code\\":\\"E1\\"}"}}]}\n\n'
  const response = await rewriteGatewayOverflow(sse(normal))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), normal)
})

test("leaves non-event-stream responses untouched", async () => {
  const response = new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  assert.equal(await rewriteGatewayOverflow(response), response)
})

test("leaves non-200 responses untouched", async () => {
  const response = new Response("boom", { status: 500, headers: { "content-type": "text/event-stream" } })
  assert.equal(await rewriteGatewayOverflow(response), response)
})
