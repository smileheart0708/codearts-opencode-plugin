import assert from "node:assert/strict"
import { test } from "node:test"
import { applyInferhubContext } from "./inferhub.js"

function chatRequest() {
  return new Request("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4", messages: [] }),
  })
}

test("applies the official inferhub context and user prompt body", async () => {
  const now = new Date("2026-12-05T10:20:30.123Z")
  const result = await applyInferhubContext(chatRequest(), {
    sessionID: "ses_current",
    parentSessionID: "ses_parent",
    messageID: "msg_123",
    promptLabel: "reverse session",
    modelID: "deepseek-v4",
    primary: true,
    now,
  })

  assert.equal(result.headers.get("x-ot-session-id"), "ses_current")
  assert.equal(result.headers.get("x-ot-parent-session-id"), "ses_parent")
  assert.equal(result.headers.get("user-session-id"), "ses_parent")
  assert.equal(result.headers.get("user-msg-id"), "msg_123")
  assert.equal(result.headers.get("x-message-id"), "msg_123")
  assert.equal(result.headers.get("x-ot-client-type"), "IDE")
  assert.equal(result.headers.get("x-ot-client-version"), "26.11.400")
  assert.equal(result.headers.get("x-ot-function"), "agent")
  assert.equal(result.headers.get("x-session-user-message"), "true")
  assert.equal(result.headers.get("x-user-prompt-label"), "reverse session")
  assert.equal(result.headers.get("created-time"), "2026-12-05T10:20:30Z")
  assert.match(result.headers.get("x-ot-span-id") ?? "", /^[0-9a-f]{16}$/)
  assert.equal(result.headers.get("x-ot-trace-id"), result.headers.get("x-snap-traceid"))

  const body = JSON.parse(await result.text()) as Record<string, unknown>
  assert.equal(body.model, "deepseek-v4")
  assert.equal(body.user_prompt, "reverse session")
})

test("auxiliary requests do not claim a user message", async () => {
  const result = await applyInferhubContext(chatRequest(), {
    sessionID: "ses_current",
    parentSessionID: "",
    messageID: "",
    promptLabel: "",
    modelID: "deepseek-v4",
    primary: false,
    kind: "title",
  })
  assert.equal(result.headers.get("x-session-user-message"), null)
  assert.equal(result.headers.get("x-ot-function"), "title")
  assert.equal(result.headers.get("user-session-id"), "ses_current")
})

test("subagent requests keep the agent function but do not claim a user message", async () => {
  const result = await applyInferhubContext(chatRequest(), {
    sessionID: "ses_child",
    parentSessionID: "ses_root",
    messageID: "msg_123",
    promptLabel: "",
    modelID: "deepseek-v4",
    primary: true,
    userMessage: false,
  })
  assert.equal(result.headers.get("x-ot-function"), "agent")
  assert.equal(result.headers.get("x-session-user-message"), null)
  assert.equal(result.headers.get("x-user-prompt-label"), null)
})

test("leaves non-chat requests untouched", async () => {
  const original = new Request("https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin")
  const result = await applyInferhubContext(original, {
    sessionID: "ses_current",
    parentSessionID: "",
    messageID: "msg_123",
    promptLabel: "reverse session",
    modelID: "",
    primary: true,
  })
  assert.equal(result, original)
  assert.equal(result.headers.get("x-ot-client-type"), null)
})
