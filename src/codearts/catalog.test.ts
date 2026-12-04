import assert from "node:assert/strict"
import { test } from "node:test"
import { parseModels, selectAgentID } from "./catalog.js"

const DETAIL = {
  sub_agents: [],
  gpts: {
    models: [
      {
        model_alias: "glm-5.3-flash",
        model_name: "GLM-5.3-Flash",
        model_mode: null,
        model_parameters: {
          model_id: "glm-5.3-flash",
          context_window: 1_048_576,
          input_length: 1_044_480,
          max_tokens: 65_536,
          supports_images: true,
          display_enabled: true,
          supported_thinking_strengths: ["high", "max"],
        },
      },
      {
        model_alias: "GLM-5.2",
        model_name: "GLM-5.2",
        model_mode: null,
        model_parameters: {
          model_id: "glm-5.2",
          context_window: 202_752,
          input_length: 196_608,
          max_tokens: 65_536,
          supports_images: false,
        },
      },
      { model_alias: "speed", model_name: "智速模式", model_mode: "fastmode" },
      {
        model_alias: "hidden",
        model_name: "Hidden",
        model_mode: null,
        model_parameters: { model_id: "hidden", display_enabled: false },
      },
      {
        model_alias: "GLM-5.2",
        model_name: "duplicate",
        model_mode: null,
        model_parameters: { model_id: "glm-5.2" },
      },
    ],
  },
}

test("selects CodeAgent regardless of agent order", () => {
  const payload = {
    agents: [
      { agent_id: "other", agent_name: "Other", is_primary_agent: true, show_in_ide: true },
      { agent_id: "code", agent_name: "CodeAgent", alias: { alias_zh_cn: "智能体" }, show_in_ide: true },
    ],
  }
  assert.equal(selectAgentID(payload), "code")
})

test("falls back to the primary then the first agent", () => {
  assert.equal(selectAgentID({ agents: [{ agent_id: "first" }, { agent_id: "primary", is_primary_agent: true }] }), "primary")
  assert.equal(selectAgentID({ agents: [{ agent_id: "first" }, { agent_id: "second" }] }), "first")
  assert.throws(() => selectAgentID({ agents: [] }), /no usable agent/)
})

test("parses the real detail shape and drops special or hidden models", () => {
  const models = parseModels(DETAIL)
  assert.deepEqual(
    models.map((model) => model.id),
    ["glm-5.3-flash", "GLM-5.2"],
  )
  assert.deepEqual(models[0], {
    id: "glm-5.3-flash",
    wireID: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    context: 1_048_576,
    input: 1_044_480,
    output: 65_536,
    images: true,
    thinkingStrengths: ["high", "max"],
    enabled: true,
  })
  assert.equal(models[1]?.images, false)
})

test("missing limits become zero instead of an invented window", () => {
  const models = parseModels({
    gpts: { models: [{ model_alias: "bare", model_name: "Bare", model_parameters: {} }] },
  })
  assert.deepEqual(models[0], {
    id: "bare",
    wireID: "bare",
    name: "Bare",
    context: 0,
    output: 0,
    images: false,
    thinkingStrengths: [],
    enabled: true,
  })
})

test("available=false and display_enabled=false control visibility differently", () => {
  const models = parseModels({
    gpts: {
      models: [
        { model_alias: "off", model_name: "Off", model_parameters: { available: false } },
        { model_alias: "hidden", model_name: "Hidden", model_parameters: { display_enabled: false } },
      ],
    },
  })
  assert.equal(models.length, 1)
  assert.equal(models[0]?.enabled, false)
})