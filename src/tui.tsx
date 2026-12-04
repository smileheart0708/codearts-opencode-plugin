import { Plugin } from "@opencode/plugin/tui"
import { createSignal, Show } from "solid-js"
import { Quota, quotaUnavailable } from "./rpc.js"
import type { QuotaState } from "./rpc.js"

// 官方客户端每 10 分钟轮询积分；这里用 5 分钟并对齐「会话执行完成」事件，足够新鲜又不打爆上游。
const REFRESH_MS = 5 * 60_000

function usedPercent(state: QuotaState): number {
  if (state.total <= 0) return 0
  return Math.min(100, Math.max(0, (state.used / state.total) * 100))
}

function amountLine(state: QuotaState | undefined): string {
  if (!state) return "加载中…"
  if (state.status !== "ok") return "获取失败"
  if (!state.isCreditPackage) return "非积分套餐"
  if (state.unlimited) return `已用 ${Math.round(state.used)} / 不限量`
  return `已用 ${Math.round(state.used)} / ${Math.round(state.total)}`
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

function detail(state: QuotaState | undefined): string {
  if (!state || state.status !== "ok") return state?.message || "暂无额度信息"
  if (!state.isCreditPackage) return "当前套餐按 token 计费，没有积分额度。"
  if (state.unlimited) return `已用 ${Math.round(state.used)} · 当前套餐积分不限量。`
  const reset = state.resetDate ? `\n账期结束：${state.resetDate}` : ""
  return `已用 ${Math.round(state.used)} / 总量 ${Math.round(state.total)}（${usedPercent(state).toFixed(1)}%）${reset}`
}

function reason(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message)
  return "查询积分失败"
}

export default Plugin.define({
  id: "codearts.quota.tui",
  setup(context) {
    const [state, setState] = createSignal<QuotaState>()
    const [barWidth, setBarWidth] = createSignal(28)
    // RPC 按 Location 注册，必须传当前 location 才能路由到本插件的注册；否则会 rpc.unavailable。
    const load = () => {
      const location = context.location ?? context.data.location.default()
      void context.client
        .rpc(Quota)
        .get({}, { location })
        .then((value) => setState(value as QuotaState))
        .catch((error) => setState(quotaUnavailable(reason(error))))
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    const stops = [
      context.data.on("session.execution.succeeded", load),
      context.data.on("server.connected", load),
    ]

    context.ui.slot({
      append: "sidebar.content",
      // slot 的 render 体只执行一次且不追踪依赖（见 @opencode/plugin/tui 的 Slot），
      // 所以 state() 必须在 JSX 内读取；若先 const current = state() 快照，
      // 异步加载和定时刷新后的新值永远不会重新渲染。
      render: () => {
        const barState = () => {
          const current = state()
          return current && current.status === "ok" && current.isCreditPackage && !current.unlimited && current.total > 0
            ? current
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
      ],
    }))

    return () => {
      clearInterval(timer)
      for (const stop of stops) stop()
    }
  },
})
