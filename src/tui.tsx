import { Plugin } from "@opencode/plugin/tui"
import { createSignal, Show } from "solid-js"
import type { QuotaSummary } from "./codearts/quota.js"
import { Quota, Welfare, fail } from "./rpc.js"
import type { QuotaResult, WelfareClaimResult, WelfareListData, WelfareResult } from "./rpc.js"

// 官方客户端每 10 分钟轮询积分；这里用 5 分钟并对齐「会话执行完成」事件，足够新鲜又不打爆上游。
const REFRESH_MS = 5 * 60_000

function usedPercent(summary: QuotaSummary): number {
  if (summary.total <= 0) return 0
  return Math.min(100, Math.max(0, (summary.used / summary.total) * 100))
}

function amountLine(state: QuotaResult | undefined): string {
  if (!state) return "加载中…"
  if (!state.success) return state.error.code === "unauthenticated" ? "未登录" : "获取失败"
  if (!state.data.isCreditPackage) return "非积分套餐"
  if (state.data.unlimited) return `已用 ${Math.round(state.data.used)} / 不限量`
  return `已用 ${Math.round(state.data.used)} / ${Math.round(state.data.total)}`
}

/** 用块字符铺满给定列数：填充部分为实心，剩余部分为浅色轨道。 */
function bar(percent: number, width: number): string {
  const w = Math.max(1, Math.floor(width))
  const filled = Math.min(w, Math.max(0, Math.round((percent / 100) * w)))
  return "█".repeat(filled) + "░".repeat(w - filled)
}

function barColor(theme: Plugin.Context["theme"], percent: number): string {
  if (percent >= 90) return theme.text.feedback.error.base
  if (percent >= 80) return theme.text.feedback.warning.base
  return theme.text.feedback.success.base
}

function detail(state: QuotaResult | undefined): string {
  if (!state) return "暂无额度信息"
  if (!state.success) return state.error.message || "暂无额度信息"
  if (!state.data.isCreditPackage) return "当前套餐按 token 计费，没有积分额度。"
  if (state.data.unlimited) return `已用 ${Math.round(state.data.used)} · 当前套餐积分不限量。`
  const reset = state.data.resetDate ? `\n账期结束：${state.data.resetDate}` : ""
  return `已用 ${Math.round(state.data.used)} / 总量 ${Math.round(state.data.total)}（${usedPercent(state.data).toFixed(1)}%）${reset}`
}

function reason(error: unknown, fallback = "请求失败"): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message)
  return fallback
}

/** 对话框里的一行 = 一个可领取目标（活动本身，或活动下某一档权益）。 */
type WelfarePick = {
  readonly campaignId: number
  readonly benefitId?: string
  readonly title: string
  readonly description: string
  readonly jumpUrl: string
  /** 服务端按该活动/档位自身状态算好的按钮文案，标题与状态行直接复用。 */
  readonly actionText: string
  readonly claimable: boolean
}

/**
 * 官方面板是「活动 + 每档权益一行」的平铺列表，已领取/已到账的也保留，
 * 只是按钮变成不可点；这里同样全量展示，不做过滤。
 */
function welfarePicks(data: WelfareListData): readonly WelfarePick[] {
  const picks: WelfarePick[] = []
  for (const campaign of data.campaigns) {
    if (campaign.claimActions.length > 0) {
      for (const action of campaign.claimActions) {
        picks.push({
          campaignId: campaign.campaignId,
          benefitId: action.benefitId,
          title: action.benefitText === "" ? campaign.title : action.benefitText,
          description: campaign.title,
          jumpUrl: campaign.jumpUrl,
          actionText: action.actionText,
          claimable: action.status === "ELIGIBLE",
        })
      }
      continue
    }
    picks.push({
      campaignId: campaign.campaignId,
      title: campaign.title,
      description:
        campaign.description === "" && campaign.pendingTotalAmount > 0
          ? `待发放 ${campaign.pendingTotalAmount} 积分`
          : campaign.description,
      jumpUrl: campaign.jumpUrl,
      actionText: campaign.actionText,
      claimable: campaign.claimable,
    })
  }
  return picks
}

