import { createHash, createHmac } from "node:crypto"

export const SIGNING_ALGORITHM = "SDK-HMAC-SHA256"

/** STS 临时凭证三元组，三者必须一起参与签名。 */
export type SigningCredential = {
  readonly accessKeyID: string
  readonly secretAccessKey: string
  readonly securityToken: string
}

export type SignedRequestInput = {
  readonly method: string
  readonly url: URL
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
  readonly credential: SigningCredential
  /** 测试用；生产请求始终取当前时间。 */
  readonly now?: Date
}

type CanonicalInput = {
  readonly method: string
  readonly url: URL
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

// 这些头由传输层生成。把它们签进 canonical 只会得到一个与实际上送值不一致的签名。
const TRANSPORT_OWNED = new Set([
  "authorization",
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "expect",
])

export function signedHeaders(input: SignedRequestInput): Record<string, string> {
  const headers = lowercased(input.headers)
  for (const name of TRANSPORT_OWNED) delete headers[name]

  const date = headers["x-sdk-date"] ?? formatDate(input.now ?? new Date())
  headers["x-sdk-date"] = date
  if (input.credential.securityToken !== "") headers["x-security-token"] = input.credential.securityToken

  const request = assemble({ method: input.method, url: input.url, headers, body: input.body })
  const stringToSign = [SIGNING_ALGORITHM, date, sha256Hex(request.canonical)].join("\n")
  const signature = hmacHex(input.credential.secretAccessKey, stringToSign)

  return {
    ...headers,
    authorization:
      `${SIGNING_ALGORITHM} Access=${input.credential.accessKeyID}` +
      `, SignedHeaders=${request.signedNames}, Signature=${signature}`,
  }
}

/** 暴露给测试：不依赖签名密钥就能核对 canonical 的每一段。 */
export function canonicalRequest(input: CanonicalInput): string {
  return assemble({
    method: input.method,
    url: input.url,
    headers: lowercased(input.headers),
    body: input.body,
  }).canonical
}

function assemble(input: CanonicalInput) {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(input.headers)) {
    if (!TRANSPORT_OWNED.has(name)) headers[name] = value
  }
  // 官方签名器总是把 host 写进 canonical；它不出现在返回值里，由 fetch 自动填充。
  headers.host = input.url.host

  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map((name) => `${name}:${headers[name].trim()}\n`).join("")
  const signedNames = names.join(";")
  const payloadHash = sha256Hex(input.body)
  const canonical = [
    input.method.toUpperCase(),
    canonicalURI(input.url),
    canonicalQuery(input.url),
    canonicalHeaders,
    signedNames,
    payloadHash,
  ].join("\n")
  return { canonical, signedNames }
}

function canonicalURI(url: URL): string {
  const encoded = url.pathname.split("/").map((segment) => encodeURIComponent(segment)).join("/")
  return encoded.endsWith("/") ? encoded : `${encoded}/`
}

function canonicalQuery(url: URL): string {
  const grouped = new Map<string, string[]>()
  for (const [name, value] of url.searchParams) {
    const values = grouped.get(name)
    if (values) values.push(value)
    else grouped.set(name, [value])
  }
  return [...grouped.keys()]
    .sort()
    .flatMap((name) => (grouped.get(name) ?? []).sort().map((value) => `${escape(name)}=${escape(value)}`))
    .join("&")
}

// url.QueryEscape 在 Go 侧用 %20；encodeURIComponent 同样不会产生 "+"。
function escape(value: string): string {
  return encodeURIComponent(value)
}

function formatDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")
}

function lowercased(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) out[name.toLowerCase()] = value
  return out
}

function sha256Hex(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex")
}

function hmacHex(key: string, message: string): string {
  return createHmac("sha256", key).update(message).digest("hex")
}