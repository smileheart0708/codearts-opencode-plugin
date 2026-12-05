import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import {
  API_BASE_URL,
  IDE_NAME,
  IDE_VERSION,
  LANGUAGE,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  SUPPORTED_CLIENT,
} from "../constants.js"
import { requestJSON } from "./http.js"
import type { SigningCredential } from "./signer.js"
import { fetchThinkingStrengths, type ThinkingStrength } from "./thinking.js"

/** 插件的领域模型：只保留映射到 opencode 需要的字段，不泄漏服务端字段名。 */
export type CatalogModel = {
  readonly id: string
  /** 实际发给上游的 model 字段；当前服务端与 id 相同。 */
  readonly wireID: string
  readonly name: string
  readonly context: number
  readonly input?: number
  readonly output: number
  readonly images: boolean
  readonly thinkingStrengths: readonly ThinkingStrength[]
  readonly enabled: boolean
}

export type CatalogFetch = {
  readonly models: readonly CatalogModel[]
  /** 是否覆盖了所有请求模型；只有完整覆盖才能据响应清空档位，否则由编排层用旧快照回填。 */
  readonly thinkingComplete: boolean
}

/**
 * 两次签名 GET（useragents 选 agent、detail 取模型），再补一次 thinking-variants POST。
 * 模型目录失败一律抛错；思考档位是增强，请求失败或未覆盖全部模型只置 thinkingComplete=false，不影响目录。
 */
export async function fetchCatalog(credential: SigningCredential): Promise<CatalogFetch> {
  const listURL = new URL(`${API_BASE_URL}/v1/agent-center/agents/useragents`)
  listURL.searchParams.set("offset", "0")
  listURL.searchParams.set("limit", "100")
  listURL.searchParams.set("is_primary_agent", "true")
  listURL.searchParams.set("supported_client", SUPPORTED_CLIENT)
  listURL.searchParams.set("min_compatible_plugin_version", PLUGIN_VERSION)

  const agentID = selectAgentID(
    await requestJSON({ method: "GET", url: listURL, headers: baseHeaders(), credential }),
  )
  const detailURL = new URL(`${API_BASE_URL}/v1/agent-center/agents/detail`)
  detailURL.searchParams.set("agent_id", agentID)

  const detail = await requestJSON({
    method: "GET",
    url: detailURL,
    headers: { ...baseHeaders(), "Content-Type": "application/json", area: "green" },
    credential,
  })
  const models = parseModels(detail)

  let strengthsByID: ReadonlyMap<string, readonly ThinkingStrength[]> = new Map()
  let thinkingComplete = false
  try {
    strengthsByID = await fetchThinkingStrengths(
      credential,
      models.map((model) => model.wireID),
    )
    // 只有响应覆盖每个模型才可采信为完整，可据此清空服务端明确无档位的模型。
    // 部分/空响应视为不完整，交给编排层用旧快照回填，避免一次抖动把已声明档位刷空。
    // （第三方模型官方按 service_name/third_party_model 请求，此处未处理：目录实测仅含 admin 模型。）
    thinkingComplete = models.length > 0 && models.every((model) => strengthsByID.has(model.wireID.toLowerCase()))
  } catch {
    // 思考档位获取失败不应连累模型列表；由编排层用旧快照回填。
  }

  return {
    models: models.map((model) => ({
      ...model,
      thinkingStrengths: strengthsByID.get(model.wireID.toLowerCase()) ?? [],
    })),
    thinkingComplete,
  }
}

function baseHeaders(): Record<string, string> {
  return {
    "Agent-Type": "AgentCenter",
    "X-Language": LANGUAGE,
    "ide-name": IDE_NAME,
    "ide-version": IDE_VERSION,
    "plugin-name": PLUGIN_NAME,
    "plugin-version": PLUGIN_VERSION,
    "x-snap-traceid": randomUUID().replaceAll("-", ""),
  }
}

export function selectAgentID(payload: unknown): string {
  const agents = asArray(asRecord(payload)?.agents)
  let first = ""
  let primary = ""
  for (const item of agents) {
    const agent = asRecord(item)
    if (!agent) continue
    const id = asString(agent.agent_id)
    if (id === "") continue
    if (first === "") first = id
    if (primary === "" && agent.is_primary_agent === true) primary = id
    const alias = asRecord(agent.alias)
    if (
      asString(agent.agent_name) === "CodeAgent" &&
      asString(alias?.alias_zh_cn) === "智能体" &&
      agent.show_in_ide === true
    ) {
      return id
    }
  }
  if (primary !== "") return primary
  if (first !== "") return first
  throw new Error("CodeArts agent list contains no usable agent")
}

/** 暴露给测试；生产路径只经 fetchCatalog。 */
export function parseModels(payload: unknown): readonly CatalogModel[] {
  const gpts = asRecord(asRecord(payload)?.gpts)
  const items = asArray(gpts?.models)
  const seen = new Set<string>()
  const models: CatalogModel[] = []
  for (const item of items) {
    const model = asRecord(item)
    if (!model) continue
    // fastmode 等特殊模式没有可靠的基座模型关系，注册进主列表只会多出无法解释的条目。
    if (model.model_mode !== null && model.model_mode !== undefined) continue
    const parameters = asRecord(model.model_parameters) ?? {}
    if (parameters.display_enabled === false) continue

    const alias = asString(model.model_alias)
    const wireID = asString(parameters.model_id)
    const id = alias || wireID
    if (id === "" || seen.has(id)) continue
    seen.add(id)

    const input = asNumber(parameters.input_length)
    models.push({
      id,
      wireID: wireID || id,
      name: asString(model.model_name) || id,
      // 服务端没给的数字写 0：opencode 对 0 有自己的回退，插件不编造窗口大小。
      context: asNumber(parameters.context_window) ?? input ?? 0,
      ...(input === undefined ? {} : { input }),
      output: asNumber(parameters.max_tokens) ?? 0,
      images: parameters.supports_images === true,
      // 思考档位不在 detail 里（实测恒为空），由 fetchThinkingStrengths 另行补全。
      thinkingStrengths: [],
      enabled: parameters.available !== false && model.available !== false,
    })
  }
  return models
}

/**
 * 目录是否实质未变：按值比较，对象身份与键序无关，数组顺序参与比较（它决定展示顺序）。
 * 用 isDeepStrictEqual 而不是 JSON.stringify：快照解码与目录解析构造对象的字段顺序不同，文本比较会把同一份目录误判为变化。
 * 逐字段手写比较省略了它：新增 CatalogModel 字段时漏加一行会静默变成「目录变了却不 reload」，按值比较没有这个漂移点。
 * 它比较键集，所以两侧生产者必须一致地「缺省即不写该键」（parseModels、fromSnapshot 都如此）；万一键集不一致只会多一次 reload，不会丢模型。
 */
export function sameCatalog(a: readonly CatalogModel[], b: readonly CatalogModel[]): boolean {
  return isDeepStrictEqual(a, b)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}