import assert from "node:assert/strict"
import { test } from "node:test"
import type { CatalogModel } from "./codearts/catalog.js"
import { toModelInfo } from "./models.js"

const GLM: CatalogModel = {
  id: "GLM-5.2",
  wireID: "glm-5.2",
  name: "GLM-5.2",
  context: 202_752,
  input: 196_608,
  output: 65_536,
  images: false,
  thinkingStrengths: [],
  enabled: true,
}

const FLASH: CatalogModel = {
  id: "glm-5.3-flash",
  wireID: "glm-5.3-flash",
  name: "GLM-5.3-Flash",
  context: 0,
  output: 0,
  images: true,
  thinkingStrengths: ["high"],
  enabled: false,
}

test("maps server fields onto the opencode model declaration", () => {
  const [model] = toModelInfo([GLM])
  assert.equal(model?.id, "GLM-5.2")
  assert.equal(model?.modelID, "glm-5.2")
  assert.equal(model?.providerID, "codearts")
  assert.deepEqual(model?.limit, { context: 202_752, input: 196_608, output: 65_536 })
  assert.deepEqual(model?.capabilities.input, ["text"])
  assert.equal(model?.capabilities.tools, true)
  assert.deepEqual(model?.cost, [])
  assert.deepEqual(model?.variants, [])
  assert.equal(model?.enabled, true)
})

test("images and missing limits follow the server", () => {
  const [model] = toModelInfo([FLASH])
  assert.deepEqual(model?.capabilities.input, ["text", "image"])
  // 缺失的 limit 写 0，不编造窗口大小；input 未给就不声明。
  assert.deepEqual(model?.limit, { context: 0, output: 0 })
  assert.equal(model?.enabled, false)
})

test("thinking strengths become reasoningEffort variants", () => {
  const [model] = toModelInfo([FLASH])
  assert.equal(model?.variants.length, 1)
  assert.equal(model?.variants[0]?.id, "high")
  assert.deepEqual(model?.variants[0]?.settings, { reasoningEffort: "high" })
})