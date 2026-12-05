import { codeArtsHeaders } from "../codearts/headers.js"
import { signedHeaders, type SigningCredential } from "../codearts/signer.js"
import { ACCESS_PREFIX, decodeAccess } from "../credentials.js"

const AUTHORIZATION_PREFIX = "Bearer "

/**
 * opencode 把 credential.access 注入成 `Authorization: Bearer <access>`。
 * 从请求里取出 CodeArts STS 凭证；不是本插件的凭证时返回 undefined。
 */
export function credentialFromRequest(request: Request): SigningCredential | undefined {
  const authorization = request.headers.get("authorization")
  if (!authorization?.startsWith(AUTHORIZATION_PREFIX)) return undefined
  const access = authorization.slice(AUTHORIZATION_PREFIX.length)
  if (!access.startsWith(ACCESS_PREFIX)) return undefined
  return decodeAccess(access)
}

/** 与 session 解耦的签名步骤，便于用真实 Request 直接验证。 */
export async function signRequest(request: Request): Promise<void> {
  const credential = credentialFromRequest(request)
  if (!credential) return

  // 读克隆体，原请求体保持不变；body 哈希必须覆盖实际发送的字节。
  const body = new Uint8Array(await request.clone().arrayBuffer())
  const headers = toRecord(request.headers)
  delete headers.authorization
  // inferhub 上下文已经生成了 x-snap-traceid；签名阶段必须沿用同一个值。
  const traceID = headers["x-snap-traceid"]
  Object.assign(headers, codeArtsHeaders(credential, traceID))

  // 签名之后不能再增删头（SignedHeaders 已固定）。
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