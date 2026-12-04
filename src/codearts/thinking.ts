import { randomUUID } from "node:crypto"
import { API_BASE_URL, LANGUAGE } from "../constants.js"
import { requestJSON } from "./http.js"
import type { SigningCredential } from "./signer.js"

/**
 * opencode 的 ReasoningEffort 是同款开放字符串；这里只文档化已知档位，
 * 未知档位原样透传，避免服务端新增档位被客户端静默丢弃。
 */
export const THINKING_STRENGTHS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ThinkingStrength = (typeof THINKING_STRENGTHS)[number] | (string & {})

const THINKING_PATH = "/v1/model/thinking-variants"

/**
 * 服务端按 model_id 下发每个模型支持的思考档位。响应 key 保留原始大小写，
 * 统一小写归并，避免 "GLM-5.2" 这类目录 id 大小写错配。
 */
export async function fetchThinkingStrengths(
  credential: SigningCredential,
  modelIDs: readonly string[],
): Promise<ReadonlyMap<string, readonly ThinkingStrength[]>> {
  if (modelIDs.length === 0) return new Map()
  const payload = await requestJSON({
    method: "POST",
    url: new URL(`${API_BASE_URL}${THINKING_PATH}`),
    headers: {
      "Agent-Type": "PromptCenter",
      "X-Language": LANGUAGE,
      "x-auth-token": "",
      "x-snap-traceid": randomUUID().replaceAll("-", ""),
      "Content-Type": "application/json",
    },
    // 官方 queryThinkingVariants 会把请求名统一小写后上送；服务端按名匹配，大小写不一致会取不到档位。
    body: new Uint8Array(Buffer.from(JSON.stringify({ model_names: modelIDs.map((id) => id.toLowerCase()) }))),
    credential,
  })
  return parseThinkingVariants(payload)
}

/** 暴露给测试：只做结构收窄，不依赖网络。 */
export function parseThinkingVariants(payload: unknown): Map<string, readonly ThinkingStrength[]> {
  const variants = asRecord(asRecord(payload)?.variants)
  const result = new Map<string, readonly ThinkingStrength[]>()
  if (!variants) return result
  for (const [modelID, value] of Object.entries(variants)) {
    const strengths = asRecord(value)?.strengths
    // 只收录带 strengths 数组的条目：缺字段的条目按“未返回”处理，保留快照里的旧档位，避免被误清空。
    if (Array.isArray(strengths)) result.set(modelID.toLowerCase(), sanitizeStrengths(strengths))
  }
  return result
}

function sanitizeStrengths(value: unknown): ThinkingStrength[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === "string" && item.trim() !== "")
    .map((item) => item.trim())
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}
