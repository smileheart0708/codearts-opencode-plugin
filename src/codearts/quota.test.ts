import assert from "node:assert/strict"
import { test } from "node:test"
import { parseQuota, quotaHeaders } from "./quota.js"

test("request headers match the official statistics request", () => {
  const headers = quotaHeaders()
  assert.deepEqual(Object.keys(headers).sort(), ["Accept", "content-type", "x-auth-token"])
  assert.equal(headers.Accept, "application/json")
  assert.equal(headers["content-type"], "application/json")
  assert.equal(headers["x-auth-token"], "")
})

test("parses a credit package snapshot", () => {
  const summary = parseQuota({
    metrics: [{ name: "usageTotalPackageCredit", package_credit_amount: 5000, package_credit_used: 1200, package_credit_remain: 3800, value: 24 }],
    package: { status: "normal", spec_code: "codearts.credits", package_name_cn: "积分套餐", is_credit_package: true },
    end_date: "2026-12-31",
  })
  assert.deepEqual(summary, {
    unlimited: false,
    isCreditPackage: true,
    total: 5000,
    used: 1200,
    remaining: 3800,
    usedPercent: 24,
    packageStatus: "normal",
    packageName: "积分套餐",
    specCode: "codearts.credits",
    resetDate: "2026-12-31",
  })
})

test("treats a -1 total as unlimited", () => {
  const summary = parseQuota({
    metrics: [{ name: "usageTotalPackageCredit", package_credit_amount: -1 }],
    package: {},
  })
  assert.equal(summary.unlimited, true)
  assert.equal(summary.isCreditPackage, true)
  assert.equal(summary.remaining, 0)
})

test("falls back to total-minus-used when remain/percent are absent", () => {
  const summary = parseQuota({
    metrics: [{ name: "usageTotalPackageCredit", package_credit_amount: 1000, package_credit_used: 300 }],
    package: {},
  })
  assert.equal(summary.remaining, 700)
  assert.equal(summary.usedPercent, 30)
})

test("a token-metered package has no credit metric", () => {
  const summary = parseQuota({
    metrics: [{ name: "usageBasicPackageCredit" }],
    package: { status: "normal", is_credit_package: false },
  })
  assert.equal(summary.isCreditPackage, false)
  assert.equal(summary.total, 0)
})

test("rejects a payload without metrics", () => {
  assert.throws(() => parseQuota({ package: {} }))
})
