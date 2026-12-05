import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import type { Context } from "@opencode/plugin/promise/plugin"
import { sendChatSessionHeartbeat } from "../codearts/chat-session.js"
import { applyInferhubContext } from "../codearts/inferhub.js"
import type { SigningCredential } from "../codearts/signer.js"
import { INTEGRATION_ID, PROVIDER_ID } from "../constants.js"
import { decodeAccess } from "../credentials.js"
import { createLeaseManager, parsePersistedLeases, toPersistedLeases, type PersistedLease } from "../session/lease.js"
import { createPromptContexts, type PromptContext } from "../session/prompt.js"
import { createRootResolver } from "../session/root.js"
import { credentialFromRequest, signRequest } from "./chat.js"

const STORAGE_PREFIX = "codearts/heartbeat/"
const HEARTBEAT_TIMEOUT_MS = 5_000
const FIRST_BUSY_TIMEOUT_MS = 2_000
const RECONNECT_DELAY_MS = 1_000
const MAX_PROMPT_LABEL_LENGTH = 100

const EVENT_TYPES = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.deleted",
  "credential.updated",
  "credential.switched",
  "integration.updated",
] as const

export type ChatRequestHookEvent<ID extends string> = {
  readonly sessionID: ID
  readonly kind: string
  readonly model?: { readonly id: string }
  request: Request
}

export type ChatRequestHookOptions<ID extends string> = {
  readonly resolveRoot: (sessionID: ID) => Promise<ID>
  readonly resolveSession?: (sessionID: ID) => Promise<{ readonly parentID: string; readonly title?: string }>
  readonly promptContext?: (sessionID: ID, root: ID) => PromptContext | undefined
  readonly ensureLease: (root: ID, credential: SigningCredential) => Promise<void>
  readonly sign: (request: Request) => Promise<void>
  readonly firstBusyTimeoutMs?: number
}

/**
 * 官方客户端把 x-user-prompt-label / user_prompt 截断到 100 字符上限。
 * opencode 自动生成的标题已在 title.ts 里限制到 100（TextBoundary.head(97)+"..."），
 * 但手动重命名不经过该截断，标题仍可能超长，因此这里再兜底。
 * 按码点截断，避免按 UTF-16 码元切断代理对、令 encodeURIComponent 抛 URIError。
 */
function requestLabel(title: string | undefined): string {
  return Array.from((title ?? "").trim()).slice(0, MAX_PROMPT_LABEL_LENGTH).join("")
}

/**
 * 编排会话租约、官方 inferhub 上下文与签名。
 * 顺序固定：先写业务头/body，再签名；心跳等待有上限，不能把模型请求一起卡死。
 */
export function createChatRequestHook<ID extends string>(options: ChatRequestHookOptions<ID>) {
  return async (event: ChatRequestHookEvent<ID>): Promise<void> => {
    const credential = credentialFromRequest(event.request)
    if (!credential) return

    const root = await options.resolveRoot(event.sessionID)
    const sessionInfo = await options.resolveSession?.(event.sessionID).catch(() => undefined)
    const parent = sessionInfo?.parentID ?? ""
    event.request.headers.set("user-session-id", parent || event.sessionID)

    if (event.kind === "primary") {
      const ensure = options.ensureLease(root, credential).catch(() => undefined)
      await Promise.race([
        ensure,
        sleep(options.firstBusyTimeoutMs ?? FIRST_BUSY_TIMEOUT_MS, undefined, { ref: false }),
      ])
    }

    const prompt = options.promptContext?.(event.sessionID, root)
    // applyInferhubContext 可能替换 Request 以写入 body.user_prompt，必须把结果交回给签名步骤。
    event.request = await applyInferhubContext(event.request, {
      sessionID: event.sessionID,
      parentSessionID: parent,
      messageID: prompt?.messageID ?? "",
      promptLabel: requestLabel(sessionInfo?.title),
      modelID: event.model?.id ?? "",
      primary: event.kind === "primary",
      kind: event.kind,
    })

    await options.sign(event.request)
  }
}

