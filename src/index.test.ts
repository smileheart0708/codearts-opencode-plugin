import assert from "node:assert/strict"
import { test } from "node:test"
import type { CatalogModel } from "./codearts/catalog.js"
import { loadCatalog } from "./index.js"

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