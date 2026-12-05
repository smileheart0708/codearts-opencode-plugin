import { Plugin } from "@opencode/plugin"
import { fetchCatalog, sameCatalog, type CatalogFetch, type CatalogModel } from "./codearts/catalog.js"
import { createQuotaCache, fetchQuota } from "./codearts/quota.js"
import type { SigningCredential } from "./codearts/signer.js"
import type { ThinkingStrength } from "./codearts/thinking.js"
import { claimWelfare, fetchWelfare } from "./codearts/welfare.js"
import { DISPLAY_NAME, INTEGRATION_ID } from "./constants.js"
import { decodeAccess } from "./credentials.js"
import { registerChatSession } from "./hooks/chat-session.js"
import { toModelInfo } from "./models.js"
import { closeCallbackServers } from "./oauth/callback-server.js"
import { createOAuthMethod } from "./oauth/method.js"
import { providerInfo } from "./provider.js"
import { toResultError } from "./result.js"
import { Quota, Welfare, fail, ok } from "./rpc.js"
import type { QuotaResult, WelfareClaimResult, WelfareResult } from "./rpc.js"

const SNAPSHOT_PREFIX = "codearts/catalog/"
const REFRESH_EVENTS = ["integration.updated", "credential.updated", "credential.switched"] as const

