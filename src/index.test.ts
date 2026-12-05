import assert from "node:assert/strict"
import { test } from "node:test"
import type { CatalogFetch, CatalogModel } from "./codearts/catalog.js"
import { createCatalogSync, loadCatalog } from "./index.js"

const SNAPSHOT: readonly CatalogModel[] = [
  {
    id: "glm-5.3-flash",
    wireID: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    context: 128_000,
    output: 4_096,
    images: false,
    thinkingStrengths: [],
    enabled: true,
  },
]

test("falls back to the snapshot when the credential cannot be resolved", async () => {
  const load = await loadCatalog({
    snapshot: SNAPSHOT,
    resolveAccess: async () => {
      throw new Error("STS refresh failed")
    },
    fetch: async () => {
      throw new Error("must not fetch without a credential")
    },
    save: async () => {
      throw new Error("must not save without a fetched catalog")
    },
  })
  assert.equal(load.models, SNAPSHOT)
  assert.equal(load.fetched, false)
})

test("keeps the snapshot when the catalog request fails", async () => {
  const load = await loadCatalog({
    snapshot: SNAPSHOT,
    resolveAccess: async () => "access",
    fetch: async () => {
      throw new Error("network down")
    },
    save: async () => undefined,
  })
  assert.equal(load.models, SNAPSHOT)
  assert.equal(load.fetched, false)
})

test("treats an empty catalog as a failure and keeps the snapshot", async () => {
  // 空列表不能记成「已拉到」，否则下一个事件不会再重试，目录就停在旧快照上。
  let saved = false
  const load = await loadCatalog({
    snapshot: SNAPSHOT,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: [], thinkingComplete: true }),
    save: async () => {
      saved = true
    },
  })
  assert.equal(load.models, SNAPSHOT)
  assert.equal(load.fetched, false)
  assert.equal(saved, false)
})

test("replaces the snapshot once a non-empty catalog is fetched", async () => {
  const fetched: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, id: "glm-5.3", wireID: "glm-5.3" }]
  let saved: readonly CatalogModel[] | undefined
  const load = await loadCatalog({
    snapshot: SNAPSHOT,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: true }),
    save: async (value) => {
      saved = value
    },
  })
  assert.equal(load.models, fetched)
  assert.equal(load.fetched, true)
  assert.equal(saved, fetched)
})

const WITH_STRENGTHS: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, thinkingStrengths: ["low", "high"] }]

test("keeps cached strengths when thinking variants are incomplete", async () => {
  const fetched: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, thinkingStrengths: [] }]
  let saved: readonly CatalogModel[] | undefined
  const load = await loadCatalog({
    snapshot: WITH_STRENGTHS,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: false }),
    save: async (value) => {
      saved = value
    },
  })
  assert.deepEqual(load.models[0]?.thinkingStrengths, ["low", "high"])
  assert.equal(load.fetched, true)
  assert.equal(saved, load.models)
})

test("replaces cached strengths when thinking variants complete", async () => {
  const fetched: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, thinkingStrengths: ["max"] }]
  const load = await loadCatalog({
    snapshot: WITH_STRENGTHS,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: true }),
    save: async () => undefined,
  })
  assert.deepEqual(load.models[0]?.thinkingStrengths, ["max"])
})

test("fills cached strengths for models a partial response omitted", async () => {
  const snapshot: readonly CatalogModel[] = [
    { ...SNAPSHOT[0]!, id: "a", wireID: "a", thinkingStrengths: ["low", "high"] },
    { ...SNAPSHOT[0]!, id: "b", wireID: "b", thinkingStrengths: ["max"] },
  ]
  const fetched: readonly CatalogModel[] = [
    { ...SNAPSHOT[0]!, id: "a", wireID: "a", thinkingStrengths: ["high"] },
    { ...SNAPSHOT[0]!, id: "b", wireID: "b", thinkingStrengths: [] },
  ]
  const load = await loadCatalog({
    snapshot,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: false }),
    save: async () => undefined,
  })
  assert.deepEqual(
    load.models.map((model) => model.thinkingStrengths),
    [["high"], ["max"]],
  )
})

type Account = { readonly type: "credential"; readonly id: string; readonly label: string }
const ACCOUNT_A: Account = { type: "credential", id: "cred_a", label: "A" }
const ACCOUNT_B: Account = { type: "credential", id: "cred_b", label: "B" }
const REMOTE: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, id: "glm-5.3", wireID: "glm-5.3" }]
const fromServer = async (): Promise<CatalogFetch> => ({ models: REMOTE, thinkingComplete: true })