export async function registerChatSession(ctx: Context) {
  type SessionID = Parameters<typeof ctx.session.get>[0]["sessionID"]

  const roots = createRootResolver<SessionID>((sessionID) => ctx.session.get({ sessionID }))
  const prompts = createPromptContexts()
  const promptHook = await ctx.session.hook("prompt", async (event) => {
    // prompt hook 无法按 provider 注册；只为 CodeArts 保存上下文，避免记录其他 provider 的提示文本。
    // 只查 active，不 resolve：resolve 可能触发 token 刷新，不能放在每次输入的路径上。
    // 这里只缓存 messageID；请求标签改用会话标题，避免多消息/子会话交错时取到过期 prompt 文本。
    const connection = await ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined)
    if (!connection) return
    const root = await roots.resolve(event.sessionID)
    prompts.remember(event.sessionID, root, event.messageID)
  })
  const locationID =
    ctx.location.workspaceID === undefined
      ? ctx.location.directory
      : `${ctx.location.directory}\0${ctx.location.workspaceID}`
  const storageKey = STORAGE_PREFIX + createHash("sha256").update(locationID).digest("hex").slice(0, 16)

  const resolveCredential = async (): Promise<SigningCredential | undefined> => {
    const connection = await ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined)
    if (!connection) return undefined
    const credential = await ctx.integration.connection.resolve(connection).catch(() => undefined)
    if (credential?.type !== "oauth") return undefined
    return decodeAccess(credential.access)
  }

  const leases = createLeaseManager({
    send: (input) =>
      sendChatSessionHeartbeat({
        rootSessionID: input.root,
        status: input.status,
        credential: input.credential,
        signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
      }),
    resolveCredential: () => resolveCredential().catch(() => undefined),
    load: async () => parsePersistedLeases(await ctx.storage.get(storageKey)),
    save: async (entries: readonly PersistedLease[]) => {
      await ctx.storage.set(storageKey, toPersistedLeases(entries))
    },
  })

  const hook = await ctx.session.hook(
    "http.request",
    createChatRequestHook({
      resolveRoot: roots.resolve,
      // 一次 session.get 同时取 parentID 与 title：前者写 user-session-id，后者作为请求标签。
      resolveSession: async (sessionID) => {
        const info = await ctx.session.get({ sessionID }).catch(() => undefined)
        return { parentID: info?.parentID ?? "", title: info?.title }
      },
      promptContext: (sessionID, root) => prompts.get(sessionID, root),
      ensureLease: (root, credential) => leases.ensure(root, credential),
      sign: signRequest,
    }),
    { providerID: PROVIDER_ID },
  )

  const controller = new AbortController()
  const inLocation = (location: { readonly directory: string } | undefined) =>
    location === undefined || location.directory === ctx.location.directory

  void (async () => {
    while (!controller.signal.aborted) {
      try {
        for await (const event of ctx.event.subscribe({ types: EVENT_TYPES, signal: controller.signal })) {
          switch (event.type) {
            case "session.execution.started": {
              if (!inLocation(event.location)) continue
              const root = await roots.resolve(event.data.sessionID)
              leases.started(root, event.data.sessionID)
              continue
            }
            case "session.execution.succeeded":
            case "session.execution.failed":
            case "session.execution.interrupted": {
              if (!inLocation(event.location)) continue
              const root = await roots.resolve(event.data.sessionID)
              leases.terminal(root, event.data.sessionID, event.created)
              continue
            }
            case "session.deleted": {
              if (!inLocation(event.location)) continue
              roots.forget(event.data.sessionID)
              continue
            }
            case "credential.updated":
            case "credential.switched":
            case "integration.updated":
              void leases.reconcile()
              continue
          }
        }
      } catch {
        // 事件流断开时内存状态不可信，但不能发 idle：断流期间执行可能仍在跑，
        // 发 idle 会释放仍在使用的云端槽位。按协议宁可暂时多占一个槽，重连后靠 30s tick 续 busy，
        // 下一次根执行终态或 24h 上限再释放；进程真正退出由 dispose / 重启 reconcile 补发 idle。
        // 残余风险：若断流期间错过某次终态且此后再无请求，槽位会一直占用到 24h 上限。
      }
      if (controller.signal.aborted) return
      await sleep(RECONNECT_DELAY_MS, undefined, { ref: false }).catch(() => undefined)
    }
  })()

  let disposed = false
  return {
    dispose: async () => {
      if (disposed) return
      disposed = true
      await hook.dispose()
      await promptHook.dispose()
      controller.abort()
      await leases.releaseAll()
    },
  }
}