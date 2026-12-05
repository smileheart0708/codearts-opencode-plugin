import { randomUUID } from "node:crypto"
import { API_BASE_URL, LANGUAGE, USER_AGENT } from "../constants.js"
import { requestJSON } from "./http.js"
import type { SigningCredential } from "./signer.js"

/**
 * 官方 `Qe.getInstance()` 的 ops 前缀：商用版是 `/v1/ops`，
 * 内网版才是 `/PromptCenterService/v1/ops`（与 thinking-variants 同款差异）。
 */
const OPS_PATH = "/v1/ops"
/** 官方所有 ops 请求都带 channel=IDE；服务端按渠道下发不同活动，缺了拿不到活动。 */
const CHANNEL = "IDE"
/** axios 默认 Accept，官方由传输层补，不参与签名。 */
const ACCEPT = "application/json, text/plain, */*"

/** 一个活动下可分别领取的权益（如分段奖励）；普通活动为 null。 */
export type WelfareClaimAction = {
  readonly benefitId: string
  readonly benefitText: string
  /** ELIGIBLE / CLAIMED / CONFIRMED / CONSUMED，原样透传。 */
  readonly status: string
  /** 该档自己的按钮文案：先取 displayConfig，缺省走官方 i18n 回退（见 claimText）。 */
  readonly actionText: string
}

/**
 * 福利活动快照，同时作为 RPC 输出结构：字段（含 claimActions）与 `rpc.ts` 的
 * `WelfareCampaignSchema` 一一对应且禁止额外字段；增删字段必须同步 schema，
 * 否则输出契约与实际负载不一致。
 */
export type WelfareCampaign = {
  readonly campaignId: number
  readonly title: string
  readonly claimable: boolean
  readonly description: string
  /** displayConfig.jumpUrl：status 为 null 时按钮是「去认证/去登录」而不是领取。 */
  readonly jumpUrl: string
  /** 当前状态对应的官方按钮文案；活动与档位都按各自 status 在这层算好。 */
  readonly actionText: string
  readonly pendingTotalAmount: number
  readonly claimActions: readonly WelfareClaimAction[]
}

export type WelfareClaimResult = {
  readonly ok: boolean
  readonly message: string
  /** CLAIMED / CONFIRMED / CONSUMED；失败时为空串。 */
  readonly status: string
  readonly amount: number
}

/**
 * 官方 `Nx()` 的业务头，逐字复刻：只有这五个进 SignedHeaders。
 * 商用版 `x-auth-token` 是空串（`Lr()` 在 Hc 版本返回 ""），鉴权靠 AK/SK + X-Security-Token。
 */
export function welfareHeaders(): Record<string, string> {
  return {
    "x-snap-traceid": randomUUID().replaceAll("-", ""),
    "Content-Type": "application/json",
    "x-auth-token": "",
    "Agent-Type": "PromptCenter",
    "X-Language": LANGUAGE,
  }
}

/** SDK 客户端级默认头：实际发送但不参与签名，官方签名器也覆盖不到这两个头。 */
export function welfareTransportHeaders(): Record<string, string> {
  return { "User-Agent": USER_AGENT, Accept: ACCEPT }
}

/** 活动列表：GET /v1/ops/delivery?channel=IDE。信封为 {code,message,data:{items}}。 */
export async function fetchWelfare(credential: SigningCredential): Promise<readonly WelfareCampaign[]> {
  const url = new URL(`${API_BASE_URL}${OPS_PATH}/delivery`)
  url.searchParams.set("channel", CHANNEL)
  const payload = await requestJSON({
    method: "GET",
    url,
    headers: welfareHeaders(),
    unsignedHeaders: welfareTransportHeaders(),
    credential,
  })
  return parseWelfare(payload)
}

export function parseWelfare(payload: unknown): readonly WelfareCampaign[] {
  const root = asRecord(payload)
  if (!root) throw new Error("CodeArts 福利响应格式不正确")
  if (asNumber(root.code) !== 0) throw new Error(asString(root.message) || "CodeArts 福利请求失败")
  const items = asRecord(root.data)?.items
  if (!Array.isArray(items)) return []
  const campaigns: WelfareCampaign[] = []
  for (const item of items) {
    const campaign = parseCampaign(item)
    if (campaign) campaigns.push(campaign)
  }
  return campaigns
}

/**
 * 领取 + 确认到账。
 *
 * claim 只创建发放记录（status=CLAIMED），必须再 confirm 才变 CONFIRMED；
 * 两步没有事务，官方也是 claim 成功后立刻 confirm，这里保持不变。
 */
export async function claimWelfare(
  credential: SigningCredential,
  input: { campaignId: number; benefitId?: string },
): Promise<WelfareClaimResult> {
  const claimed = await claimCampaign(credential, input)
  if (!claimed.ok) return claimed
  const confirmed = await confirmCampaign(credential, input).catch(
    (error: unknown): WelfareClaimResult => ({
      ok: false,
      message: error instanceof Error ? error.message : "确认到账失败",
      status: claimed.status,
      amount: claimed.amount,
    }),
  )
  // 权益已经领到（CLAIMED），只是没确认到账；如实回报，不要谎报成领取失败。
  if (!confirmed.ok) {
    return {
      ok: false,
      message: `已领取，确认到账失败：${confirmed.message}`,
      status: claimed.status,
      amount: claimed.amount,
    }
  }
  // 金额只能取 claim 的结果：confirm 返回的是**该活动最早一笔待确认记录**（实测金额/时间都是旧的），
  // 官方 UI 也只拿它判断 status，不展示金额。
  return { ok: true, message: confirmed.message, status: confirmed.status, amount: claimed.amount }
}

