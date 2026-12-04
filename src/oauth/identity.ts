export type Identity = {
  accountID: string
  userID: string
  userName: string
}

/**
 * STS 的换 token 响应不带用户信息，官方客户端从 refresh_token 的 user_profile 声明里读，
 * 只有该声明缺失时才回退到签名调用 /v5/caller-identity。插件沿用前一条，省一次签名请求。
 */
export function identityFromRefreshToken(refresh: string): Identity | undefined {
  const parts = refresh.split(".")
  if (parts.length !== 3) return undefined
  try {
    const payload: unknown = JSON.parse(decodeBase64(parts[1]))
    if (typeof payload !== "object" || payload === null) return undefined
    const profile = (payload as Record<string, unknown>).user_profile
    if (typeof profile !== "string" || profile === "") return undefined
    const parsed: unknown = JSON.parse(decodeBase64(profile))
    if (typeof parsed !== "object" || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    const accountID = record.account_id
    const userID = record.principal_id
    const urn = record.principal_urn
    if (typeof accountID !== "string" || accountID === "") return undefined
    if (typeof userID !== "string" || userID === "") return undefined
    return { accountID, userID, userName: userNameFromURN(typeof urn === "string" ? urn : "") }
  } catch {
    return undefined
  }
}

/** principal_urn 形如 `iam::<domain>:user/<name>`，取最后一段作为账号名。 */
function userNameFromURN(urn: string) {
  const name = urn.slice(urn.lastIndexOf(":") + 1)
  return name.includes("/") ? name.slice(name.indexOf("/") + 1) : name
}

function decodeBase64(value: string) {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
}
