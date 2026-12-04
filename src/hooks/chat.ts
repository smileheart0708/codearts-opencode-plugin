import { randomUUID } from "node:crypto"
import type { SessionHttpRequest } from "@opencode/plugin/promise/session"
import { signedHeaders } from "../codearts/signer.js"
import { APP_ID, LANGUAGE } from "../constants.js"
import { ACCESS_PREFIX, decodeAccess } from "../credentials.js"

const AUTHORIZATION_PREFIX = "Bearer "

/**
 * opencode 把 credential.access 注入成 `Authorization: Bearer <access>`。
 * 这里把它换成 CodeArts 的签名头：先补齐所有业务头，再算 body 哈希和签名，
 * 签名之后不能再增删头（SignedHeaders 已固定）。
 */
export async function signChatRequest(event: SessionHttpRequest): Promise<void> {
  await signRequest(event.request)
}

/** 与 session 解耦的签名步骤，便于用真实 Request 直接验证。 */
export async function signRequest(request: Request): Promise<void> {
  const authorization = request.headers.get("authorization")
  if (!authorization?.startsWith(AUTHORIZATION_PREFIX)) return
  const access = authorization.slice(AUTHORIZATION_PREFIX.length)
  if (!access.startsWith(ACCESS_PREFIX)) return

  const credential = decodeAccess(access)
  // 读克隆体，原请求体保持不变；body 哈希必须覆盖实际发送的字节。
  const body = new Uint8Array(await request.clone().arrayBuffer())
  const headers = toRecord(request.headers)
  delete headers.authorization
  headers["x-auth-token"] = credential.securityToken
  headers["app-id"] = APP_ID
  headers["is_confidential"] = "false"
  headers["x-snap-traceid"] = randomUUID().replaceAll("-", "")
  headers["x-language"] = LANGUAGE
  headers["x-security-token"] = credential.securityToken

  const signed = signedHeaders({
    method: request.method,
    url: new URL(request.url),
    headers,
    body,
    credential,
  })
  for (const [name, value] of Object.entries(signed)) request.headers.set(name, value)
}

function toRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, name) => {
    out[name.toLowerCase()] = value
  })
  return out
}