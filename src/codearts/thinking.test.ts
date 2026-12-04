import assert from "node:assert/strict"
import { test } from "node:test"
import { parseThinkingVariants } from "./thinking.js"

test("lowercases model ids, keeps unknown strengths and drops empty entries", () => {
  const variants = parseThinkingVariants({
    variants: {
      "GLM-5.2": { strengths: ["high", "max"], default_strength: "high" },
      "glm-5.3": { strengths: ["low", "", 1, "ultra"], default_strength: "high" },
      "openpangu-2.1-pro": { strengths: [], default_strength: "" },
    },
  })
  assert.deepEqual(variants.get("glm-5.2"), ["high", "max"])
  assert.deepEqual(variants.get("glm-5.3"), ["low", "ultra"])
  assert.deepEqual(variants.get("openpangu-2.1-pro"), [])
})

test("returns an empty map for malformed payloads", () => {
  assert.equal(parseThinkingVariants(null).size, 0)
  assert.equal(parseThinkingVariants({}).size, 0)
  assert.equal(parseThinkingVariants({ variants: [] }).size, 0)
})

test("skips entries that lack a strengths array instead of treating them as empty", () => {
  const variants = parseThinkingVariants({
    variants: {
      "glm-5.2": { default_strength: "high" },
      "glm-5.3": { strengths: ["low"] },
    },
  })
  assert.equal(variants.has("glm-5.2"), false)
  assert.deepEqual(variants.get("glm-5.3"), ["low"])
})