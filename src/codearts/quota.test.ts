import assert from "node:assert/strict"
import { test } from "node:test"
import { fail, ok, type Result } from "../result.js"
import { createQuotaCache, parseQuota, quotaHeaders, type QuotaSummary } from "./quota.js"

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

const summary = (used: number): QuotaSummary => ({
  unlimited: false,
  isCreditPackage: true,
  total: 5000,
  used,
  remaining: 5000 - used,
  usedPercent: (used / 5000) * 100,
  packageStatus: "normal",
  packageName: "积分套餐",
  specCode: "codearts.credits",
  resetDate: "2026-12-31",
})

function deferred() {
  let resolve!: (value: Result<QuotaSummary>) => void
  const promise = new Promise<Result<QuotaSummary>>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const usedOf = async (read: Promise<Result<QuotaSummary>>) => {
  const state = await read
  assert.ok(state.success)
  return state.data.used
}

test("quota cache serves the TTL and reloads once it expires", async () => {
  let clock = 1_000
  let loads = 0
  const cache = createQuotaCache({
    load: async () => ok(summary(++loads)),
    now: () => clock,
    ttlMs: 60_000,
  })

  assert.equal(await usedOf(cache.get()), 1)
  clock += 59_999
  assert.equal(await usedOf(cache.get()), 1)
  clock += 1
  assert.equal(await usedOf(cache.get()), 2)
  assert.equal(loads, 2)
})

test("quota cache collapses concurrent reads into one upstream request", async () => {
  let loads = 0
  const pending = deferred()
  const cache = createQuotaCache({
    load: () => {
      loads += 1
      return pending.promise
    },
  })

  const reads = [cache.get(), cache.get(), cache.get()]
  pending.resolve(ok(summary(7)))

  assert.equal(loads, 1)
  assert.deepEqual(await Promise.all(reads.map(usedOf)), [7, 7, 7])
})

test("quota cache neither caches nor publishes a failed load", async () => {
  let loads = 0
  const published: number[] = []
  const cache = createQuotaCache({
    load: async () => (++loads === 1 ? fail("upstream", "查询积分失败") : ok(summary(3))),
    onRefreshed: async (state) => {
      published.push(state.data.used)
    },
  })

  assert.equal((await cache.get()).success, false)
  assert.equal(await usedOf(cache.get()), 3)
  assert.equal(loads, 2)
  assert.deepEqual(published, [3])
})

test("quota cache invalidate drops the previous account's quota", async () => {
  let loads = 0
  const published: number[] = []
  const cache = createQuotaCache({
    load: async () => ok(summary(++loads)),
    onRefreshed: async (state) => {
      published.push(state.data.used)
    },
  })

  assert.equal(await usedOf(cache.get()), 1)
  cache.invalidate()
  assert.equal(await usedOf(cache.get()), 2)
  assert.deepEqual(published, [1, 2])
})

test("a load started before invalidate cannot refill the cache or publish", async () => {
  const pending = [deferred(), deferred()]
  let loads = 0
  const published: number[] = []
  const cache = createQuotaCache({
    load: () => pending[loads++]!.promise,
    onRefreshed: async (state) => {
      published.push(state.data.used)
    },
  })

  const stale = cache.get()
  cache.invalidate()
  // 失效后的刷新是新账号的，不能搭上旧账号那趟在途请求。
  const fresh = cache.refresh()
  assert.equal(loads, 2)
  pending[1]!.resolve(ok(summary(2)))
  assert.equal(await usedOf(fresh), 2)

  // 旧账号的结果只交还给当初的调用方：不进缓存，也不广播。
  pending[0]!.resolve(ok(summary(1)))
  assert.equal(await usedOf(stale), 1)
  assert.equal(await usedOf(cache.get()), 2)
  assert.deepEqual(published, [2])
})

test("a stale load settling does not clear a newer in-flight request", async () => {
  const pending = [deferred(), deferred()]
  let loads = 0
  const cache = createQuotaCache({
    load: () => pending[loads++]!.promise,
  })

  const stale = cache.get()
  cache.invalidate()
  const fresh = cache.refresh()
  pending[0]!.resolve(ok(summary(1)))

  assert.equal(await usedOf(stale), 1)
  // 旧请求收尾时不能清掉新一轮的在途标记，否则单飞失效、会多打一次上游。
  assert.equal(cache.refresh(), fresh)
  assert.equal(loads, 2)

  pending[1]!.resolve(ok(summary(2)))
  assert.equal(await usedOf(fresh), 2)
  assert.equal(await usedOf(cache.get()), 2)
})
