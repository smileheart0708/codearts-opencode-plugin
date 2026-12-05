import assert from "node:assert/strict"
import { test } from "node:test"
import type { QuotaSummary } from "../codearts/quota.js"
import { fail, ok } from "../result.js"
import type { QuotaResult, WelfareResult } from "../rpc.js"
import { findSection, SECTIONS, type SectionDeps } from "./sections.js"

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

function deps(quota: QuotaResult | undefined, welfare?: WelfareResult): SectionDeps {
  return { quota: () => quota, welfare: () => welfare }
}

function rowsOf(id: string, source: SectionDeps) {
  const section = findSection(id)
  assert.ok(section, `missing section ${id}`)
  return section.rows(source)
}

test("registry keeps the stable display order", () => {
  assert.deepEqual(
    SECTIONS.map((section) => [section.id, section.title]),
    [
      ["quota", "账户"],
      ["welfare", "限时福利"],
    ],
  )
  assert.equal(findSection("WELFARE"), undefined)
})

test("quota section always yields one row", () => {
  assert.equal(rowsOf("quota", deps(undefined))[0]?.kind, "notice")

  const unauthenticated = rowsOf("quota", deps(fail("unauthenticated", "请登录")))
  assert.deepEqual(unauthenticated[0], {
    kind: "quota",
    title: "未登录 CodeArts",
    description: "请登录",
    detail: "请登录",
  })

  const broken = rowsOf("quota", deps(fail("transport", "连接失败")))
  assert.equal(broken[0]?.title, "积分获取失败")

  assert.equal(rowsOf("quota", deps(ok({ ...SUMMARY, isCreditPackage: false })))[0]?.title, "当前套餐按 token 计费")
  assert.equal(rowsOf("quota", deps(ok({ ...SUMMARY, unlimited: true })))[0]?.title, "已用 1234 · 不限量")
})

test("quota row carries the progress bar and reset date", () => {
  const [row] = rowsOf("quota", deps(ok(SUMMARY)))
  assert.equal(row?.kind, "quota")
  assert.equal(row?.title, "已用 1234 / 2000")
  assert.equal(row?.description, "账期结束 2026-01-01")
  assert.equal(row?.footer, "███████████░░░░░░░ 61.7%")

  const [noReset] = rowsOf("quota", deps(ok({ ...SUMMARY, resetDate: "" })))
  assert.equal(noReset?.description, undefined)
})

test("welfare section explains empty, failed and missing snapshots", () => {
  assert.equal(rowsOf("welfare", deps(undefined))[0]?.title, "限时福利")
  assert.equal(rowsOf("welfare", deps(undefined, fail("upstream", "上游失败")))[0]?.title, "限时福利获取失败")
  assert.deepEqual(rowsOf("welfare", deps(undefined, ok({ campaigns: [] })))[0], {
    kind: "notice",
    title: "限时福利",
    detail: "当前账号没有可展示的福利活动。",
  })
})

test("welfare rows expose the claim state in the footer", () => {
  const rows = rowsOf(
    "welfare",
    deps(undefined, ok({
      campaigns: [
        {
          campaignId: 7,
          title: "每日签到",
          claimable: true,
          description: "",
          jumpUrl: "",
          actionText: "立即领取",
          pendingTotalAmount: 0,
          claimActions: [],
        },
        {
          campaignId: 8,
          title: "邀请好友",
          claimable: false,
          description: "已参与",
          jumpUrl: "",
          actionText: "已完成",
          pendingTotalAmount: 0,
          claimActions: [],
        },
      ],
    })),
  )
  assert.deepEqual(
    rows.map((row) => [row.title, row.description, row.footer]),
    [
      ["每日签到 · 立即领取", undefined, "可领取"],
      ["邀请好友 · 已完成", "已参与", "已完成"],
    ],
  )
})