export async function claimCampaign(
  credential: SigningCredential,
  input: { campaignId: number; benefitId?: string },
): Promise<WelfareClaimResult> {
  const payload = await requestJSON({
    method: "POST",
    url: new URL(`${API_BASE_URL}${OPS_PATH}/claim`),
    headers: welfareHeaders(),
    unsignedHeaders: welfareTransportHeaders(),
    body: jsonBody({
      campaignId: input.campaignId,
      idempotentKey: idempotentKey(input),
      channel: CHANNEL,
      ...(input.benefitId === undefined ? {} : { benefitId: input.benefitId }),
    }),
    credential,
  })
  return readClaimResult(payload)
}

export async function confirmCampaign(
  credential: SigningCredential,
  input: { campaignId: number; benefitId?: string },
): Promise<WelfareClaimResult> {
  const payload = await requestJSON({
    method: "POST",
    url: new URL(`${API_BASE_URL}${OPS_PATH}/confirm`),
    headers: welfareHeaders(),
    unsignedHeaders: welfareTransportHeaders(),
    body: jsonBody({
      campaignId: input.campaignId,
      ...(input.benefitId === undefined ? {} : { benefitId: input.benefitId }),
    }),
    credential,
  })
  return readClaimResult(payload)
}

/** 官方 `O(ne,ce)`：`claim_<campaignId>_<benefitId|all>_<毫秒时间戳>`，服务端按它去重。 */
export function idempotentKey(input: { campaignId: number; benefitId?: string }): string {
  return `claim_${input.campaignId}_${input.benefitId ?? "all"}_${Date.now()}`
}

/** claim/confirm 都是 HTTP 200 + 业务码：code!==0 表示业务失败，message 可直接给用户看。 */
export function readClaimResult(payload: unknown): WelfareClaimResult {
  const root = asRecord(payload)
  if (!root) return { ok: false, message: "CodeArts 福利响应格式不正确", status: "", amount: 0 }
  if (asNumber(root.code) !== 0) {
    return { ok: false, message: asString(root.message) || "领取失败", status: "", amount: 0 }
  }
  const data = asRecord(root.data)
  return {
    ok: true,
    message: asString(root.message),
    status: asString(data?.status),
    amount: asNumber(data?.totalAmount) ?? 0,
  }
}

function parseCampaign(value: unknown): WelfareCampaign | undefined {
  const item = asRecord(value)
  if (!item) return undefined
  const campaignId = asNumber(item.campaignId)
  const title = asString(item.title)
  if (campaignId === undefined || title === "") return undefined
  const display = parseDisplayConfig(item.displayConfig)
  const description = asString(item.description)
  return {
    campaignId,
    title,
    claimable: item.claimable === true,
    description: description || display.description,
    jumpUrl: display.jumpUrl,
    actionText: claimText(display.claimButtonText, asString(item.status)),
    pendingTotalAmount: asNumber(item.pendingTotalAmount) ?? 0,
    claimActions: parseClaimActions(item.claimActions, display.claimButtonText),
  }
}

type DisplayConfig = {
  readonly description: string
  readonly jumpUrl: string
  readonly claimButtonText: Readonly<Record<string, string>>
}

/**
 * displayConfig 是**字符串化的 JSON**（服务端如此下发），文案与跳转都在里面。
 * 解析失败按空配置处理：活动本身仍然可用，只是按钮少了自定义文案。
 */
function parseDisplayConfig(value: unknown): DisplayConfig {
  const empty: DisplayConfig = { description: "", jumpUrl: "", claimButtonText: {} }
  if (typeof value !== "string" || value === "") return empty
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return empty
  }
  const record = asRecord(parsed)
  if (!record) return empty
  const claimButtonText: Record<string, string> = {}
  for (const [status, text] of Object.entries(asRecord(record.claimButtonText) ?? {})) {
    const label = asString(text)
    if (label !== "") claimButtonText[status] = label
  }
  return {
    description: asString(record.description),
    jumpUrl: asString(record.jumpUrl),
    claimButtonText,
  }
}

function parseClaimActions(
  value: unknown,
  labels: Readonly<Record<string, string>>,
): readonly WelfareClaimAction[] {
  if (!Array.isArray(value)) return []
  const actions: WelfareClaimAction[] = []
  for (const item of value) {
    const action = asRecord(item)
    if (!action) continue
    const benefitId = typeof action.benefitId === "number" ? String(action.benefitId) : asString(action.benefitId)
    if (benefitId === "") continue
    const status = asString(action.status)
    actions.push({
      benefitId,
      benefitText: asString(action.benefitText),
      status,
      // 官方按档位自己的 status 取文案（Ar(claimButtonText, action.status)），
      // 用活动级状态会给出与档位实际状态矛盾的按钮文案。
      actionText: claimText(labels, status),
    })
  }
  return actions
}

/**
 * 官方 `Ar()` 的文案回退：先取 displayConfig 里该状态的文案，缺失时按官方 i18n 回退
 * （ELIGIBLE→立即领取，已领取类→已领取）。status 为空表示用户未满足触发条件，
 * 官方按钮是去认证/去登录，这里沿用 TUI 的「未参与」；未知状态原样透传，
 * 既不丢服务端新增状态，也不把它误标成「已领取」。
 */
function claimText(labels: Readonly<Record<string, string>>, status: string): string {
  const key = status === "" ? "ENTRY" : status
  const label = labels[key]
  if (label !== undefined) return label
  if (key === "ENTRY") return "未参与"
  if (key === "ELIGIBLE") return "立即领取"
  if (key === "CLAIMED" || key === "CONFIRMED" || key === "CONSUMED") return "已领取"
  return status
}

function jsonBody(value: Record<string, unknown>): Uint8Array {
  return new Uint8Array(Buffer.from(JSON.stringify(value)))
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}
