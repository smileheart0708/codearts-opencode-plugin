import { createHash } from "node:crypto"
import { appendFileSync } from "node:fs"
import { API_BASE_URL } from "../constants.js"
import { codeArtsHeaders } from "./headers.js"
import { signedHeaders, type SigningCredential } from "./signer.js"

export const CHAT_SESSION_HEARTBEAT_URL = `${API_BASE_URL}/snap-manager/v1/chat-session/heartbeat`

export type ChatSessionStatus = "busy" | "idle"

/**
 * 真机排查开关：把值设成文件路径（`opencode service set env CODEARTS_HEARTBEAT_DEBUG <path>`），
 * 只记录状态码/根会话 ID/错误体，不记录任何凭证。默认关闭。
 */
function debug(line: string) {
  const file = process.env.CODEARTS_HEARTBEAT_DEBUG
  if (!file) return
  try {
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // 调试日志不能影响心跳。
  }
}

/** 账号指纹只用于重启后匹配租约，不落明文凭证。 */
export function credentialFingerprint(credential: SigningCredential): string {
  return createHash("sha256").update(credential.accessKeyID).digest("hex").slice(0, 16)
}

export type ChatSessionHeartbeat = {
  readonly rootSessionID: string
  readonly status: ChatSessionStatus
  readonly credential: SigningCredential
  /** 测试用；生产固定走 CHAT_SESSION_HEARTBEAT_URL。 */
  readonly url?: string
  /** 测试用；生产走全局 fetch。 */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
  readonly signal?: AbortSignal
}

/**
 * snap-manager 用 `user-session-id` 标记云端会话槽位：busy 占槽，idle 释放。
 * 与官方 kernel 一致：`status` 是 query 参数，body 是空对象，AK/SK 走同一套 SDK-HMAC-SHA256 签名。
 */
export async function sendChatSessionHeartbeat(input: ChatSessionHeartbeat): Promise<void> {
  const url = new URL(input.url ?? CHAT_SESSION_HEARTBEAT_URL)
  url.searchParams.set("status", input.status)
  const body = new TextEncoder().encode("{}")
  const headers = {
    ...codeArtsHeaders(input.credential),
    "content-type": "application/json",
    "user-session-id": input.rootSessionID,
  }
  const signed = signedHeaders({
    method: "PUT",
    url,
    headers,
    body,
    credential: input.credential,
  })
  const response = await (input.fetch ?? globalThis.fetch)(url.toString(), {
    method: "PUT",
    headers: signed,
    body,
    signal: input.signal,
  }).catch((error: unknown) => {
    debug(`heartbeat status=${input.status} root=${input.rootSessionID} error=${String(error)}`)
    throw error
  })
  debug(`heartbeat status=${input.status} root=${input.rootSessionID} http=${response.status}`)
  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    debug(`heartbeat failed status=${input.status} root=${input.rootSessionID} http=${response.status} body=${detail.slice(0, 300)}`)
    throw new Error(`chat-session heartbeat ${input.status} failed: HTTP ${response.status}`)
  }
}