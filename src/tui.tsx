import { Plugin } from "@opencode/plugin/tui"
import { createSignal, Show } from "solid-js"
import type { QuotaResult, WelfareClaimResult, WelfareResult } from "./rpc.js"
import { Quota, Welfare, fail } from "./rpc.js"
import { amountLine, bar, barColor, errorMessage, usedPercent } from "./tui/format.js"
import { openPanel, type PanelDeps, type PanelEntry, type PanelUi } from "./tui/panel.js"
import { welfarePicks } from "./tui/welfare.js"

// 官方客户端每 10 分钟轮询积分；这里用 5 分钟并对齐「会话执行完成」事件，足够新鲜又不打爆上游。
const REFRESH_MS = 5 * 60_000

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
    const load = (): Promise<QuotaResult | undefined> => {
      const current = ++turn
      const location = context.location ?? context.data.location.default()
      return rpc.get({}, { location }).then(
        (value) => {
          const result = value as QuotaResult
          if (current === turn) setState(result)
          return result
        },
        (error) => {
          // get 失败只是这一次 RPC 不通（如服务端短暂不可达），保留上一次成功的额度，
          // 避免把已经显示的额度清成「获取失败」；还没有成功数据时才展示失败状态。
          const result = state()
          if (current === turn && !result?.success) setState(fail("transport", errorMessage(error, "查询积分失败")))
          return result
        },
      )
    }
    void load()

    // 福利不轮询也不在启动时拉取（官方也是打开面板才请求）；这里只缓存「用户已经看过」的结果，
    // 供侧栏显示可领数量，未看过时侧栏不占位。
    const [welfare, setWelfare] = createSignal<WelfareResult>()
    const welfareRpc = context.client.rpc(Welfare)
    // 同额度：广播可能比未完成的 list 回复更新。福利不轮询，旧回复一旦覆盖新广播，
    // 侧栏的可领数量会一直错到下次打开面板，所以同样用单调序号只落盘最新结果。
    let welfareTurn = 0
    const refreshWelfare = async (quiet = false): Promise<WelfareResult | undefined> => {
      const current = ++welfareTurn
      const location = context.location ?? context.data.location.default()
      try {
        const value = (await welfareRpc.list({}, { location })) as WelfareResult
        if (current === welfareTurn) setWelfare(value)
        return value
      } catch (error) {
        // 面板打开时会自动刷新：失败交给面板的说明行表达，避免和面板同时弹提示。
        if (!quiet) {
          context.ui.toast.show({ title: "CodeArts 福利", message: errorMessage(error, "获取福利失败"), variant: "error" })
        }
        return welfare()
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
    const panelUi: PanelUi = {
      select: (options) => context.ui.dialog.select<PanelEntry>(options),
      // 固定 large：默认 medium 只有 60 列，装不下「账户 + 福利」两组内容。
      // 调用时机由 openPanel 控制——必须在 select() 之后，否则会被宿主的 replace 重置回 medium。
      resize: () => context.ui.dialog.set({ size: "large" }),
      alert: (options) => context.ui.dialog.alert(options),
      toast: (options) => context.ui.toast.show(options),
    }
    const panelDeps: PanelDeps = {
      quota: state,
      welfare,
      loadQuota: load,
      loadWelfare: refreshWelfare,
      claim: claimWelfareTarget,
    }
    const timer = setInterval(() => void load(), REFRESH_MS)
    const stops = [
      context.data.on("session.execution.succeeded", () => void load()),
      context.data.on("server.connected", () => void load()),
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
              void load()
            }}
          >
            <text fg={context.theme.text.base}>
              <b>CodeArts 积分</b>
            </text>
            <text fg={context.theme.text.muted}>{amountLine(state())}</text>
            <Show when={barState()}>
              {(value) => {
                const percent = usedPercent(value())
                // 宽度与渲染共用同一个 label，避免两处各算一遍导致漂移：早先渲染含 % 与空格、
                // 算宽度却只数数字，每行恒定溢出 1 列。
                // shortcut: 容器窄于 label 时 Math.max 兜底为 1 列，极窄终端仍会溢出；需要时再截断 label。
                const label = ` ${percent.toFixed(1)}%`
                const columns = Math.max(1, barWidth() - label.length)
                return (
                  <box width="100%" flexDirection="row">
                    <text fg={barColor(context.theme, percent)} wrapMode="none">
                      {bar(percent, columns)}
                    </text>
                    <text fg={context.theme.text.muted} wrapMode="none">{label}</text>
                  </box>
                )
              }}
            </Show>
            <Show when={claimableCount()}>
              {(count) => (
                <text fg={context.theme.text.feedback.success.base}>{`福利 ${count()} 项可领取 · /codearts`}</text>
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
          // 单入口：/quota 与 /welfare 已合并到这里，后续新增能力只扩展面板分区，不再新增命令。
          id: "codearts.open",
          title: "CodeArts 账号面板",
          description: "查看用量与限时福利",
          group: "CodeArts",
          palette: true,
          // 无参数：补全选中或直接回车都打开面板，不需要再敲第二遍。
          slash: { name: "codearts" },
          run: () => openPanel(panelUi, panelDeps),
        },
      ],
    }))

    return () => {
      clearInterval(timer)
      for (const stop of stops) stop()
    }
  },
})