/** 模拟宿主：可切换当前连接、统计目录请求次数，并能挂起请求以复现「加载中途来了事件」。 */
function createHost(snapshot: readonly CatalogModel[] = []) {
  let connection: Account | undefined = ACCOUNT_A
  let requests = 0
  let respond: () => Promise<CatalogFetch> = fromServer
  let pending: Promise<void> | undefined
  const catalog = createCatalogSync<Account>({
    active: async () => connection,
    readSnapshot: async (current) => (current?.id === ACCOUNT_A.id ? snapshot : []),
    resolveAccess: async () => "access",
    fetch: async () => {
      requests++
      await pending
      return respond()
    },
    save: async () => undefined,
  })
  return {
    catalog,
    requests: () => requests,
    switchTo: (next: Account | undefined) => {
      connection = next
    },
    respondWith: (next: () => Promise<CatalogFetch>) => {
      respond = next
    },
    hold: (gate: Promise<void>) => {
      pending = gate
    },
  }
}

/** 造一个可以手动放行的闸门，用来把一次目录请求挂起。 */
function createGate() {
  let release!: () => void
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  return { opened, release: () => release() }
}

test("bootstrap registers the snapshot without touching the network", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()

  assert.deepEqual(host.catalog.state(), { models: SNAPSHOT, connection: ACCOUNT_A })
  assert.equal(host.requests(), 0)
})

test("an event arriving during the startup load does not trigger a second request", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  // 位置启动时宿主发布的 integration.updated 会在目录请求返回前到达，被合并进进行中的这一轮。
  const gate = createGate()
  host.hold(gate.opened)

  const startup = host.catalog.refresh()
  const echoed = await host.catalog.refresh()
  gate.release()

  assert.equal(echoed, false)
  assert.equal(await startup, true)
  assert.equal(host.requests(), 1)
  assert.deepEqual(host.catalog.state().models, REMOTE)
})

test("events that leave the connection unchanged do not request the catalog again", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  assert.equal(await host.catalog.refresh(), true)

  // 其它位置启动发的 integration.updated、同一账号的凭据改标签：连接身份都没变。
  assert.equal(await host.catalog.refresh(), false)
  host.switchTo({ ...ACCOUNT_A, label: "renamed" })
  assert.equal(await host.catalog.refresh(), false)

  assert.equal(host.requests(), 1)
})

test("switching accounts requests the catalog again even if it is identical", async () => {
  const host = createHost(REMOTE)
  await host.catalog.bootstrap()
  await host.catalog.refresh()

  host.switchTo(ACCOUNT_B)

  assert.equal(await host.catalog.refresh(), true)
  assert.equal(host.requests(), 2)
  assert.equal(host.catalog.state().connection, ACCOUNT_B)
})

test("an account switch during a load is picked up by the queued rerun", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  const gate = createGate()
  host.hold(gate.opened)

  const startup = host.catalog.refresh()
  host.switchTo(ACCOUNT_B)
  const queued = await host.catalog.refresh()
  gate.release()

  assert.equal(queued, false)
  assert.equal(await startup, true)
  assert.equal(host.requests(), 2)
  assert.equal(host.catalog.state().connection, ACCOUNT_B)
})

test("signing out clears the catalog without a request", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  await host.catalog.refresh()

  host.switchTo(undefined)

  assert.equal(await host.catalog.refresh(), true)
  assert.equal(host.requests(), 1)
  assert.deepEqual(host.catalog.state(), { models: [], connection: undefined })
})

test("a failed request keeps the snapshot and the next event retries", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  host.respondWith(async () => {
    throw new Error("network down")
  })
  assert.equal(await host.catalog.refresh(), false)
  assert.deepEqual(host.catalog.state().models, SNAPSHOT)

  host.respondWith(fromServer)

  assert.equal(await host.catalog.refresh(), true)
  assert.equal(host.requests(), 2)
  assert.deepEqual(host.catalog.state().models, REMOTE)
})

test("the event queued behind a failed startup load retries at once", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  let attempts = 0
  host.respondWith(async () => {
    attempts++
    if (attempts === 1) throw new Error("network down")
    return fromServer()
  })
  const gate = createGate()
  host.hold(gate.opened)

  const startup = host.catalog.refresh()
  const echoed = await host.catalog.refresh()
  gate.release()

  assert.equal(echoed, false)
  assert.equal(await startup, true)
  assert.equal(host.requests(), 2)
  assert.deepEqual(host.catalog.state().models, REMOTE)
})

test("an empty catalog response is retried on the next event", async () => {
  const host = createHost(SNAPSHOT)
  await host.catalog.bootstrap()
  host.respondWith(async () => ({ models: [], thinkingComplete: true }))
  assert.equal(await host.catalog.refresh(), false)
  assert.deepEqual(host.catalog.state().models, SNAPSHOT)

  host.respondWith(fromServer)

  assert.equal(await host.catalog.refresh(), true)
  assert.equal(host.requests(), 2)
})
