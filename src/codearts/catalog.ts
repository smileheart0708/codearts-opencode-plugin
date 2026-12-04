import { randomUUID } from "node:crypto"
import {
  API_BASE_URL,
  IDE_NAME,
  IDE_VERSION,
  LANGUAGE,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  SUPPORTED_CLIENT,
} from "../constants.js"
import { signedHeaders, type SigningCredential } from "./signer.js"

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
  readonly thinkingStrengths: readonly string[]
  readonly enabled: boolean
}

const REQUEST_TIMEOUT_MS = 15_000
const EMPTY_BODY = new Uint8Array()

/**
 * 两次签名 GET：useragents 选 agent，detail 取该 agent 的模型。
 * 失败一律抛错，由调用方决定用快照还是空列表。
 */
export async function fetchCatalog(credential: SigningCredential): Promise<readonly CatalogModel[]> {
  const listURL = new URL(`${API_BASE_URL}/v1/agent-center/agents/useragents`)
  listURL.searchParams.set("offset", "0")
  listURL.searchParams.set("limit", "100")
  listURL.searchParams.set("is_primary_agent", "true")
  listURL.searchParams.set("supported_client", SUPPORTED_CLIENT)
  listURL.searchParams.set("min_compatible_plugin_version", PLUGIN_VERSION)

  const agentID = selectAgentID(await requestJSON(listURL, credential, baseHeaders()))
  const detailURL = new URL(`${API_BASE_URL}/v1/agent-center/agents/detail`)
  detailURL.searchParams.set("agent_id", agentID)

  const detail = await requestJSON(detailURL, credential, {
    ...baseHeaders(),
    "Content-Type": "application/json",
    area: "green",
  })
  return parseModels(detail)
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

async function requestJSON(
  url: URL,
  credential: SigningCredential,
  headers: Readonly<Record<string, string>>,
): Promise<unknown> {
  const signed = signedHeaders({ method: "GET", url, headers, body: EMPTY_BODY, credential })
  const response = await fetch(url, {
    method: "GET",
    headers: signed,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`CodeArts ${url.pathname} returned ${response.status}: ${truncate(text)}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`CodeArts ${url.pathname} returned invalid JSON`)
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
      thinkingStrengths: asStringArray(parameters.supported_thinking_strengths),
      enabled: parameters.available !== false && model.available !== false,
    })
  }
  return models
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

function asStringArray(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string" && item.trim() !== "")
}

function truncate(value: string): string {
  const trimmed = value.trim()
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed
}