export default Plugin.define({
  id: "codearts",
  setup: async (ctx) => {
    type ActiveConnection = NonNullable<Awaited<ReturnType<typeof ctx.integration.connection.active>>>

    // 快照按连接 id 而不是 userID：id 在 token 刷新后不变，且不需要先 resolve 成功就能定位。
    const snapshotKey = (connection: ActiveConnection) =>
      connection.type === "credential" ? `${SNAPSHOT_PREFIX}${connection.id}` : undefined

    const readSnapshot = async (key: string): Promise<readonly CatalogModel[]> => {
      const value = await ctx.storage.get(key).catch(() => undefined)
      return fromSnapshot(value)
    }

    const catalog = createCatalogSync<ActiveConnection>({
      active: () => ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined),
      readSnapshot: async (connection) => {
        const key = connection ? snapshotKey(connection) : undefined
        return key ? readSnapshot(key) : []
      },
      resolveAccess: async (connection) => {
        const credential = await ctx.integration.connection.resolve(connection)
        return credential?.type === "oauth" ? credential.access : undefined
      },
      fetch: async (access) => fetchCatalog(decodeAccess(access)),
      save: async (connection, models) => {
        const key = snapshotKey(connection)
        if (key) await ctx.storage.set(key, toSnapshot(models))
      },
    })

    // 先注册 integration，否则随后读快照时 active() 还看不到已保存的登录。
    const method = createOAuthMethod()
    await ctx.integration.transform((editor) => {
      editor.update(INTEGRATION_ID, (integration) => {
        integration.name = DISPLAY_NAME
      })
      editor.method.update(method)
    })

    // setup 会阻塞 core 的首次模型请求（plugins.awaitActivation），这里只用本地快照注册；
    // 目录请求交给下面的后台 refresh，避免网络慢时首次提示一直等待。
    await catalog.bootstrap()
    await ctx.provider.transform((editor) => {
      const current = catalog.state()
      editor.add({ info: providerInfo, models: toModelInfo(current.models), sourceConnection: current.connection })
    })

    const chatSession = await registerChatSession(ctx)

    // 额度是账号级数据：多个 TUI 会并发读，用 60s 缓存 + 单飞合并请求（见 createQuotaCache），
    // 并在每次真正抓到新额度时通过 RPC 事件广播，其他窗口据此即时同步。
    const loadQuota = async (): Promise<QuotaResult> => {
      try {
        const connection = await ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined)
        if (!connection) return fail("unauthenticated", "未登录 CodeArts")
        const credential = await ctx.integration.connection.resolve(connection).catch(() => undefined)
        if (credential?.type !== "oauth") return fail("unauthenticated", "CodeArts 凭证不可用")
        return ok(await fetchQuota(decodeAccess(credential.access)))
      } catch (error) {
        console.error("[codearts] quota fetch failed:", error)
        const err = toResultError(error, "查询积分失败")
        return fail(err.code, err.message)
      }
    }
    // 注册完成后才可广播；抓取成功时若已注册就推送，避开注册完成前的窗口期。
    let publishQuota: ((state: QuotaResult) => Promise<void>) | undefined
    const quotaCache = createQuotaCache({
      load: loadQuota,
      onRefreshed: async (quota) => {
        // 广播失败只记录，不能连累额度读取。
        await publishQuota?.(quota).catch((error: unknown) =>
          console.error("[codearts] quota broadcast failed:", error),
        )
      },
    })
    const quotaRegistration = await ctx.rpc.register(Quota, { get: () => quotaCache.get() })
    publishQuota = (state) => quotaRegistration.events.emit("updated", state)

    // 福利是账号级、低频的数据：官方也只在打开活动面板时拉一次，因此不做轮询与缓存，
    // 打开就拉最新，避免「昨天领过」的旧状态误导用户。
    const welfareCredential = async (): Promise<SigningCredential | undefined> => {
      const connection = await ctx.integration.connection.active(INTEGRATION_ID).catch(() => undefined)
      if (!connection) return undefined
      const credential = await ctx.integration.connection.resolve(connection).catch(() => undefined)
      if (credential?.type !== "oauth") return undefined
      return decodeAccess(credential.access)
    }
    const loadWelfare = async (): Promise<WelfareResult> => {
      try {
        const credential = await welfareCredential()
        if (!credential) return fail("unauthenticated", "未登录 CodeArts")
        return ok({ campaigns: await fetchWelfare(credential) })
      } catch (error) {
        console.error("[codearts] welfare fetch failed:", error)
        const err = toResultError(error, "查询福利失败")
        return fail(err.code, err.message)
      }
    }
    let publishWelfare: ((state: WelfareResult) => Promise<void>) | undefined
    const welfareRegistration = await ctx.rpc.register(Welfare, {
      list: loadWelfare,
      // 领取会改变账号级状态，成功后立刻拉一次最新列表并广播，其他窗口无需各自重试。
      // RPC 层已按 schema 校验入参，这里只需按契约收窄类型。
      claim: async (raw): Promise<WelfareClaimResult> => {
        const input = raw as { campaignId: number; benefitId?: string }
        try {
          const credential = await welfareCredential()
          if (!credential) return fail("unauthenticated", "未登录 CodeArts")
          const result = await claimWelfare(credential, input)
          // shortcut: confirm 失败时 claim 已生效但 success=false，这里不广播，其他窗口的可领数量
          // 会保留到下次打开面板；出现跨窗口不一致的反馈时再把 claim/confirm 状态拆开。
          if (result.success && publishWelfare) {
            const state = await loadWelfare()
            if (state.success) {
              await publishWelfare(state).catch((error: unknown) =>
                console.error("[codearts] welfare broadcast failed:", error),
              )
            }
          }
          return result
        } catch (error) {
          console.error("[codearts] welfare claim failed:", error)
          const err = toResultError(error, "领取福利失败")
          return fail(err.code, err.message)
        }
      },
    })
    publishWelfare = (state) => welfareRegistration.events.emit("updated", state)

    const controller = new AbortController()
    const refresh = async () => {
      // 目录与连接都没变时不 reload：reload 会重跑本 location 上所有 provider 的 transform，
      // 并向全部客户端推送一次模型更新；注册 transform 时核心已经应用过一遍当前目录。
      if (await catalog.refresh()) await ctx.provider.reload().catch(() => undefined)
    }
    // 启动时先用快照注册，再后台补齐目录；事件到达时同样走 refresh。
    // 两者都会重新读取连接与快照：setup 执行期间登录状态可能已经变化。
    void refresh()
    void (async () => {
      for await (const event of ctx.event.subscribe({ types: REFRESH_EVENTS, signal: controller.signal })) {
        // 凭据事件是进程全局的，其它 integration 登录/登出也会发；本插件只响应自己的。
        if (event.type !== "integration.updated" && event.data.integrationID !== INTEGRATION_ID) continue
        // 换号后旧账号的额度不能留在缓存里。主动刷新一次，成功即广播，侧栏不必等下一个轮询点。
        if (event.type === "credential.switched") {
          quotaCache.invalidate()
          void quotaCache.refresh().catch(() => undefined)
        }
        await refresh()
      }
    })().catch(() => undefined)

    return async () => {
      controller.abort()
      await welfareRegistration.dispose()
      await quotaRegistration.dispose()
      await chatSession.dispose()
      await closeCallbackServers()
    }
  },
})

