import assert from "node:assert/strict"
import { test } from "node:test"
import type { QuotaSummary } from "../codearts/quota.js"
import { fail, ok } from "../result.js"
import { amountLine, bar, errorMessage, quotaDetail, usedPercent } from "./format.js"

const SUMMARY: QuotaSummary = {
  unlimited: false,
  isCreditPackage: true,
  total: 2_000,
  used: 1_234,
  remaining: 766,
  usedPercent: 61.7,
  packageStatus: "ACTIVE",
  packageName: "基础版",
  specCode: "basic",
  resetDate: "2026-01-01",
}

test("clamps the used percentage into 0..100", () => {
  assert.equal(usedPercent({ ...SUMMARY, total: 0 }), 0)
  assert.equal(usedPercent({ ...SUMMARY, used: -10 }), 0)
  assert.equal(usedPercent({ ...SUMMARY, used: 5_000 }), 100)
  assert.equal(usedPercent(SUMMARY).toFixed(1), "61.7")
})

test("renders a fixed-width bar with rounded fill", () => {
  assert.equal(bar(0, 4), "░░░░")
  assert.equal(bar(100, 4), "████")
  assert.equal(bar(50, 4), "██░░")
  // 宽度为 0 时仍保留一列，避免渲染出空字符串导致整行塌陷。
  assert.equal(bar(10, 0), "░")
})

test("summarises the quota line for the sidebar", () => {
  assert.equal(amountLine(undefined), "加载中…")
  assert.equal(amountLine(fail("unauthenticated", "no token")), "未登录")
  assert.equal(amountLine(fail("upstream", "boom")), "获取失败")
  assert.equal(amountLine(ok({ ...SUMMARY, isCreditPackage: false })), "非积分套餐")
  assert.equal(amountLine(ok({ ...SUMMARY, unlimited: true })), "已用 1234 / 不限量")
  assert.equal(amountLine(ok(SUMMARY)), "已用 1234 / 2000")
})

test("builds the panel detail for every quota shape", () => {
  assert.equal(quotaDetail(undefined), "暂无额度信息")
  assert.equal(quotaDetail(fail("upstream", "服务端不可达")), "服务端不可达")
  assert.equal(quotaDetail(fail("upstream", "")), "暂无额度信息")
  assert.equal(quotaDetail(ok({ ...SUMMARY, isCreditPackage: false })), "当前套餐按 token 计费，没有积分额度。")
  assert.equal(quotaDetail(ok({ ...SUMMARY, unlimited: true })), "已用 1234 · 当前套餐积分不限量。")
  assert.equal(quotaDetail(ok(SUMMARY)), "已用 1234 / 总量 2000（61.7%）\n账期结束：2026-01-01")
  assert.equal(quotaDetail(ok({ ...SUMMARY, resetDate: "" })), "已用 1234 / 总量 2000（61.7%）")
})

test("normalises unknown errors into display text", () => {
  assert.equal(errorMessage(new Error("boom")), "boom")
  assert.equal(errorMessage({ message: 42 }, "fallback"), "42")
  assert.equal(errorMessage(undefined, "fallback"), "fallback")
})
