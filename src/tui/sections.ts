import type { QuotaResult, WelfareResult } from "../rpc.js"
import { bar, QUOTA_BAR_WIDTH, quotaDetail, usedPercent } from "./format.js"
import { welfarePicks, type WelfarePick } from "./welfare.js"

/**
 * 分区只读当前快照，不发请求、不碰 UI：数据从哪来、领取怎么做都由编排层决定。
 * 这样新增一个分区只需实现 `rows()`，也让它可以用普通单元测试覆盖。
 */
export interface SectionDeps {
  readonly quota: () => QuotaResult | undefined
  readonly welfare: () => WelfareResult | undefined
}

/**
 * 面板里的一行。`kind` 决定选中后的行为（见 `panel.ts` 的 dispatch），
 * 其余字段只描述展示，不携带交互逻辑。
 */
export type PanelRow =
  | {
      readonly kind: "quota"
      readonly title: string
      readonly description?: string
      readonly footer?: string
      /** 选中后弹窗展示的完整额度信息。 */
      readonly detail: string
    }
  | {
      readonly kind: "welfare"
      readonly title: string
      readonly description?: string
      readonly footer?: string
      readonly pick: WelfarePick
    }
  | {
      readonly kind: "notice"
      readonly title: string
      readonly description?: string
      readonly footer?: string
      /** 选中后展示的说明：只用于「这里为什么没有内容」。 */
      readonly detail: string
    }

export interface PanelSection {
  /** 稳定标识：领取成功后的重开定位依赖它，不要随文案改名。 */
  readonly id: string
  /** 弹窗内的分组标题（DialogSelect 的 category）。 */
  readonly title: string
  readonly rows: (deps: SectionDeps) => readonly PanelRow[]
}

function notice(title: string, detail: string): PanelRow {
  return { kind: "notice", title, detail }
}

/**
 * 账户用量固定一行：有额度就展示进度，没有就说明原因。
 * 不返回空数组，否则面板会在「已登录但拿不到额度」时整块消失。
 */
const quotaSection: PanelSection = {
  id: "quota",
  title: "账户",
  rows({ quota }) {
    const state = quota()
    if (!state) return [notice("积分加载中", "数据尚未返回，请稍后重新打开面板。")]
    if (!state.success) {
      const title = state.error.code === "unauthenticated" ? "未登录 CodeArts" : "积分获取失败"
      return [{ kind: "quota", title, description: state.error.message, detail: quotaDetail(state) }]
    }
    const data = state.data
    if (!data.isCreditPackage) {
      return [{ kind: "quota", title: "当前套餐按 token 计费", description: "没有积分额度", detail: quotaDetail(state) }]
    }
    if (data.unlimited) {
      return [{ kind: "quota", title: `已用 ${Math.round(data.used)} · 不限量`, detail: quotaDetail(state) }]
    }
    const percent = usedPercent(data)
    return [
      {
        kind: "quota",
        title: `已用 ${Math.round(data.used)} / ${Math.round(data.total)}`,
        ...(data.resetDate === "" ? {} : { description: `账期结束 ${data.resetDate}` }),
        footer: `${bar(percent, QUOTA_BAR_WIDTH)} ${percent.toFixed(1)}%`,
        detail: quotaDetail(state),
      },
    ]
  },
}

/**
 * 福利区按「活动/档位」平铺。没有活动和拉取失败都留一行说明，
 * 避免用户把「没有福利」误判成面板坏了。
 */
const welfareSection: PanelSection = {
  id: "welfare",
  title: "限时福利",
  rows({ welfare }) {
    const state = welfare()
    if (!state) return [notice("限时福利", "打开面板时未能获取，请稍后重新打开。")]
    if (!state.success) return [notice("限时福利获取失败", state.error.message)]
    const picks = welfarePicks(state.data)
    if (picks.length === 0) return [notice("限时福利", "当前账号没有可展示的福利活动。")]
    return picks.map((pick) => ({
      kind: "welfare",
      title: `${pick.title} · ${pick.actionText}`,
      ...(pick.description === "" ? {} : { description: pick.description }),
      footer: pick.claimable ? "可领取" : pick.actionText,
      pick,
    }))
  },
}

/**
 * 面板分区注册表，顺序即展示顺序。未来新增功能（如历史账单、兑换码）
 * 只需追加一个实现 `PanelSection` 的项；参数直达与聚焦会自动生效。
 */
export const SECTIONS: readonly PanelSection[] = [quotaSection, welfareSection]

export function findSection(id: string): PanelSection | undefined {
  return SECTIONS.find((section) => section.id === id)
}
