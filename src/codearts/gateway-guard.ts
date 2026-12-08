/**
 * snap-access 网关在请求体超过 10 MiB 时不是返回 4xx，而是 200 + `text/event-stream`，
 * 流里只有一条 `{"text":"[DONE]","error_code":"InferHub.001001005.400"}` 事件。opencode
 * 的 ai-sdk 只看 2xx 就进流解析，把该事件当未知字段丢掉，最终报
 * "OpenAI Chat stream ended without finish_reason"，且不会触发上下文压缩。
 *
 * 这里在 http.response 上扫描前 64 KiB 的所有 `data:` 行：命中该错误码就替换成
 * `413 + context_length_exceeded`，让 opencode 核心把它归为 context_overflow，走原生压缩；
 * 否则原样透传，保持流式输出。只扫描本插件确实超过网关上限的请求，避免把普通参数错误
 * 误判成上下文超限；按行而不是按首个事件扫描，因为 CodeArts 可能先发 role-only/心跳事件。
 */
/** 实测体量错误码；上游改码时同步这里，否则会退化为原来的 finish_reason 报错。 */
const GATEWAY_OVERFLOW_CODE = "InferHub.001001005.400"
// shortcut: 只扫描前 64 KiB 的 data: 行；实测体量错误帧很小，若上游改到更后面或换非 data: 格式再扩大解析范围。
const MAX_HEAD_BYTES = 64 * 1024

/** overGatewayLimit=false 时直接透传：正常请求不进入 SSE 解析，不增加首包延迟。 */
export async function rewriteGatewayOverflow(response: Response, overGatewayLimit = true): Promise<Response> {
  if (!overGatewayLimit || response.status !== 200 || response.body === null) return response
  const contentType = response.headers.get("content-type") ?? ""
  if (!contentType.toLowerCase().includes("text/event-stream")) return response

  const reader = response.body.getReader()
  let head: Uint8Array<ArrayBuffer> = new Uint8Array(0)
  let finished = false
  while (head.byteLength < MAX_HEAD_BYTES) {
    const chunk = await reader.read()
    if (chunk.done) {
      finished = true
      break
    }
    head = concat(head, chunk.value)
    if (containsGatewayOverflow(head)) {
      await reader.cancel().catch(() => undefined)
      return new Response(
        JSON.stringify({
          error: { code: "context_length_exceeded", message: "请求超出网关大小限制，正在尝试压缩上下文，请稍后…" },
        }),
        { status: 413, headers: { "content-type": "application/json" } },
      )
    }
  }

  const body = finished ? head : rebuild(head, reader)
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

/**
 * 只接受 JSON `error_code` 字段的精确值；模型正文里出现同名字符串不能触发改写。
 * 逐行扫描兼容 CodeArts 的 `data:` 事件，也兼容 `\r\n` 与事件跨 chunk。
 */
function containsGatewayOverflow(bytes: Uint8Array): boolean {
  const text = new TextDecoder().decode(bytes)
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue
    const data = line.slice(5).trim()
    if (data === "" || data === "[DONE]") continue
    try {
      const payload: unknown = JSON.parse(data)
      if (isRecord(payload) && payload.error_code === GATEWAY_OVERFLOW_CODE) return true
    } catch {
      // 事件跨 chunk 时 JSON 可能还不完整，下一轮拼接后会再次解析。
    }
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function rebuild(head: Uint8Array, reader: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(head)
      void (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) {
              controller.close()
              return
            }
            controller.enqueue(value)
          }
        } catch (error) {
          controller.error(error)
        }
      })()
    },
    cancel(reason) {
      void reader.cancel(reason)
    },
  })
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a)
  out.set(b, a.byteLength)
  return out
}