type CatalogLoader = {
  readonly snapshot: readonly CatalogModel[]
  readonly resolveAccess: () => Promise<string | undefined>
  readonly fetch: (access: string) => Promise<CatalogFetch>
  readonly save: (models: readonly CatalogModel[]) => Promise<void>
}

export type CatalogLoad = {
  readonly models: readonly CatalogModel[]
  /** 是否真的从服务端拿到了目录；false 表示本次退回了快照（拿不到凭据、请求失败或返回空列表）。 */
  readonly fetched: boolean
}

/**
 * 连接的身份字段：凭据看 id，环境变量看 name；label、status 变化不影响目录属于谁，
 * 核心判定「模型是否仍属于当前账号」时同样只看身份。
 *
 * 本插件只注册 OAuth method，active() 现实里只会返回 credential 连接；保留 name 判定是为了
 * 以后接 env method 时，切换环境变量不会因为两边都没有 id 而被当成同一个连接、漏掉 reload。
 */
type ConnectionIdentity = { readonly type: string; readonly id?: string; readonly name?: string }

function sameConnection<Connection extends ConnectionIdentity>(
  a: Connection | undefined,
  b: Connection | undefined,
): boolean {
  return a?.type === b?.type && a?.id === b?.id && a?.name === b?.name
}

/**
 * 目录与它所属的来源连接；两者必须作为整体切换。
 *
 * transform 回调会在任意一次 provider.reload 时整体读取这两个字段，若先换连接、后换目录，
 * 换号窗口内就会把旧账号的目录挂到新账号的连接上。
 */
export type CatalogState<Connection> = {
  readonly models: readonly CatalogModel[]
  readonly connection: Connection | undefined
}

/**
 * 快照必须先于 resolve 读出：connection.resolve 在 token 临近过期时会触发刷新，刷新失败会抛错。
 * 若改成先 resolve 再读快照，刷新失败就会退回空列表，已有模型会从界面上消失。
 * fetch/save 失败同样退回快照，一次目录请求不应让已登录用户失去可用模型。
 */
export async function loadCatalog(input: CatalogLoader): Promise<CatalogLoad> {
  const access = await input.resolveAccess().catch(() => undefined)
  if (access === undefined) return { models: input.snapshot, fetched: false }
  try {
    const fetched = await input.fetch(access)
    // 空列表按失败处理：不让服务端异常返回的空目录覆盖已有模型，也不把它记成「已拉到」。
    if (fetched.models.length === 0) return { models: input.snapshot, fetched: false }
    const models = fetched.thinkingComplete
      ? fetched.models
      : mergeThinkingStrengths(fetched.models, input.snapshot)
    await input.save(models).catch(() => undefined)
    return { models, fetched: true }
  } catch {
    return { models: input.snapshot, fetched: false }
  }
}

export type CatalogSyncOptions<Connection extends ConnectionIdentity> = {
  /** 当前生效的来源连接；未登录或查询失败时为 undefined。 */
  readonly active: () => Promise<Connection | undefined>
  /** 读取某个连接上一次保存的快照；该连接没有快照（或未登录）时返回空数组。 */
  readonly readSnapshot: (connection: Connection | undefined) => Promise<readonly CatalogModel[]>
  readonly resolveAccess: (connection: Connection) => Promise<string | undefined>
  readonly fetch: (access: string) => Promise<CatalogFetch>
  readonly save: (connection: Connection, models: readonly CatalogModel[]) => Promise<void>
}

/**
 * 目录与来源连接的同步器：setup 先用快照注册，之后每次 refresh 重新读取连接并按需拉取目录。
 *
 * 目录只取决于来源连接，用同一个连接成功拉过之后，再来的事件只核对连接、不重复请求。
 * 这类重复通知很多：integration.updated 每个位置启动都会发一次，负载为空、分不清来源，
 * 进程里每个已启动位置的本插件实例都会收到；登录时连发的 updated + switched、改标签也都是同一连接。
 * 不核对的话，进程里每多一个已启动的位置，一次启动就多拉一轮目录。
 * 退回快照（请求失败、拿不到凭据、空列表）时不记录，下一个事件会重试，网络抖动不会让目录停在旧快照上。
 * 代价是同一进程内不再主动刷新目录：服务端新增模型要等换号、新位置启动或进程重启才可见。
 */