/** `/welfare` 需要的两个服务端动作；由 setup 注入，便于复用同一份 location。 */
type WelfareSession = {
  readonly load: () => Promise<WelfareResult | undefined>
  readonly claim: (input: { campaignId: number; benefitId?: string }) => Promise<WelfareClaimResult>
}

/** `/welfare`：每次打开都拉最新列表；选中可领取项即按官方 claim→confirm 流程领取。 */
async function showWelfare(context: Plugin.Context, session: WelfareSession): Promise<void> {
  const state = await session.load()
  if (!state) return
  if (!state.success) {
    context.ui.toast.show({
      title: "CodeArts 福利",
      message: state.error.message || "获取福利失败",
      variant: "warning",
    })
    return
  }
  const picks = welfarePicks(state.data)
  if (picks.length === 0) {
    await context.ui.dialog.alert({ title: "CodeArts 限时福利", message: "当前账号没有可展示的福利活动。" })
    return
  }
  const picked = await context.ui.dialog.select<WelfarePick>({
    title: "CodeArts 限时福利",
    placeholder: "选择一项福利",
    options: picks.map((pick) => ({
      title: `${pick.title} · ${pick.actionText}`,
      value: pick,
      ...(pick.description === "" ? {} : { description: pick.description }),
      footer: pick.claimable ? `${pick.actionText} · 可领取` : pick.actionText,
    })),
  })
  if (!picked) return
  // 已到账/未参与的项没有可领取的东西，只展示详情与官方跳转地址。
  if (!picked.claimable) {
    await context.ui.dialog.alert({
      title: picked.title,
      message: [picked.actionText, picked.description, picked.jumpUrl].filter((line) => line !== "").join("\n"),
    })
    return
  }
  let result: WelfareClaimResult
  try {
    result = await session.claim(
      picked.benefitId === undefined
        ? { campaignId: picked.campaignId }
        : { campaignId: picked.campaignId, benefitId: picked.benefitId },
    )
  } catch (error) {
    context.ui.toast.show({ title: "领取失败", message: reason(error, "领取福利失败"), variant: "error" })
    return
  }
  if (result.success) {
    context.ui.toast.show({
      title: "领取成功",
      message: result.data.amount > 0 ? `${picked.title}：+${result.data.amount} 积分` : picked.title,
      variant: "success",
    })
    return
  }
  context.ui.toast.show({ title: "领取失败", message: result.error.message || "领取失败", variant: "error" })
}

