const CHAT_PATH = "/chat/completions"

/**
 * snap-access 网关对 chat/completions 请求体的硬上限是 10 MiB（按 Content-Length 计：
 * 10,485,700 字节通过、10,485,820 字节被拒）。超限时仍返回 200 + `text/event-stream`，
 * 流里只有一条被 opencode 当未知字段忽略的
 * `{"text":"[DONE]","error_code":"InferHub.001001005.400"}` 事件，表现为
 * "OpenAI Chat stream ended without finish_reason"。响应侧由 gateway-guard 兜底改写。
 *
 * 官方 AgentKernel 的对应实现是 trim-image-budget：按非图片内容动态计算图片预算，
 * 超预算时从最旧的 data:image 开始替换为文本占位。这里沿用同一算法。官方取
 * 8 MiB 网关 + 512 KiB 余量；本插件只服务 cn-north-4，按实测上限取 10 MiB。
 */
/** cn-north-4 实测值；上游调整上限时需同步，否则边界请求会回到 gateway-guard 或原始错误路径。 */
const GATEWAY_BODY_BYTES = 10 * 1024 * 1024
/**
 * 网关按请求体字节精确计数，无需为头部预留。余量只吸收 JSON.parse → JSON.stringify
 * 重编码的漂移，因此远小于官方；重编码后仍超限时下方会继续丢图。
 */
const SAFETY_MARGIN_BYTES = 64 * 1024
/** 官方按每个图片 part 的包装开销计 48 字节。 */
const IMAGE_PART_OVERHEAD_BYTES = 48
const TRIM_THRESHOLD_BYTES = GATEWAY_BODY_BYTES - SAFETY_MARGIN_BYTES
export const IMAGE_REMOVED = "[image omitted: request image size budget exceeded]"

// 只有最终仍超过网关上限的请求才需要 response guard；已裁剪成功的请求不应把普通参数错误误判为上下文超限。
// 用 WeakSet 按 Request 身份标记：裁剪会生成新的 Request，response hook 只看最终发送的那个对象。
const overGatewayLimit = new WeakSet<Request>()

export function wasOverGatewayLimit(request: Request): boolean {
  return overGatewayLimit.has(request)
}

type ImagePart = Record<string, unknown> & {
  type: string
  image_url?: { readonly url: string }
}

type DataImage = {
  readonly part: ImagePart
  readonly bytes: number
}

/**
 * 在签名前把超限的请求体收缩到安全范围。只处理内联 data:image，文本和工具调用
 * 一律保留；从最旧的图片开始替换，最近查看的截图仍然可见。
 * 非图片内容本身超限时无法在这里修复，届时由 gateway-guard 转成可压缩的错误。
 */
export async function boundChatBody(request: Request): Promise<Request> {
  if (request.method !== "POST" || !new URL(request.url).pathname.endsWith(CHAT_PATH)) return request

  const bytes = new Uint8Array(await request.clone().arrayBuffer())
  if (bytes.byteLength < TRIM_THRESHOLD_BYTES) return request

  const payload = parseObject(bytes)
  if (!payload || !Array.isArray(payload.messages)) return request
  const images = dataImageParts(payload.messages)
  if (images.length === 0) {
    // 非图片内容无法在这里裁剪；超过网关时由 response hook 兜底。
    if (bytes.byteLength >= GATEWAY_BODY_BYTES) overGatewayLimit.add(request)
    return request
  }

  const imageBytes = images.reduce((total, image) => total + image.bytes, 0)
  const budget = Math.max(
    0,
    GATEWAY_BODY_BYTES - (bytes.byteLength - imageBytes) - SAFETY_MARGIN_BYTES,
  )
  if (imageBytes <= budget) {
    if (bytes.byteLength >= GATEWAY_BODY_BYTES) overGatewayLimit.add(request)
    return request
  }

  let kept = imageBytes
  let dropped = 0
  for (const image of images) {
    if (kept <= budget) break
    kept -= image.bytes
    dropImage(image)
    dropped += 1
  }

  // 预算基于原始字节估算；重编码可能改变字节数，用真实长度兜底，必要时继续丢图。
  let encoded = encode(payload)
  while (encoded.byteLength > TRIM_THRESHOLD_BYTES && dropped < images.length) {
    dropImage(images[dropped]!)
    dropped += 1
    encoded = encode(payload)
  }

  console.warn(
    `[codearts] request body ${bytes.byteLength}B exceeds the gateway budget; ` +
      `replaced ${dropped}/${images.length} oldest inline images with a placeholder`,
  )
  const bounded = new Request(request, { body: encoded })
  // 原请求若带 content-length，重编码后的长度已不同；交给 fetch 重新计算。
  bounded.headers.delete("content-length")
  if (encoded.byteLength >= GATEWAY_BODY_BYTES) overGatewayLimit.add(bounded)
  return bounded
}

function dropImage(image: DataImage): void {
  image.part.type = "text"
  image.part.text = IMAGE_REMOVED
  delete image.part.image_url
}

function encode(payload: Record<string, unknown>): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify(payload))
}

function dataImageParts(messages: ReadonlyArray<unknown>): DataImage[] {
  const images: DataImage[] = []
  for (const message of messages) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue
    for (const candidate of message.content) {
      if (
        isRecord(candidate) &&
        candidate.type === "image_url" &&
        isRecord(candidate.image_url) &&
        typeof candidate.image_url.url === "string" &&
        candidate.image_url.url.startsWith("data:image/")
      ) {
        images.push({
          part: candidate as ImagePart,
          bytes: candidate.image_url.url.length + IMAGE_PART_OVERHEAD_BYTES,
        })
      }
    }
  }
  return images
}

function parseObject(bytes: Uint8Array): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
