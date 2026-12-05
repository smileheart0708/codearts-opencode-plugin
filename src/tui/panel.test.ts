import assert from "node:assert/strict"
import { test } from "node:test"
import type { QuotaSummary } from "../codearts/quota.js"
import { fail, ok } from "../result.js"
import type { QuotaResult, WelfareResult } from "../rpc.js"
import {
  buildEntries,
  focusEntry,
  openPanel,
  toOptions,
  type PanelDeps,
  type PanelEntry,
  type PanelOption,
  type PanelSelectOptions,
  type PanelUi,
} from "./panel.js"
import type { PanelRow } from "./sections.js"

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

const WELFARE: WelfareResult = ok({
  campaigns: [
    {
      campaignId: 7,
      title: "每日签到",
      claimable: true,
      description: "",
      jumpUrl: "https://example.com/campaign",
      actionText: "立即领取",
      pendingTotalAmount: 0,
      claimActions: [],
    },
  ],
})

/** 一次「选中哪一行」的计划；返回 undefined 表示用户按 Esc 关闭。 */
type Plan = (options: readonly PanelOption[]) => PanelEntry | undefined

const cancel: Plan = () => undefined

function pickRow(kind: PanelRow["kind"]): Plan {
  return (options) => options.find((option) => option.value.row.kind === kind)?.value
}

function createUi(plans: Plan[]) {
  const selects: PanelSelectOptions[] = []
  // 记录调用顺序：宿主 replace 会重置尺寸，resize 必须紧跟 select。
  const events: string[] = []
  const alerts: { title: string; message: string }[] = []
  const toasts: { title: string; message: string; variant: string }[] = []
  const ui: PanelUi = {
    select: async (options) => {
      events.push("select")
      selects.push(options)
      const plan = plans.shift()
      return plan ? plan(options.options) : undefined
    },
    resize: () => {
      events.push("resize")
    },
    alert: async (options) => {
      alerts.push(options)
    },
    toast: (options) => {
      toasts.push(options)
    },
  }
  return { ui, selects, events, alerts, toasts }
}

function createDeps(overrides: Partial<PanelDeps> = {}) {
  const claims: { campaignId: number; benefitId?: string }[] = []
  const welfareCalls: (boolean | undefined)[] = []
  const deps: PanelDeps = {
    quota: () => ok(SUMMARY),
    welfare: () => WELFARE,
    loadQuota: async () => ok(SUMMARY),
    loadWelfare: async (quiet) => {
      welfareCalls.push(quiet)
      return WELFARE
    },
    claim: async (input) => {
      claims.push(input)
      return ok({ status: "CLAIMED", amount: 10 })
    },
    ...overrides,
  }
  return { deps, claims, welfareCalls }
}

test("builds grouped options that keep the entry identity for focus", () => {
  const { deps } = createDeps()
  const entries = buildEntries(deps)
  const options = toOptions(entries)
  assert.equal(options.length, 2)
  assert.equal(options[0]?.category, "账户")
  assert.equal(options[0]?.footer?.endsWith("61.7%"), true)
  assert.equal(options[1]?.category, "限时福利")
  assert.equal(options[1]?.value, entries[1])
})

test("falls back to the first row when the section has no rows", () => {
  const { deps } = createDeps()
  const entries = buildEntries(deps)
  assert.equal(focusEntry(entries, undefined), entries[0])
  assert.equal(focusEntry(entries, "welfare"), entries.find((entry) => entry.section.id === "welfare"))
  assert.equal(focusEntry(entries, "missing"), entries[0])
})

test("cancelling the panel has no side effects", async () => {
  const { deps, claims } = createDeps()
  const { ui, selects, events, alerts, toasts } = createUi([cancel])
  await openPanel(ui, deps)
  assert.equal(selects.length, 1)
  assert.equal(alerts.length, 0)
  assert.equal(toasts.length, 0)
  assert.equal(claims.length, 0)
  // select 内部的 replace 会把尺寸重置为 medium，resize 只能在它之后。
  assert.deepEqual(events, ["select", "resize"])
})

test("a quota row shows the full detail without reopening", async () => {
  const { deps } = createDeps()
  const { ui, selects, alerts } = createUi([pickRow("quota")])
  await openPanel(ui, deps)
  assert.equal(alerts[0]?.title, "CodeArts 积分")
  assert.match(alerts[0]?.message ?? "", /账期结束：2026-01-01/)
  assert.equal(selects.length, 1)
})

test("claiming a welfare row refreshes and reopens on the welfare section", async () => {
  const { deps, claims, welfareCalls } = createDeps()
  const { ui, selects, events, toasts } = createUi([pickRow("welfare"), cancel])
  await openPanel(ui, deps)
  assert.deepEqual(claims, [{ campaignId: 7 }])
  assert.equal(toasts[0]?.variant, "success")
  assert.equal(selects.length, 2)
  // 每次打开（含领取后重开）都保持「先建弹窗、后调尺寸」。
  assert.deepEqual(events, ["select", "resize", "select", "resize"])
  // 首次打开聚焦第一行（账户），领取成功后重开落在福利区。
  assert.equal(selects[0]?.current?.section.id, "quota")
  assert.equal(selects[1]?.current?.section.id, "welfare")
  // 打开时拉一次，领取成功后再拉一次，且都是静默刷新。
  assert.deepEqual(welfareCalls, [true, true])
})

test("a failed claim reports the error and closes the panel", async () => {
  const { deps } = createDeps({ claim: async () => fail("confirm_failed", "确认失败") })
  const { ui, selects, toasts } = createUi([pickRow("welfare"), cancel])
  await openPanel(ui, deps)
  assert.equal(toasts[0]?.variant, "error")
  assert.equal(toasts[0]?.message, "确认失败")
  assert.equal(selects.length, 1)
})

test("an unclaimable row only shows its detail", async () => {
  const { deps } = createDeps({
    welfare: () =>
      ok({
        campaigns: [
          {
            campaignId: 9,
            title: "邀请好友",
            claimable: false,
            description: "已参与",
            jumpUrl: "https://example.com/invite",
            actionText: "已完成",
            pendingTotalAmount: 0,
            claimActions: [],
          },
        ],
      }),
  })
  const { ui, alerts, toasts } = createUi([pickRow("welfare")])
  await openPanel(ui, deps)
  assert.equal(alerts[0]?.title, "邀请好友")
  assert.match(alerts[0]?.message ?? "", /已完成/)
  assert.equal(toasts.length, 0)
})

test("quota is only awaited when there is no snapshot yet", async () => {
  let quota: QuotaResult | undefined
  let loads = 0
  const { deps } = createDeps({
    quota: () => quota,
    loadQuota: async () => {
      loads++
      quota = ok(SUMMARY)
      return quota
    },
  })
  const { ui } = createUi([cancel])
  await openPanel(ui, deps)
  assert.equal(loads, 1)

  const second = createUi([cancel])
  await openPanel(second.ui, deps)
  // 已有快照时不再阻塞等待，只在后台刷新。
  assert.equal(loads, 2)
})
