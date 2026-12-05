import type { Plugin } from "@opencode/plugin/tui"
import type { QuotaSummary } from "../codearts/quota.js"
import type { QuotaResult } from "../rpc.js"

/**
 * 面板与侧栏共用的进度条宽度。固定列数是为了让不同窗口宽度下条形都完整可见：
 * 太宽会挤掉行尾百分比，太窄看不出比例。
 */
export const QUOTA_BAR_WIDTH = 18

export function usedPercent(summary: QuotaSummary): number {
  if (summary.total <= 0) return 0
  return Math.min(100, Math.max(0, (summary.used / summary.total) * 100))
}

/** 用块字符铺满给定列数：填充部分为实心，剩余部分为浅色轨道。 */
export function bar(percent: number, width: number): string {
  const w = Math.max(1, Math.floor(width))
  const filled = Math.min(w, Math.max(0, Math.round((percent / 100) * w)))
  return "█".repeat(filled) + "░".repeat(w - filled)
}

export function barColor(theme: Plugin.Context["theme"], percent: number): string {
  if (percent >= 90) return theme.text.feedback.error.base
  if (percent >= 80) return theme.text.feedback.warning.base
  return theme.text.feedback.success.base
}

/** 侧栏摘要：只区分「未登录 / 获取失败」，详细原因留给面板。 */
export function amountLine(state: QuotaResult | undefined): string {
  if (!state) return "加载中…"
  if (!state.success) return state.error.code === "unauthenticated" ? "未登录" : "获取失败"
  if (!state.data.isCreditPackage) return "非积分套餐"
  if (state.data.unlimited) return `已用 ${Math.round(state.data.used)} / 不限量`
  return `已用 ${Math.round(state.data.used)} / ${Math.round(state.data.total)}`
}

/** 面板里选中额度行后展示的完整信息。 */
export function quotaDetail(state: QuotaResult | undefined): string {
  if (!state) return "暂无额度信息"
  if (!state.success) return state.error.message || "暂无额度信息"
  if (!state.data.isCreditPackage) return "当前套餐按 token 计费，没有积分额度。"
  if (state.data.unlimited) return `已用 ${Math.round(state.data.used)} · 当前套餐积分不限量。`
  const reset = state.data.resetDate ? `\n账期结束：${state.data.resetDate}` : ""
  return `已用 ${Math.round(state.data.used)} / 总量 ${Math.round(state.data.total)}（${usedPercent(state.data).toFixed(1)}%）${reset}`
}

/**
 * 把未知异常收敛成可展示文案。RPC 层已经把业务失败放进 `{ success: false }`，
 * 这里只兜底传输异常和非 Error 抛出，避免把 `[object Object]` 直接显示给用户。
 */
export function errorMessage(error: unknown, fallback = "请求失败"): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message)
  return fallback
}
