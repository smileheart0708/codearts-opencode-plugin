import assert from "node:assert/strict"
import { test } from "node:test"
import { createPromptContexts } from "./prompt.js"

test("message contexts are reachable by session and root and expire", () => {
  let time = 1_000
  const contexts = createPromptContexts({ now: () => time, ttlMs: 100 })
  contexts.remember("ses_child", "ses_root", "msg_1")

  assert.deepEqual(contexts.get("ses_child", "ses_root"), { messageID: "msg_1" })
  assert.deepEqual(contexts.get("ses_other", "ses_root"), { messageID: "msg_1" })

  time += 101
  assert.equal(contexts.get("ses_child", "ses_root"), undefined)
})
