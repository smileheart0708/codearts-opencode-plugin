import assert from "node:assert/strict"
import { test } from "node:test"
import { createPromptContexts, promptLabel } from "./prompt.js"

test("promptLabel reads the current PromptInput.text shape", () => {
  const label = promptLabel({
    text: "  继续逆向官方客户端  ",
    files: [{ uri: "file:///src/index.ts" }],
  })
  assert.equal(label, "继续逆向官方客户端")
})

test("promptLabel still accepts the legacy parts array shape", () => {
  const label = promptLabel([
    { type: "text", text: "  继续逆向官方客户端  " },
    { type: "file", path: "src/index.ts" },
  ])
  assert.equal(label, "继续逆向官方客户端")
})

test("promptLabel caps the label length", () => {
  assert.equal(promptLabel("x".repeat(500)).length, 200)
})

test("promptLabel caps without splitting a surrogate pair", () => {
  // 第 200 个码元落在 emoji 中间；按码元截断会留下孤立代理，写入请求头时抛错。
  const label = promptLabel("a".repeat(199) + "😀" + "tail")
  assert.ok(label.endsWith("😀"))
  assert.doesNotMatch(label, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
})

test("prompt contexts are reachable by session and root and expire", () => {
  let time = 1_000
  const contexts = createPromptContexts({ now: () => time, ttlMs: 100 })
  contexts.remember("ses_child", "ses_root", "msg_1", "first prompt")

  assert.deepEqual(contexts.get("ses_child", "ses_root"), { messageID: "msg_1", label: "first prompt" })
  assert.deepEqual(contexts.get("ses_other", "ses_root"), { messageID: "msg_1", label: "first prompt" })

  time += 101
  assert.equal(contexts.get("ses_child", "ses_root"), undefined)
})
