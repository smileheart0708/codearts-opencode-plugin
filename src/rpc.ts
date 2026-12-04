import { Rpc } from "@opencode/plugin/rpc"
import type { QuotaSummary } from "./codearts/quota.js"

/**
 * 服务端产出的额度状态。`unavailable` 不是抛错而是正常结果：未登录/网络抖动时
 * 前端仍要能稳定渲染一个占位，而不是让 RPC 调用直接 reject。
 */
export type QuotaState = {
  readonly status: "ok" | "unavailable"
  readonly message: string
  readonly unlimited: boolean
  readonly isCreditPackage: boolean
  readonly total: number
  readonly used: number
  readonly remaining: number
  readonly usedPercent: number
  readonly packageStatus: string
  readonly packageName: string
  readonly specCode: string
  readonly resetDate: string
}

export function quotaOk(summary: QuotaSummary): QuotaState {
  return { status: "ok", message: "", ...summary }
}

export function quotaUnavailable(message: string): QuotaState {
  return {
    status: "unavailable",
    message,
    unlimited: false,
    isCreditPackage: false,
    total: 0,
    used: 0,
    remaining: 0,
    usedPercent: 0,
    packageStatus: "",
    packageName: "",
    specCode: "",
    resetDate: "",
  }
}

const QuotaStateSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "unavailable"] },
    message: { type: "string" },
    unlimited: { type: "boolean" },
    isCreditPackage: { type: "boolean" },
    total: { type: "number" },
    used: { type: "number" },
    remaining: { type: "number" },
    usedPercent: { type: "number" },
    packageStatus: { type: "string" },
    packageName: { type: "string" },
    specCode: { type: "string" },
    resetDate: { type: "string" },
  },
  required: [
    "status",
    "message",
    "unlimited",
    "isCreditPackage",
    "total",
    "used",
    "remaining",
    "usedPercent",
    "packageStatus",
    "packageName",
    "specCode",
    "resetDate",
  ],
  additionalProperties: false,
} as const

export const Quota = Rpc.define({
  id: "codearts.quota",
  methods: {
    get: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: QuotaStateSchema,
    },
  },
  // 服务端每次抓到新额度就广播 `updated`；多个 TUI 窗口据此即时同步，
  // 否则只能各自轮询、彼此不同步。
  events: {
    updated: { schema: QuotaStateSchema },
  },
})
