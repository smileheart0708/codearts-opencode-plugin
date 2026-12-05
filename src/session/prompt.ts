const DEFAULT_TTL_MS = 30 * 60 * 1_000
const DEFAULT_MAX_ENTRIES = 256

export type PromptContext = {
  readonly messageID: string
}

type PromptEntry = PromptContext & { readonly expires: number }

/**
 * 只保存 messageID。
 * http.request hook 拿不到 messageID，只能从 prompt hook 捕获；按 root 再索引一次以覆盖子会话请求。
 * 请求标签不再缓存 prompt 文本，改为 http.request 时读取会话标题，避免多消息交错时取到过期文本。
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
    remember(sessionID: string, root: string, messageID: string): void {
      if (sessionID === "") return
      compact()
      const entry: PromptEntry = { messageID, expires: now() + ttlMs }
      entries.set(sessionID, entry)
      if (root !== "" && root !== sessionID) entries.set(root, entry)
    },
    get(sessionID: string, root: string): PromptContext | undefined {
      compact()
      const at = now()
      const direct = entries.get(sessionID)
      if (direct && direct.expires > at) return { messageID: direct.messageID }
      if (root === sessionID) return undefined
      const fromRoot = entries.get(root)
      return fromRoot && fromRoot.expires > at ? { messageID: fromRoot.messageID } : undefined
    },
  }
}
