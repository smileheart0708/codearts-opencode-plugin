const MAX_LABEL_LENGTH = 200
const DEFAULT_TTL_MS = 30 * 60 * 1_000
const DEFAULT_MAX_ENTRIES = 256

export type PromptContext = {
  readonly messageID: string
  readonly label: string
}

type PromptEntry = PromptContext & { readonly expires: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * 从 opencode PromptInput 提取用户文本，作为官方 x-user-prompt-label 的等价物。
 * 当前 schema 是 `{ text, files?, agents?, skills? }`；parts 数组仅作为旧形状兼容。
 */
export function promptLabel(prompt: unknown): string {
  let raw: string | undefined
  if (typeof prompt === "string") {
    raw = prompt
  } else if (Array.isArray(prompt)) {
    const texts: string[] = []
    for (const part of prompt) {
      if (isRecord(part) && part.type === "text" && typeof part.text === "string") texts.push(part.text)
    }
    raw = texts.join(" ")
  } else if (isRecord(prompt)) {
    if (typeof prompt.text === "string") raw = prompt.text
    else if (Array.isArray(prompt.parts)) {
      const texts: string[] = []
      for (const part of prompt.parts) {
        if (isRecord(part) && part.type === "text" && typeof part.text === "string") texts.push(part.text)
      }
      raw = texts.join(" ")
    }
  }
  const collapsed = (raw ?? "").replace(/\s+/g, " ").trim()
  // 按码点截断：按 UTF-16 码元截断会把 emoji/代理对切成孤立代理，
  // 该值写入请求头时 encodeURIComponent 会抛 URIError，导致整次模型请求失败。
  return Array.from(collapsed).slice(0, MAX_LABEL_LENGTH).join("")
}

/**
 * 保存最近一次 prompt 的 messageID 与标签。
 * http.request hook 拿不到 messageID，只能从 prompt hook 捕获；按 root 再索引一次以覆盖子会话请求。
 */
export function createPromptContexts(options?: {
  readonly now?: () => number
  readonly ttlMs?: number
  readonly maxEntries?: number
}) {
  const now = options?.now ?? Date.now
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES
  const entries = new Map<string, PromptEntry>()

  const compact = () => {
    const at = now()
    for (const [key, entry] of entries) {
      if (entry.expires <= at) entries.delete(key)
    }
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) return
      entries.delete(oldest)
    }
  }

  return {
    remember(sessionID: string, root: string, messageID: string, label: string): void {
      if (sessionID === "") return
      compact()
      const entry: PromptEntry = { messageID, label, expires: now() + ttlMs }
      entries.set(sessionID, entry)
      if (root !== "" && root !== sessionID) entries.set(root, entry)
    },
    get(sessionID: string, root: string): PromptContext | undefined {
      compact()
      const at = now()
      const direct = entries.get(sessionID)
      if (direct && direct.expires > at) return { messageID: direct.messageID, label: direct.label }
      if (root === sessionID) return undefined
      const fromRoot = entries.get(root)
      return fromRoot && fromRoot.expires > at
        ? { messageID: fromRoot.messageID, label: fromRoot.label }
        : undefined
    },
  }
}
