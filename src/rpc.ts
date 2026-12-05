import { Rpc } from "@opencode/plugin/rpc"
import type { QuotaSummary } from "./codearts/quota.js"
import type { WelfareCampaign } from "./codearts/welfare.js"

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

/** 与 QuotaState 同理：拉取失败是正常返回状态，前端渲染占位而不是让 RPC reject。 */
export type WelfareState = {
  readonly status: "ok" | "unavailable"
  readonly message: string
  /** 按钮文案已在服务端按活动/档位各自的状态算好，TUI 不再按状态码拼文案。 */
  readonly campaigns: readonly WelfareCampaign[]
}

export type WelfareClaimState = {
  readonly status: "ok" | "error"
  readonly message: string
  readonly amount: number
}

export function welfareOk(campaigns: readonly WelfareCampaign[]): WelfareState {
  return { status: "ok", message: "", campaigns }
}

export function welfareUnavailable(message: string): WelfareState {
  return { status: "unavailable", message, campaigns: [] }
}

const WelfareClaimActionSchema = {
  type: "object",
  properties: {
    benefitId: { type: "string" },
    benefitText: { type: "string" },
    status: { type: "string" },
    actionText: { type: "string" },
  },
  required: ["benefitId", "benefitText", "status", "actionText"],
  additionalProperties: false,
} as const

const WelfareCampaignSchema = {
  type: "object",
  properties: {
    campaignId: { type: "number" },
    title: { type: "string" },
    claimable: { type: "boolean" },
    description: { type: "string" },
    jumpUrl: { type: "string" },
    actionText: { type: "string" },
    pendingTotalAmount: { type: "number" },
    claimActions: { type: "array", items: WelfareClaimActionSchema },
  },
  required: [
    "campaignId",
    "title",
    "claimable",
    "description",
    "jumpUrl",
    "actionText",
    "pendingTotalAmount",
    "claimActions",
  ],
  additionalProperties: false,
} as const

const WelfareStateSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "unavailable"] },
    message: { type: "string" },
    campaigns: { type: "array", items: WelfareCampaignSchema },
  },
  required: ["status", "message", "campaigns"],
  additionalProperties: false,
} as const

const WelfareClaimStateSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "error"] },
    message: { type: "string" },
    amount: { type: "number" },
  },
  required: ["status", "message", "amount"],
  additionalProperties: false,
} as const

export const Welfare = Rpc.define({
  id: "codearts.welfare",
  methods: {
    list: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: WelfareStateSchema,
    },
    claim: {
      input: {
        type: "object",
        properties: {
          campaignId: { type: "number" },
          // 有的活动把权益拆成多档，需要按档领取；普通活动不传。
          benefitId: { type: "string" },
        },
        required: ["campaignId"],
        additionalProperties: false,
      },
      output: WelfareClaimStateSchema,
    },
  },
  // 领取会改变账号级状态：广播后其他 TUI 窗口的列表立即同步。
  events: {
    updated: { schema: WelfareStateSchema },
  },
})