export function createCatalogSync<Connection extends ConnectionIdentity>(options: CatalogSyncOptions<Connection>) {
  let state: CatalogState<Connection> = { models: [], connection: undefined }
  /** 上一次真正从服务端拉到目录所用的连接；退回快照时清空，让下一个事件重试。 */
  let loaded: Connection | undefined
  let running = false
  let queued = false

  const load = async (): Promise<boolean> => {
    const connection = await options.active()
    if (loaded && sameConnection(connection, loaded)) return false
    const next = await loadCatalog({
      // 快照先于 resolve 读出，原因见 loadCatalog。
      snapshot: await options.readSnapshot(connection),
      resolveAccess: () => (connection ? options.resolveAccess(connection) : Promise.resolve(undefined)),
      fetch: options.fetch,
      save: (models) => (connection ? options.save(connection, models) : Promise.resolve()),
    })
    // 目录与连接一起换：分两步写会留下「新连接 + 旧目录」的中间态，reload 读到就会错配。
    const changed = !sameCatalog(state.models, next.models) || !sameConnection(state.connection, connection)
    state = { models: next.models, connection }
    loaded = next.fetched ? connection : undefined
    return changed
  }

  return {
    /** 只用本地快照初始化状态，不发网络请求；setup 期间调用。 */
    bootstrap: async (): Promise<void> => {
      const connection = await options.active()
      state = { models: await options.readSnapshot(connection), connection }
    },
    state: (): CatalogState<Connection> => state,
    /**
     * 重新读取连接并按需拉取目录，返回这一轮里目录或来源连接是否变过。
     * 进行中再被调用时合并为一次排队重跑并立即返回 false：事件只说明「可能变了」，
     * 要等当前这次读完才能判断，是否 reload 由这一轮的调用方负责。
     */
    refresh: async (): Promise<boolean> => {
      if (running) {
        queued = true
        return false
      }
      running = true
      let changed = false
      do {
        queued = false
        changed = (await load().catch(() => false)) || changed
      } while (queued)
      running = false
      return changed
    },
  }
}

/**
 * thinking-variants 失败或未完整覆盖时，用上一份快照同 wireID 的档位回填空档位，
 * 避免一次接口抖动把已声明的档位刷空；模型其余字段仍以本次目录为准。
 */
export function mergeThinkingStrengths(
  models: readonly CatalogModel[],
  previous: readonly CatalogModel[],
): readonly CatalogModel[] {
  const fallback = new Map<string, readonly ThinkingStrength[]>()
  for (const model of previous) {
    if (model.thinkingStrengths.length > 0) fallback.set(model.wireID.toLowerCase(), model.thinkingStrengths)
  }
  if (fallback.size === 0) return models
  return models.map((model) => {
    if (model.thinkingStrengths.length > 0) return model
    const strengths = fallback.get(model.wireID.toLowerCase())
    return strengths ? { ...model, thinkingStrengths: strengths } : model
  })
}

type SnapshotModel = {
  readonly id: string
  readonly wireID: string
  readonly name: string
  readonly context: number
  readonly input: number | null
  readonly output: number
  readonly images: boolean
  readonly strengths: readonly ThinkingStrength[]
  readonly enabled: boolean
}

function toSnapshot(models: readonly CatalogModel[]): readonly SnapshotModel[] {
  return models.map((model) => ({
    id: model.id,
    wireID: model.wireID,
    name: model.name,
    context: model.context,
    input: model.input ?? null,
    output: model.output,
    images: model.images,
    strengths: model.thinkingStrengths,
    enabled: model.enabled,
  }))
}

// 快照来自本地存储，仍按外部输入收窄，避免旧版本写入的形状污染模型声明。
function fromSnapshot(value: unknown): readonly CatalogModel[] {
  if (!Array.isArray(value)) return []
  const models: CatalogModel[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const record = item
    const id = stringValue(record.id)
    const wireID = stringValue(record.wireID)
    const name = stringValue(record.name)
    const context = numberValue(record.context)
    const output = numberValue(record.output)
    if (id === "" || wireID === "" || name === "" || context === undefined || output === undefined) continue
    const input = numberValue(record.input)
    models.push({
      id,
      wireID,
      name,
      context,
      ...(input === undefined ? {} : { input }),
      output,
      images: record.images === true,
      thinkingStrengths: Array.isArray(record.strengths)
        ? record.strengths.filter((item): item is ThinkingStrength => typeof item === "string" && item.trim() !== "")
        : [],
      enabled: record.enabled !== false,
    })
  }
  return models
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}