export default Plugin.define({
  id: "codearts.quota.tui",
  setup(context) {
    const [state, setState] = createSignal<QuotaResult>()
    const [barWidth, setBarWidth] = createSignal(28)
    // RPC 按 Location 注册，必须传当前 location 才能路由到本插件的注册；否则会 rpc.unavailable。
    const rpc = context.client.rpc(Quota)
    // 广播的额度可能比某个未完成的 get 回复更新；用单调序号只落盘最新一次结果，
    // 避免旧回复覆盖刚收到的推送值。
    let turn = 0
    const load = () => {
      const current = ++turn
      const location = context.location ?? context.data.location.default()
      void rpc.get({}, { location }).then(
        (value) => {
          if (current === turn) setState(value as QuotaResult)
        },
        (error) => {
          // get 失败只是这一次 RPC 不通（如服务端短暂不可达），保留上一次成功的额度，
          // 避免把已经显示的额度清成「获取失败」；还没有成功数据时才展示失败状态。
          if (current === turn && !state()?.success) setState(fail("transport", reason(error, "查询积分失败")))
        },
      )
    }
    load()
    // 福利不轮询也不在启动时拉取（官方也是打开面板才请求）；这里只缓存「用户已经看过」的结果，
    // 供侧栏显示可领数量，未看过时侧栏不占位。
    const [welfare, setWelfare] = createSignal<WelfareResult>()
    const welfareRpc = context.client.rpc(Welfare)
    // 同额度：广播可能比未完成的 list 回复更新。福利不轮询，旧回复一旦覆盖新广播，
    // 侧栏的可领数量会一直错到下次打开 `/welfare`，所以同样用单调序号只落盘最新结果。
    let welfareTurn = 0
    const refreshWelfare = async (): Promise<WelfareResult | undefined> => {
      const current = ++welfareTurn
      const location = context.location ?? context.data.location.default()
      try {
        const value = (await welfareRpc.list({}, { location })) as WelfareResult
        if (current === welfareTurn) setWelfare(value)
        return value
      } catch (error) {
        context.ui.toast.show({ title: "CodeArts 福利", message: reason(error, "获取福利失败"), variant: "error" })
        return undefined
      }
    }
    const claimableCount = () => {
      const current = welfare()
      return current && current.success ? welfarePicks(current.data).filter((pick) => pick.claimable).length : 0
    }
    const claimWelfareTarget = async (input: {
      campaignId: number
      benefitId?: string
    }): Promise<WelfareClaimResult> => {
      const location = context.location ?? context.data.location.default()
      return (await welfareRpc.claim(input, { location })) as WelfareClaimResult
    }
    const timer = setInterval(load, REFRESH_MS)
    const stops = [
      context.data.on("session.execution.succeeded", load),
      context.data.on("server.connected", load),
      // 任一窗口刷新后服务端会广播最新额度，这里收到即更新，无需等各自的下一次轮询。
      rpc.events.on("updated", (event) => {
        turn++
        setState(event.data as QuotaResult)
      }),
      // 任一窗口领取成功后服务端会广播最新活动列表，侧栏的可领数量随之更新。
      welfareRpc.events.on("updated", (event) => {
        welfareTurn++
        setWelfare(event.data as WelfareResult)
      }),
    ]

    context.ui.slot({
      append: "sidebar.content",
      // slot 的 render 体只执行一次且不追踪依赖（见 @opencode/plugin/tui 的 Slot），
      // 所以 state() 必须在 JSX 内读取；若先 const current = state() 快照，
      // 异步加载和定时刷新后的新值永远不会重新渲染。
      render: () => {
        const barState = () => {
          const current = state()
          return current &&
            current.success &&
            current.data.isCreditPackage &&
            !current.data.unlimited &&
            current.data.total > 0
            ? current.data
            : undefined
        }
        return (
          <box
            width="100%"
            flexDirection="column"
            onSizeChange={function () {
              setBarWidth(this.width)
            }}
            onMouseUp={() => {
              setState(undefined)
              load()
            }}
          >
            <text fg={context.theme.text.base}>
              <b>CodeArts 积分</b>
            </text>
            <text fg={context.theme.text.muted}>{amountLine(state())}</text>
            <Show when={barState()}>
              {(value) => {
                const percent = usedPercent(value())
                const label = `${percent.toFixed(1)}%`
                // 条形铺满「容器宽 − 百分比文字 − 1 空格」，整行正好填满，百分比贴右端。
                const columns = Math.max(1, barWidth() - label.length - 1)
                return (
                  <box width="100%" flexDirection="row">
                    <text fg={barColor(context.theme, percent)} wrapMode="none">
                      {bar(percent, columns)}
                    </text>
                    <text fg={context.theme.text.muted} wrapMode="none">{` ${label}`}</text>
                  </box>
                )
              }}
            </Show>
            <Show when={claimableCount()}>
              {(count) => (
                <text fg={context.theme.text.feedback.success.base}>{`福利 ${count()} 项可领取 · /welfare`}</text>
              )}
            </Show>
          </box>
        )
      },
    })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "codearts.quota.show",
          title: "查看 CodeArts 积分",
          group: "CodeArts",
          slash: { name: "quota" },
          run: () => context.ui.dialog.alert({ title: "CodeArts 积分", message: detail(state()) }),
        },
        {
          id: "codearts.welfare.show",
          title: "查看 CodeArts 限时福利",
          group: "CodeArts",
          slash: { name: "welfare" },
          run: () => showWelfare(context, { load: refreshWelfare, claim: claimWelfareTarget }),
        },
      ],
    }))

    return () => {
      clearInterval(timer)
      for (const stop of stops) stop()
    }
  },
})
