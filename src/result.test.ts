import assert from "node:assert/strict"
import { test } from "node:test"
import { CodedError, fail, ok, toResultError, type Result } from "./result.js"

test("ok builds a success envelope with null error", () => {
  const result: Result<{ readonly count: number }> = ok({ count: 3 })
  assert.deepEqual(result, { success: true, data: { count: 3 }, error: null })
  assert.equal(result.success, true)
  assert.equal(result.error, null)
  if (result.success) {
    assert.equal(result.data.count, 3)
  }
})

test("fail builds a failure envelope with null data and structured error", () => {
  const result: Result<{ readonly count: number }> = fail("unauthenticated", "未登录 CodeArts")
  assert.deepEqual(result, {
    success: false,
    data: null,
    error: { code: "unauthenticated", message: "未登录 CodeArts" },
  })
  assert.equal(result.success, false)
  assert.equal(result.data, null)
  if (!result.success) {
    assert.equal(result.error.code, "unauthenticated")
    assert.equal(result.error.message, "未登录 CodeArts")
  }
})

test("toResultError preserves CodedError code and falls back cleanly", () => {
  assert.deepEqual(toResultError(new CodedError("invalid_response", "格式错误"), "兜底"), {
    code: "invalid_response",
    message: "格式错误",
  })
  assert.deepEqual(toResultError(new CodedError("rejected", ""), "兜底"), {
    code: "rejected",
    message: "兜底",
  })
  assert.deepEqual(toResultError(new Error("timeout"), "兜底"), {
    code: "upstream",
    message: "timeout",
  })
  assert.deepEqual(toResultError(new Error("rpc failed"), "兜底", "transport"), {
    code: "transport",
    message: "rpc failed",
  })
  assert.deepEqual(toResultError("non-error", "未知异常"), {
    code: "unknown",
    message: "未知异常",
  })
})
