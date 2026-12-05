import assert from "node:assert/strict"
import { test } from "node:test"
import { createPromptContexts, promptLabel, requestLabel } from "./prompt.js"

test("promptLabel reads the current PromptInput.text shape", () => {
  assert.equal(promptLabel({ text: "  第一轮  用户输入\n内容  " }), "第一轮 用户输入 内容")
})

test("requestLabel treats every non-empty title as a title", () => {
  assert.equal(requestLabel("reverse session", "prompt text"), "reverse session")
  assert.equal(requestLabel(undefined, "prompt text"), "prompt text")
  // 占位标题不会出现在 session.get().title；若真有这个值，就按真实标题处理，不再过滤。
  assert.equal(requestLabel("New session - 2026-12-05T10:20:30.000Z", "prompt text"), "New session - 2026-12-05T10:20:30.000Z")
})

test("requestLabel caps by code point without splitting surrogate pairs", () => {
  const label = requestLabel(undefined, "a".repeat(99) + "😀" + "tail")
  assert.equal(Array.from(label).length, 100)
  assert.ok(label.endsWith("😀"))
  assert.doesNotMatch(label, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
})

test("message contexts carry the label and expire", () => {
  let time = 1_000
  const contexts = createPromptContexts({ now: () => time, ttlMs: 100 })
  contexts.remember("ses_child", "ses_root", "msg_1", "first prompt")

  assert.deepEqual(contexts.get("ses_child", "ses_root"), { messageID: "msg_1", label: "first prompt" })
  assert.deepEqual(contexts.get("ses_other", "ses_root"), { messageID: "msg_1", label: "first prompt" })

  time += 101
  assert.equal(contexts.get("ses_child", "ses_root"), undefined)
})
