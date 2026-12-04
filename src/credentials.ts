import { Credential, Integration } from "@opencode/plugin"
import { OAUTH_METHOD_ID } from "./constants.js"
import { oauth } from "./oauth/config.js"
import type { DPoPKey } from "./oauth/dpop.js"
import { identityFromRefreshToken } from "./oauth/identity.js"
import type { StsCredentials, TokenSet } from "./oauth/token.js"

/**
 * opencode 只把 Credential.OAuth.access 一个字符串交给 provider（落到 settings.apiKey），
 * metadata 不进请求。CodeArts 的 snap-access 请求需要 AK、SK、SecurityToken 三者一起签名，
 * 所以 access 存一个自描述的编码包；hooks/chat.ts 与模型列表都从这里解码。
 */
export const ACCESS_PREFIX = "codearts-sts-v1."

export function encodeAccess(credentials: StsCredentials, expires: number) {
  const payload = JSON.stringify({
    ak: credentials.accessKeyID,
    sk: credentials.secretAccessKey,
    st: credentials.securityToken,
    exp: expires,
  })
  return ACCESS_PREFIX + Buffer.from(payload, "utf8").toString("base64url")
}

/** 解码 access；格式或字段不完整时直接抛错，调用方据此回退到快照或提示重新登录。 */
export function decodeAccess(access: string): StsCredentials {
  if (!access.startsWith(ACCESS_PREFIX)) throw new Error("CodeArts 凭证缺少 STS 前缀")
  const decoded = Buffer.from(access.slice(ACCESS_PREFIX.length), "base64url").toString("utf8")
  let payload: unknown
  try {
    payload = JSON.parse(decoded)
  } catch {
    throw new Error("CodeArts 凭证不是有效的 JSON")
  }
  if (!isRecord(payload)) throw new Error("CodeArts 凭证格式不正确")
  const ak = payload.ak
  const sk = payload.sk
  const st = payload.st
  if (typeof ak !== "string" || typeof sk !== "string" || typeof st !== "string" || !ak || !sk || !st) {
    throw new Error("CodeArts 凭证缺少 AK/SK/SecurityToken")
  }
  return { accessKeyID: ak, secretAccessKey: sk, securityToken: st }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * 落库时 access 放签名材料，refresh 放 STS 的 refresh_token，
 * metadata 放只有刷新才需要的 code_verifier 与 DPoP 私钥，以及用于显示账号名的身份字段。
 */
export function toCredential(input: {
  tokens: TokenSet
  dpop: DPoPKey
  codeVerifier: string
  previous?: Credential.OAuth
}): Credential.OAuth {
  const refresh = input.tokens.refresh === "" ? (input.previous?.refresh ?? "") : input.tokens.refresh
  const metadata: Record<string, unknown> = {
    ...input.previous?.metadata,
    region: oauth.region,
    codeVerifier: input.codeVerifier,
    dpopKey: input.dpop.privateJWK,
  }
  const identity = identityFromRefreshToken(refresh)
  if (identity) {
    metadata.account = identity.userName
    metadata.userID = identity.userID
    metadata.domainID = identity.accountID
  }
  return Credential.OAuth.make({
    type: "oauth",
    methodID: Integration.MethodID.make(OAUTH_METHOD_ID),
    refresh,
    access: encodeAccess(input.tokens.credentials, input.tokens.expires),
    expires: input.tokens.expires,
    metadata,
  })
}
