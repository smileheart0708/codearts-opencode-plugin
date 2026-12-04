import { Credential, Integration } from "@opencode/plugin"
import { OAUTH_METHOD_ID } from "./constants.js"
import { oauth } from "./oauth/config.js"
import type { DPoPKey } from "./oauth/dpop.js"
import { identityFromRefreshToken } from "./oauth/identity.js"
import type { StsCredentials, TokenSet } from "./oauth/token.js"

/**
 * opencode 只把 Credential.OAuth.access 一个字符串交给 provider（落到 settings.apiKey），
 * metadata 不进请求。CodeArts 的 snap-access 请求需要 AK、SK、SecurityToken 三者一起签名，
 * 所以 access 存一个自描述的编码包；后续 provider 实现须按此格式解析。
 * 本模块只保留编码侧：当前 provider 尚未接入，提前放置无调用者的 decoder
 * 会造成死代码，且格式变更时容易漏改。
 */
const PREFIX = "codearts-sts-v1."

export function encodeAccess(credentials: StsCredentials, expires: number) {
  const payload = JSON.stringify({
    ak: credentials.accessKeyID,
    sk: credentials.secretAccessKey,
    st: credentials.securityToken,
    exp: expires,
  })
  return PREFIX + Buffer.from(payload, "utf8").toString("base64url")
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
