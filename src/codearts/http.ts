import { signedHeaders, type SigningCredential } from "./signer.js"

const REQUEST_TIMEOUT_MS = 15_000
const EMPTY_BODY = new Uint8Array()

export type JsonRequest = {
  readonly method: "GET" | "POST"
  readonly url: URL
  readonly headers: Readonly<Record<string, string>>
  /** GET 省略；POST 传 UTF-8 字节，签名与上送的必须是同一份。 */
  readonly body?: Uint8Array
  readonly credential: SigningCredential
}

/** 签名并发送一次 GET/POST，返回解析后的 JSON；非 2xx 与非法 JSON 一律抛错。 */
export async function requestJSON(input: JsonRequest): Promise<unknown> {
  const body = input.body ?? EMPTY_BODY
  const signed = signedHeaders({
    method: input.method,
    url: input.url,
    headers: input.headers,
    body,
    credential: input.credential,
  })
  const response = await fetch(input.url, {
    method: input.method,
    headers: signed,
    ...(input.body === undefined ? {} : { body: input.body as BodyInit }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`CodeArts ${input.url.pathname} returned ${response.status}: ${truncate(text)}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`CodeArts ${input.url.pathname} returned invalid JSON`)
  }
}

function truncate(value: string): string {
  const trimmed = value.trim()
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed
}
