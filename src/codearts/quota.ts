import { API_BASE_URL } from "../constants.js"
import { CodedError, type Result } from "../result.js"
import { requestJSON } from "./http.js"
import type { SigningCredential } from "./signer.js"

/**
 * 账户积分快照。字段语义镜像官方客户端「用户菜单」里的 已用/总量 + 百分比。
 * 与模型目录里的 `credit`（按模型的人民币计价倍率）不是一回事。
 */
export type QuotaSummary = {
  /** 上游用总量 -1 表示不限额，而不是单独的开关。 */
  readonly unlimited: boolean
  /** 是否积分计费套餐；token 计费套餐没有 usageTotalPackageCredit 指标。 */
  readonly isCreditPackage: boolean
  readonly total: number
  readonly used: number
  readonly remaining: number
  readonly usedPercent: number
  /** 上游套餐状态：normal / closed / freeze。 */
  readonly packageStatus: string
  readonly packageName: string
  readonly specCode: string
  /** 当前账期 end_date，原样保留。 */
  readonly resetDate: string
}

// 官方客户端每 10 分钟轮询该接口；路径相对 snap-access 根（不带 /api/v2）。
const QUOTA_PATH = "/snap-manager/v1/statistics/plugin"
// 唯一需要的统计指标：账户级积分账本。basic/onDemand/bonus 是同一池子的拆分，累加会重复计。
const TOTAL_CREDIT_METRIC = "usageTotalPackageCredit"

/**
 * 逐字复刻官方 `getSubscriptionInfo`：商用版统计接口只显式带 x-auth-token（空串，靠 AK/SK 签名），
 * 外加 SDK 默认的 Accept / content-type。官方此接口**不**发 ide-name/ide-version/plugin-name/
 * plugin-version/x-snap-traceid；多带会被签进 SignedHeaders，偏离真实流量并可能触发风控。
 */
export function quotaHeaders(): Record<string, string> {
  return {
    Accept: "application/json",
    "content-type": "application/json",
    "x-auth-token": "",
  }
}

export async function fetchQuota(credential: SigningCredential): Promise<QuotaSummary> {
  const payload = await requestJSON({
    method: "GET",
    url: new URL(`${API_BASE_URL}${QUOTA_PATH}`),
    headers: quotaHeaders(),
    credential,
  })
  return parseQuota(payload)
}

/** 响应无 {code,data} 信封；金额字段用指针区分「缺失」与「为 0」，缺失时按 total-used 回退。 */
export function parseQuota(payload: unknown): QuotaSummary {
  const root = asRecord(payload)
  if (!root) throw new CodedError("invalid_response", "CodeArts 积分响应格式不正确")
  const metrics = root.metrics
  if (!Array.isArray(metrics)) throw new CodedError("invalid_response", "CodeArts 积分响应缺少 metrics")

  const pkg = asRecord(root.package) ?? {}
  let isCreditPackage = pkg.is_credit_package === true
  const summary = {
    unlimited: false,
    isCreditPackage,
    total: 0,
    used: 0,
    remaining: 0,
    usedPercent: 0,
    packageStatus: asString(pkg.status),
    packageName: asString(pkg.package_name_cn) || asString(pkg.package_name_en),
    specCode: asString(pkg.spec_code),
    resetDate: asString(root.end_date),
  }
  const fields = { ...summary }

  for (const item of metrics) {
    const metric = asRecord(item)
    if (!metric || asString(metric.name) !== TOTAL_CREDIT_METRIC) continue
    // 带积分账本的套餐即使缺 is_credit_package 标志也按积分计费（旧响应如此）。
    isCreditPackage = true
    fields.total = asNumber(metric.package_credit_amount) ?? 0
    fields.used = asNumber(metric.package_credit_used) ?? 0
    const remain = asNumber(metric.package_credit_remain)
    fields.remaining = remain ?? (fields.total >= 0 ? Math.max(fields.total - fields.used, 0) : 0)
    const percent = asNumber(metric.value)
    fields.usedPercent = percent ?? (fields.total > 0 ? Math.round((fields.used / fields.total) * 10000) / 100 : 0)
    // -1 是「不限额」哨兵；用 total 判定，避免把超额消耗的负剩余误判成无限。
    fields.unlimited = fields.total < 0
    break
  }

  return { ...fields, isCreditPackage }
}

type QuotaState = Result<QuotaSummary>
type QuotaSuccess = Extract<QuotaState, { readonly success: true }>

// 服务端缓存只用来合并多个窗口的读取，比官方客户端的 10 分钟轮询短得多。
const CACHE_TTL_MS = 60_000

export type QuotaCacheOptions = {
  /** 抓一次额度；异常应在这一层收敛成失败的 Result。 */
  readonly load: () => Promise<QuotaState>
  /** 每次真正抓到新额度时回调，用于广播给所有 TUI。 */
  readonly onRefreshed?: (state: QuotaSuccess) => Promise<void>
  readonly now?: () => number
  readonly ttlMs?: number
}

/**
 * 额度是账号级数据，多个 TUI 会并发读：TTL 缓存 + 单飞合并上游请求。
 * 失败不缓存、不回调：某个窗口的一次网络抖动不能把其他窗口已拿到的正常额度改成「获取失败」。
 */
export function createQuotaCache(options: QuotaCacheOptions) {
  const now = options.now ?? Date.now
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS
  let cache: { readonly state: QuotaSuccess; readonly at: number } | undefined
  /** 账号代次。invalidate 之后，旧代次仍在途的抓取属于旧账号，结果不得再进缓存或广播。 */
  let generation = 0
  let inFlight: { readonly generation: number; readonly promise: Promise<QuotaState> } | undefined

  const refresh = (): Promise<QuotaState> => {
    if (inFlight?.generation === generation) return inFlight.promise
    const started = generation
    const promise = (async () => {
      const state = await options.load()
      if (state.success && started === generation) {
        cache = { state, at: now() }
        // 这里兜住 onRefreshed 的异常：get() 才能始终以 Result 返回。虽然 index.ts 的实现自己也 catch 了，
        // 但那是调用方的日志策略，不能当作契约——没有这层兜底，一次广播异常会让 RPC get 直接 reject。
        await options.onRefreshed?.(state)?.catch(() => undefined)
      }
      return state
    })()
    inFlight = { generation: started, promise }
    // 只清理自己：期间若已 invalidate，inFlight 可能已经指向新一轮抓取。
    const settle = () => {
      if (inFlight?.promise === promise) inFlight = undefined
    }
    void promise.then(settle, settle)
    return promise
  }

  return {
    get: async (): Promise<QuotaState> => (cache && now() - cache.at < ttlMs ? cache.state : refresh()),
    refresh,
    /** 账号变化时调用：旧账号的额度不能留给新账号，也不必等 TTL 自然过期。 */
    invalidate: () => {
      cache = undefined
      generation++
    },
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}
