import { oauth } from "./config.js"
import { signDPoPProof, type DPoPKey } from "./dpop.js"

/** STS 返回的临时凭证三元组：三者必须同时参与 SDK-HMAC-SHA256 签名。 */
export type StsCredentials = {
  accessKeyID: string
  secretAccessKey: string
  securityToken: string
}

export type TokenSet = {
  credentials: StsCredentials
  /** 刷新响应可能不带新的 refresh_token，此时为空串，由调用方沿用旧值。 */
  refresh: string
  /** epoch 毫秒。 */
  expires: number
}

export function exchangeCode(input: {
  code: string
  codeVerifier: string
  redirectUri: string
  dpop: DPoPKey
}): Promise<TokenSet> {
  return requestTokens(
    {
      client_id: oauth.clientID,
      code: input.code,
      code_verifier: input.codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: input.redirectUri,
    },
    input.dpop,
  )
}

export function refreshTokens(input: { refresh: string; codeVerifier: string; dpop: DPoPKey }): Promise<TokenSet> {
  return requestTokens(
    {
      client_id: oauth.clientID,
      code_verifier: input.codeVerifier,
      grant_type: "refresh_token",
      refresh_token: input.refresh,
    },
    input.dpop,
  )
}

async function requestTokens(form: Record<string, string>, dpop: DPoPKey): Promise<TokenSet> {
  const endpoint = `${oauth.sts}${oauth.tokenPath}`
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      DPoP: signDPoPProof(dpop, "POST", endpoint),
    },
    body: new URLSearchParams(form).toString(),
  })
  const body = await response.text()
  if (!response.ok) throw new Error(describeFailure(response.status, body))
  return readTokens(body)
}

function readTokens(body: string): TokenSet {
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== "object" || parsed === null) throw new Error("CodeArts 令牌响应不是 JSON 对象")
  const record = parsed as Record<string, unknown>
  // 商用站返回 credentials，历史形态返回 credential，两者字段名不同但语义一致。
  const modern = readCredentials(record.credentials, "access_key_id", "secret_access_key", "security_token", "expiration")
  const legacy = readCredentials(record.credential, "access", "secret", "securitytoken", "expires_at")
  const credentials = modern ?? legacy
  if (!credentials) throw new Error("CodeArts 令牌响应缺少临时凭证")
  const refresh = record.refresh_token
  return {
    credentials: credentials.credentials,
    refresh: typeof refresh === "string" ? refresh : "",
    expires: parseExpiration(credentials.expiration),
  }
}

function readCredentials(
  value: unknown,
  accessKeyID: string,
  secretAccessKey: string,
  securityToken: string,
  expiration: string,
) {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  const keys = [record[accessKeyID], record[secretAccessKey], record[securityToken]]
  if (!keys.every((field): field is string => typeof field === "string" && field !== "")) return undefined
  const expiresAt = record[expiration]
  return {
    credentials: { accessKeyID: keys[0], secretAccessKey: keys[1], securityToken: keys[2] } satisfies StsCredentials,
    expiration: typeof expiresAt === "string" ? expiresAt : "",
  }
}

/** 响应只给绝对时间；给不出可信值时按一小时处理，宁可早刷新。 */
function parseExpiration(raw: string) {
  const parsed = raw === "" ? Number.NaN : Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : Date.now() + 3600_000
}

/** 只回显 OAuth/STS 的错误字段，避免把凭证内容带进错误信息。 */
function describeFailure(status: number, body: string) {
  let detail = ""
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Record<string, unknown>
      for (const field of ["error_description", "error_message", "error_msg", "error_code", "error"]) {
        const value = record[field]
        if (typeof value === "string" && value !== "") {
          detail = value
          break
        }
      }
    }
  } catch {
    detail = ""
  }
  return `CodeArts 令牌接口返回 ${status}${detail === "" ? "" : `：${detail}`}`
}
