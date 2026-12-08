import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import type { Context } from "@opencode/plugin/promise/plugin"
import { boundChatBody, wasOverGatewayLimit } from "../codearts/body.js"
import { sendChatSessionHeartbeat } from "../codearts/chat-session.js"
import { rewriteGatewayOverflow } from "../codearts/gateway-guard.js"
import { applyInferhubContext } from "../codearts/inferhub.js"
import type { SigningCredential } from "../codearts/signer.js"
import { INTEGRATION_ID, PROVIDER_ID } from "../constants.js"
import { decodeAccess } from "../credentials.js"
import { createLeaseManager, parsePersistedLeases, toPersistedLeases, type PersistedLease } from "../session/lease.js"
import { createPromptContexts, promptLabel, requestLabel, type PromptContext } from "../session/prompt.js"
import { createRootResolver } from "../session/root.js"
import { credentialFromRequest, signRequest } from "./chat.js"

const STORAGE_PREFIX = "codearts/heartbeat/"
const HEARTBEAT_TIMEOUT_MS = 5_000
const FIRST_BUSY_TIMEOUT_MS = 2_000
const RECONNECT_DELAY_MS = 1_000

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
  readonly agent?: string
  readonly model?: { readonly id: string }
  request: Request
}

export type ChatRequestHookOptions<ID extends string> = {
  readonly resolveRoot: (sessionID: ID) => Promise<ID>
  readonly resolveSession?: (sessionID: ID) => Promise<{ readonly parentID: string; readonly title?: string }>
  readonly promptContext?: (sessionID: ID, root: ID) => PromptContext | undefined
  readonly resolveAgent?: (
    agentID: string,
  ) => Promise<{ readonly mode: "primary" | "subagent" | "all"; readonly hidden: boolean } | undefined>
  readonly ensureLease: (root: ID, credential: SigningCredential) => Promise<void>
  readonly sign: (request: Request) => Promise<void>
  readonly firstBusyTimeoutMs?: number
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

    const agentLoop = event.kind === "primary"
    const selectedAgent =
      agentLoop && options.resolveAgent
        ? await options.resolveAgent(event.agent ?? "").catch(() => undefined)
        : undefined
    // primary 不允许作为子代理；all 还必须用 parentID 排除子会话，避免双向误分类。
    const userMessage =
      agentLoop &&
      (!options.resolveAgent ||
        (selectedAgent?.hidden === false &&
          (selectedAgent.mode === "primary" || (selectedAgent.mode === "all" && parent === ""))))

    if (agentLoop) {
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
      // 子代理不算用户消息：不带请求标签，后台保持“后台任务”。
      promptLabel: userMessage ? requestLabel(sessionInfo?.title, prompt?.label ?? "") : "",
      modelID: event.model?.id ?? "",
      primary: agentLoop,
      userMessage,
      kind: event.kind,
    })

    // 网关在请求体达到 10 MiB 时返回一条被 opencode 忽略的 SSE 错误事件，表现为 finish_reason
    // 缺失；必须在签名前收缩，签名要覆盖最终字节。
    event.request = await boundChatBody(event.request)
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
    // 缓存 messageID 与本次输入；标题不可用时才用输入文本兜底，且只用于主代理用户消息。
    const connection = await ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined)
    if (!connection) return
    const root = await roots.resolve(event.sessionID)
    prompts.remember(event.sessionID, root, event.messageID, promptLabel(event.prompt))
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
      resolveAgent: async (agentID) => (await ctx.agent.get({ agentID })).data,
      ensureLease: (root, credential) => leases.ensure(root, credential),
      sign: signRequest,
    }),
    { providerID: PROVIDER_ID },
  )
  // 只有裁剪后仍超过网关上限的请求才可能遇到伪装成 200 + SSE 的体量错误；普通请求直接透传，
  // 避免解析每个流式响应，也避免把参数错误误判为上下文超限。
  const responseHook = await ctx.session.hook(
    "http.response",
    async (event) => {
      event.response = await rewriteGatewayOverflow(event.response, wasOverGatewayLimit(event.request))
    },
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
      await responseHook.dispose()
      await promptHook.dispose()
      controller.abort()
      await leases.releaseAll()
    },
  }
}