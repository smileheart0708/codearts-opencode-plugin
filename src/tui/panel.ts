import type { QuotaResult, WelfareClaimResult, WelfareResult } from "../rpc.js"
import { errorMessage } from "./format.js"
import { SECTIONS, type PanelRow, type SectionDeps } from "./sections.js"
import { welfareDetail, type WelfarePick } from "./welfare.js"

/** 面板中的一行连同它所属分区；`value` 用它做深比较恢复焦点。 */
export interface PanelEntry {
  readonly section: { readonly id: string; readonly title: string }
  readonly row: PanelRow
}

/** 弹窗选项的结构子集，与 `@opencode/plugin/tui` 的 `DialogSelectOption` 兼容。 */
export interface PanelOption {
  readonly title: string
  readonly value: PanelEntry
  readonly category: string
  readonly description?: string
  readonly footer?: string
}

export interface PanelSelectOptions {
  readonly title: string
  readonly placeholder: string
  readonly options: readonly PanelOption[]
  readonly current?: PanelEntry
}

/**
 * 面板需要的最小 UI 面。抽出来是为了让编排逻辑可以用伪实现测试，
 * 也避免分区模块反向依赖 `Plugin.Context`。
 */
export interface PanelUi {
  readonly select: (options: PanelSelectOptions) => Promise<PanelEntry | undefined>
  /**
   * 弹窗建立后调整呈现（本项目只用来设置尺寸）。
   * 顺序由 `openPanel` 保证：必须在 `select()` 之后调用，原因见那里的注释。
   */
  readonly resize: () => void
  readonly alert: (options: { readonly title: string; readonly message: string }) => Promise<void>
  readonly toast: (options: {
    readonly title: string
    readonly message: string
    readonly variant: "success" | "error"
  }) => void
}

/** 分区数据 + 编排所需的副作用；分区本身只读 `quota`/`welfare` 快照。 */
export interface PanelDeps extends SectionDeps {
  /** 拉一次额度并落盘；失败不抛出，返回可展示的最新状态。 */
  readonly loadQuota: () => Promise<QuotaResult | undefined>
  /** 拉一次福利并落盘；`quiet` 为真时不弹提示，由面板的说明行表达失败。 */
  readonly loadWelfare: (quiet?: boolean) => Promise<WelfareResult | undefined>
  readonly claim: (input: { campaignId: number; benefitId?: string }) => Promise<WelfareClaimResult>
}

export function buildEntries(deps: SectionDeps): readonly PanelEntry[] {
  return SECTIONS.flatMap((section) => section.rows(deps).map((row) => ({ section, row })))
}

export function toOptions(entries: readonly PanelEntry[]): readonly PanelOption[] {
  return entries.map((entry) => ({
    title: entry.row.title,
    value: entry,
    category: entry.section.title,
    ...(entry.row.description === undefined ? {} : { description: entry.row.description }),
    ...(entry.row.footer === undefined ? {} : { footer: entry.row.footer }),
  }))
}

/** 分区没有可聚焦的行时回落到第一行，保证 `current` 始终指向有效选项。 */
export function focusEntry(entries: readonly PanelEntry[], section: string | undefined): PanelEntry | undefined {
  if (section === undefined) return entries[0]
  return entries.find((entry) => entry.section.id === section) ?? entries[0]
}

type PanelOutcome = "close" | "reopen"

async function prepare(deps: PanelDeps): Promise<void> {
  const cached = deps.quota() !== undefined
  // 首次打开没有额度快照时等一次，避免面板只剩「加载中」；已有快照则不阻塞打开。
  // 福利不轮询（官方也是打开面板才拉），每次打开都取最新，失败时保留旧快照。
  await Promise.all([cached ? undefined : deps.loadQuota(), deps.loadWelfare(true)])
  if (cached) void deps.loadQuota()
}

/**
 * 打开 CodeArts 面板。数据在打开前准备好，循环体只做「展示 → 分发」；
 * 领取成功后回到福利分区，让用户能连续处理多项福利。
 */
export async function openPanel(ui: PanelUi, deps: PanelDeps): Promise<void> {
  await prepare(deps)
  let focus: string | undefined
  for (;;) {
    const entries = buildEntries(deps)
    const pending = ui.select({
      title: "CodeArts",
      placeholder: "搜索福利活动",
      options: toOptions(entries),
      current: focusEntry(entries, focus),
    })
    // 顺序敏感，不要合并成 `await select()` 后再 resize：
    // 宿主的 select() 内部走 dialog.replace()，会把尺寸重置回 medium，先设置会被覆盖；
    // 而等 Promise 结束再设置又太晚，弹窗已经以 medium 显示完整个生命周期。
    // 此刻 replace 已同步执行完、渲染尚未提交，是唯一能改尺寸的时机。
    ui.resize()
    const picked = await pending
    if (!picked) return
    const outcome = await dispatch(ui, deps, picked.row)
    if (outcome === "close") return
    focus = picked.section.id
  }
}

async function dispatch(ui: PanelUi, deps: PanelDeps, row: PanelRow): Promise<PanelOutcome> {
  switch (row.kind) {
    case "quota":
      await ui.alert({ title: "CodeArts 积分", message: row.detail })
      return "close"
    case "notice":
      await ui.alert({ title: row.title, message: row.detail })
      return "close"
    case "welfare":
      return actOnWelfare(ui, deps, row.pick)
  }
}

async function actOnWelfare(ui: PanelUi, deps: PanelDeps, pick: WelfarePick): Promise<PanelOutcome> {
  // 已到账/未参与的项没有可领取的东西，只展示详情与官方跳转地址。
  if (!pick.claimable) {
    await ui.alert({ title: pick.title, message: welfareDetail(pick) })
    return "close"
  }
  let result: WelfareClaimResult
  try {
    result = await deps.claim(
      pick.benefitId === undefined
        ? { campaignId: pick.campaignId }
        : { campaignId: pick.campaignId, benefitId: pick.benefitId },
    )
  } catch (error) {
    ui.toast({ title: "领取失败", message: errorMessage(error, "领取福利失败"), variant: "error" })
    return "close"
  }
  if (!result.success) {
    ui.toast({ title: "领取失败", message: result.error.message || "领取失败", variant: "error" })
    return "close"
  }
  ui.toast({
    title: "领取成功",
    message: result.data.amount > 0 ? `${pick.title}：+${result.data.amount} 积分` : pick.title,
    variant: "success",
  })
  // 领取改变了活动状态：刷新后再回到福利区，列表立刻反映「已领取」。
  await deps.loadWelfare(true)
  void deps.loadQuota()
  return "reopen"
}
