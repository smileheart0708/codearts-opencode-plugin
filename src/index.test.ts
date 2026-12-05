import assert from "node:assert/strict"
import { test } from "node:test"
import type { CatalogModel } from "./codearts/catalog.js"
import { commitCatalog, loadCatalog, type CatalogState } from "./index.js"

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
  const models = await loadCatalog({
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
  assert.equal(models, SNAPSHOT)
})

test("keeps the snapshot when the catalog request fails", async () => {
  const models = await loadCatalog({
    snapshot: SNAPSHOT,
    resolveAccess: async () => "access",
    fetch: async () => {
      throw new Error("network down")
    },
    save: async () => undefined,
  })
  assert.equal(models, SNAPSHOT)
})

test("replaces the snapshot once a non-empty catalog is fetched", async () => {
  const fetched: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, id: "glm-5.3", wireID: "glm-5.3" }]
  let saved: readonly CatalogModel[] | undefined
  const models = await loadCatalog({
    snapshot: SNAPSHOT,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: true }),
    save: async (value) => {
      saved = value
    },
  })
  assert.equal(models, fetched)
  assert.equal(saved, fetched)
})

const WITH_STRENGTHS: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, thinkingStrengths: ["low", "high"] }]

test("keeps cached strengths when thinking variants are incomplete", async () => {
  const fetched: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, thinkingStrengths: [] }]
  let saved: readonly CatalogModel[] | undefined
  const models = await loadCatalog({
    snapshot: WITH_STRENGTHS,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: false }),
    save: async (value) => {
      saved = value
    },
  })
  assert.deepEqual(models[0]?.thinkingStrengths, ["low", "high"])
  assert.equal(saved, models)
})

test("replaces cached strengths when thinking variants complete", async () => {
  const fetched: readonly CatalogModel[] = [{ ...SNAPSHOT[0]!, thinkingStrengths: ["max"] }]
  const models = await loadCatalog({
    snapshot: WITH_STRENGTHS,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: true }),
    save: async () => undefined,
  })
  assert.deepEqual(models[0]?.thinkingStrengths, ["max"])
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
  const models = await loadCatalog({
    snapshot,
    resolveAccess: async () => "access",
    fetch: async () => ({ models: fetched, thinkingComplete: false }),
    save: async () => undefined,
  })
  assert.deepEqual(
    models.map((model) => model.thinkingStrengths),
    [["high"], ["max"]],
  )
})

type Connection = { readonly type: "credential"; readonly id: string }
const CONNECTION_A: Connection = { type: "credential", id: "cred_a" }
const signedOut: CatalogState<Connection> = { models: [], connection: undefined }
const signedIn: CatalogState<Connection> = { models: SNAPSHOT, connection: CONNECTION_A }

test("commitCatalog switches the catalog and its connection in one step", () => {
  // 换号：即使两个账号的目录一模一样，来源连接变了也必须 reload，
  // 否则旧账号的目录仍挂在旧连接上、被核心过滤成「没有模型」。
  const next: CatalogState<Connection> = { models: SNAPSHOT, connection: { type: "credential", id: "cred_b" } }

  const committed = commitCatalog(signedIn, next)

  assert.equal(committed.state, next)
  assert.equal(committed.changed, true)
})

test("commitCatalog reports no change for an identical refresh", () => {
  // 快照回退或目录未变时拿到的是新对象，但内容一致：不值得再 reload 一次。
  const committed = commitCatalog(signedIn, { models: [{ ...SNAPSHOT[0]! }], connection: CONNECTION_A })

  assert.equal(committed.changed, false)
})

test("commitCatalog reports a change for sign-in, sign-out and catalog updates", () => {
  assert.equal(commitCatalog(signedOut, signedIn).changed, true)
  assert.equal(commitCatalog(signedIn, signedOut).changed, true)
  assert.equal(
    commitCatalog(signedIn, {
      models: [{ ...SNAPSHOT[0]!, thinkingStrengths: ["high"] }],
      connection: CONNECTION_A,
    }).changed,
    true,
  )
})