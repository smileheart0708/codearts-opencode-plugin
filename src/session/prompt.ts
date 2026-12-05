const DEFAULT_TTL_MS = 30 * 60 * 1_000
const DEFAULT_MAX_ENTRIES = 256
const MAX_LABEL_LENGTH = 100

export type PromptContext = {
  readonly messageID: string
  readonly label: string
}

type PromptEntry = PromptContext & { readonly expires: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 从 opencode PromptInput 提取本次用户输入，作为标题不可用时的兜底标签。 */
export function promptLabel(prompt: unknown): string {
  const raw = typeof prompt === "string" ? prompt : isRecord(prompt) && typeof prompt.text === "string" ? prompt.text : ""
  return raw.replace(/\s+/g, " ").trim()
}

/**
 * 标题优先；标题为空才回退到本次用户输入。
 *
 * 不要再识别 `New session - <timestamp>` / `Child session - <timestamp>` 占位标题：
 * 那是 TUI/ACP 展示层用 SessionTitleFallback 生成的，而插件读的是 session.get().title 原始字段。
 * 首轮原始 title 是 undefined，占位标题不会出现在这条链路上；额外过滤只会制造误判。
 */
export function requestLabel(title: string | undefined, fallback: string): string {
  const source = (title ?? "").trim() || fallback
  // 按码点截断，避免把 emoji 的代理对切成两半后写请求头抛错。
  return Array.from(source.trim()).slice(0, MAX_LABEL_LENGTH).join("")
}

/**
 * 保存最近一次用户输入的 messageID 与标签。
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
