import assert from "node:assert/strict"
import { test } from "node:test"
import { fetchCatalog, parseModels, sameCatalog, selectAgentID, type CatalogModel } from "./catalog.js"
import type { SigningCredential } from "./signer.js"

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
          model_id: "GLM-5.2",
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
    // detail 里的 supported_thinking_strengths 已不再采信（实测恒为空）。
    thinkingStrengths: [],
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

const MODEL: CatalogModel = {
  id: "glm-5.3-flash",
  wireID: "glm-5.3-flash",
  name: "GLM-5.3-Flash",
  context: 128_000,
  input: 120_000,
  output: 4_096,
  images: true,
  thinkingStrengths: ["low", "high"],
  enabled: true,
}

test("sameCatalog compares by value, not by object identity or field order", () => {
  // 快照解码与目录解析构造对象的字段顺序不同，不能靠序列化文本比较。
  const reordered = [
    {
      thinkingStrengths: ["low", "high"],
      enabled: true,
      images: true,
      output: 4_096,
      input: 120_000,
      context: 128_000,
      name: "GLM-5.3-Flash",
      wireID: "glm-5.3-flash",
      id: "glm-5.3-flash",
    },
  ]
  assert.equal(sameCatalog([MODEL], [MODEL]), true)
  assert.equal(sameCatalog([MODEL], reordered), true)
  assert.equal(sameCatalog([], []), true)
})

test("sameCatalog detects every field the model declaration depends on", () => {
  assert.equal(sameCatalog([MODEL], []), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, id: "other" }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, wireID: "other" }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, name: "Other" }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, context: 0 }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, input: 64_000 }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, input: undefined }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, output: 8_192 }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, images: false }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, enabled: false }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, thinkingStrengths: ["low"] }]), false)
  assert.equal(sameCatalog([MODEL], [{ ...MODEL, thinkingStrengths: ["high", "low"] }]), false)
})

test("sameCatalog treats a reordered catalog as changed because display order follows it", () => {
  const other = { ...MODEL, id: "glm-5.3", wireID: "glm-5.3" }
  assert.equal(sameCatalog([MODEL, other], [other, MODEL]), false)
})

const CREDENTIAL: SigningCredential = { accessKeyID: "ak", secretAccessKey: "sk", securityToken: "st" }
const USERAGENTS = {
  agents: [{ agent_id: "agent-1", agent_name: "CodeAgent", alias: { alias_zh_cn: "智能体" }, show_in_ide: true }],
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } })
}

function stubFetch(handler: (url: URL, init?: RequestInit) => Response): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(String(input)), init)) as unknown as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

test("fetchCatalog attaches thinking strengths by model_id and reports completion", async () => {
  let thinkingBody: unknown
  const restore = stubFetch((url, init) => {
    if (url.pathname.endsWith("/useragents")) return jsonResponse(USERAGENTS)
    if (url.pathname.endsWith("/detail")) return jsonResponse(DETAIL)
    if (url.pathname.endsWith("/thinking-variants")) {
      const raw = init?.body
      thinkingBody = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array))
      return jsonResponse({
        variants: {
          "glm-5.3-flash": { strengths: ["low", "high"], default_strength: "high" },
          // 响应 key 保留原始大小写，仍要映射回 detail 里的小写 model_id。
          "GLM-5.2": { strengths: ["high", "max"], default_strength: "high" },
        },
      })
    }
    throw new Error(`unexpected ${url.pathname}`)
  })
  try {
    const result = await fetchCatalog(CREDENTIAL)
    assert.equal(result.thinkingComplete, true)
    assert.deepEqual(
      result.models.map((model) => model.thinkingStrengths),
      [
        ["low", "high"],
        ["high", "max"],
      ],
    )
    assert.deepEqual(thinkingBody, { model_names: ["glm-5.3-flash", "glm-5.2"] })
  } finally {
    restore()
  }
})

test("fetchCatalog keeps the catalog when thinking variants fail", async () => {
  const restore = stubFetch((url) => {
    if (url.pathname.endsWith("/useragents")) return jsonResponse(USERAGENTS)
    if (url.pathname.endsWith("/detail")) return jsonResponse(DETAIL)
    if (url.pathname.endsWith("/thinking-variants")) return new Response("boom", { status: 500 })
    throw new Error(`unexpected ${url.pathname}`)
  })
  try {
    const result = await fetchCatalog(CREDENTIAL)
    assert.equal(result.thinkingComplete, false)
    assert.equal(result.models.length, 2)
    assert.deepEqual(
      result.models.map((model) => model.thinkingStrengths),
      [[], []],
    )
  } finally {
    restore()
  }
})

test("a partial thinking response is incomplete so omitted models can fall back to the snapshot", async () => {
  const restore = stubFetch((url) => {
    if (url.pathname.endsWith("/useragents")) return jsonResponse(USERAGENTS)
    if (url.pathname.endsWith("/detail")) return jsonResponse(DETAIL)
    if (url.pathname.endsWith("/thinking-variants")) {
      // 只返回其中一个模型，模拟服务端部分下发/抖动。
      return jsonResponse({ variants: { "glm-5.3-flash": { strengths: ["low", "high"] } } })
    }
    throw new Error(`unexpected ${url.pathname}`)
  })
  try {
    const result = await fetchCatalog(CREDENTIAL)
    assert.equal(result.thinkingComplete, false)
    assert.deepEqual(
      result.models.map((model) => model.thinkingStrengths),
      [["low", "high"], []],
    )
  } finally {
    restore()
  }
})