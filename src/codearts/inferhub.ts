import { randomBytes, randomUUID } from "node:crypto"
import { networkInterfaces } from "node:os"
import { IDE_NAME, IDE_VERSION, LANGUAGE, PLUGIN_NAME, PLUGIN_VERSION } from "../constants.js"
import { pickLocalIPv4 } from "./session.js"

const CLIENT_TYPE = "IDE"
const PRIMARY_FUNCTION = "agent"
const AUXILIARY_FUNCTION = "generate"

export type InferhubContext = {
  /** 当前 opencode 会话 ID，对应官方 x-ot-session-id。 */
  readonly sessionID: string
  /** 直接父会话 ID；没有父会话时为空串。 */
  readonly parentSessionID: string
  /** opencode 用户消息 ID，形如 msg_...。 */
  readonly messageID: string
  /** 用户提示标签，写入 x-user-prompt-label 与 body.user_prompt。 */
  readonly promptLabel: string
  readonly modelID: string
  /** 是否属于 agent loop，决定 x-ot-function。 */
  readonly primary: boolean
  /** 是否是用户直接发起的主代理消息；子代理为 false。 */
  readonly userMessage?: boolean
  readonly kind?: string
  readonly now?: Date
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function setHeader(request: Request, name: string, value: string): void {
  try {
    request.headers.set(name, value)
  } catch {
    // Node 的 Headers 只接受 ByteString；提示文本含中文时退化为编码值，避免请求失败。
    request.headers.set(name, encodeURIComponent(value))
  }
}

/**
 * 复刻官方 kernel 的 inferhub 观测上下文。
 * 只处理 chat/completions；业务头先写，签名由调用方在这之后完成。
 */
export async function applyInferhubContext(request: Request, context: InferhubContext): Promise<Request> {
  if (!new URL(request.url).pathname.endsWith("/chat/completions")) return request

  const now = context.now ?? new Date()
  const traceID = randomUUID().replace(/-/g, "")
  const headers: Record<string, string> = {
    "x-ot-trace-id": traceID,
    "x-snap-traceid": traceID,
    "x-ot-span-id": randomBytes(8).toString("hex"),
    "x-ot-session-id": context.sessionID,
    "x-ot-parent-session-id": context.parentSessionID,
    "user-session-id": context.parentSessionID || context.sessionID,
    "x-ot-function": context.primary ? PRIMARY_FUNCTION : (context.kind ?? AUXILIARY_FUNCTION),
    "x-ot-client-type": CLIENT_TYPE,
    "x-ot-client-version": PLUGIN_VERSION,
    "user-msg-id": context.messageID,
    "x-message-id": context.messageID,
    "created-time": now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    "model-id": context.modelID,
    // SessionHttpRequest.model 是 Model.Ref（只有 id/providerID），没有展示名，model-name 只能用 id 顶替。
    "model-name": encodeURIComponent(context.modelID),
    "client-ip": pickLocalIPv4(networkInterfaces()),
    "plugin-name": PLUGIN_NAME,
    "plugin-version": PLUGIN_VERSION,
    "ide-name": IDE_NAME,
    "ide-version": IDE_VERSION,
    "X-Language": LANGUAGE,
  }
  if (context.userMessage ?? context.primary) headers["x-session-user-message"] = "true"
  if (context.promptLabel) headers["x-user-prompt-label"] = context.promptLabel

  for (const [name, value] of Object.entries(headers)) setHeader(request, name, value)
  return withUserPrompt(request, context.promptLabel)
}

/**
 * 官方 kernel 把 x-user-prompt-label 复制进请求体 user_prompt，后台据此显示“请求”。
 * opencode core 在 hook 替换 Request 后会发送替换后的 body，因此可以安全地补齐该字段。
 */
async function withUserPrompt(request: Request, label: string): Promise<Request> {
  if (label === "") return request
  let payload: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(await request.clone().text())
    if (!isRecord(parsed)) return request
    payload = parsed
  } catch {
    return request
  }
  if (payload.user_prompt === label) return request
  return new Request(request, { body: JSON.stringify({ ...payload, user_prompt: label }) })
}
