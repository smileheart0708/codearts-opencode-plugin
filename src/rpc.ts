import { Rpc } from "@opencode/plugin/rpc"
import type { QuotaSummary } from "./codearts/quota.js"
import type { WelfareCampaign, WelfareClaimAction, WelfareClaimData } from "./codearts/welfare.js"
import { ERROR_CODES, fail, ok, type ErrorCode, type Result, type ResultError } from "./result.js"

export { ERROR_CODES, fail, ok }
export type { ErrorCode, Result, ResultError }

/**
 * JSON schema 字面量与领域类型之间的编译期关联。
 * SDK 对纯 JSON schema 定义的 RPC 只给出 unknown，类型与 schema 漂移要到运行期才以
 * rpc.invalid_output 暴露（schema 是 additionalProperties: false）。下面的 data schema 都
 * `satisfies SchemaFor<类型>`：字段增删或类型不符会直接报编译错误。
 * 只覆盖本项目用到的子集：object / array / 字符串枚举 / 基本类型。
 */
type SchemaNode<T> = [T] extends [string]
  ? string extends T
    ? { type: "string" }
    : { type: "string"; enum: readonly T[] }
  : [T] extends [number]
    ? { type: "number" }
    : [T] extends [boolean]
      ? { type: "boolean" }
      : [T] extends [readonly (infer Item)[]]
        ? { type: "array"; items: SchemaNode<Item> }
        : [T] extends [object]
          ? SchemaFor<T>
          : never

type SchemaFor<T> = {
  type: "object"
  properties: { [K in keyof T]-?: SchemaNode<T[K]> }
  required: readonly (keyof T)[]
  additionalProperties: false
}

/** 积分查询与事件推送的统一返回契约；未登录或上游抖动通过 `success: false` 表达而非让 RPC reject。 */
export type QuotaResult = Result<QuotaSummary>

/** 福利列表查询与事件推送的业务负载；包装为对象便于后续扩展字段。 */
export type WelfareListData = {
  readonly campaigns: readonly WelfareCampaign[]
}

export type WelfareResult = Result<WelfareListData>

export type WelfareClaimResult = Result<WelfareClaimData>

const EMPTY_INPUT = { type: "object", properties: {}, additionalProperties: false } as const

const ResultErrorSchema = {
  type: "object",
  properties: {
    code: { type: "string", enum: [...ERROR_CODES] },
    message: { type: "string" },
  },
  required: ["code", "message"],
  additionalProperties: false,
} as const satisfies SchemaFor<ResultError>

/**
 * 统一判别联合 JSON Schema：顶层显式声明 `type: "object"` 以满足 RPC 事件契约要求，
 * 内层用 `oneOf` 严格约束成功（`error: null`）与失败（`data: null` + 结构化 `error`）两分支。
 */
function resultSchema<const DataSchema extends Record<string, unknown>>(dataSchema: DataSchema) {
  return {
    type: "object",
    oneOf: [
      {
        type: "object",
        properties: {
          success: { type: "boolean", const: true },
          data: dataSchema,
          error: { type: "null" },
        },
        required: ["success", "data", "error"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          success: { type: "boolean", const: false },
          data: { type: "null" },
          error: ResultErrorSchema,
        },
        required: ["success", "data", "error"],
        additionalProperties: false,
      },
    ],
  } as const
}

const QuotaSummarySchema = {
  type: "object",
  properties: {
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
} as const satisfies SchemaFor<QuotaSummary>

const QuotaResultSchema = resultSchema(QuotaSummarySchema)

export const Quota = Rpc.define({
  id: "codearts.quota",
  methods: {
    get: {
      input: EMPTY_INPUT,
      output: QuotaResultSchema,
    },
  },
  // 服务端每次抓到新额度就广播 `updated`；多个 TUI 窗口据此即时同步，
  // 否则只能各自轮询、彼此不同步。
  events: {
    updated: { schema: QuotaResultSchema },
  },
})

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
} as const satisfies SchemaFor<WelfareClaimAction>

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
} as const satisfies SchemaFor<WelfareCampaign>

const WelfareListDataSchema = {
  type: "object",
  properties: {
    campaigns: { type: "array", items: WelfareCampaignSchema },
  },
  required: ["campaigns"],
  additionalProperties: false,
} as const satisfies SchemaFor<WelfareListData>

const WelfareClaimDataSchema = {
  type: "object",
  properties: {
    status: { type: "string" },
    amount: { type: "number" },
  },
  required: ["status", "amount"],
  additionalProperties: false,
} as const satisfies SchemaFor<WelfareClaimData>

const WelfareResultSchema = resultSchema(WelfareListDataSchema)
const WelfareClaimResultSchema = resultSchema(WelfareClaimDataSchema)

export const Welfare = Rpc.define({
  id: "codearts.welfare",
  methods: {
    list: {
      input: EMPTY_INPUT,
      output: WelfareResultSchema,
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
      output: WelfareClaimResultSchema,
    },
  },
  // 领取会改变账号级状态：广播后其他 TUI 窗口的列表立即同步。
  events: {
    updated: { schema: WelfareResultSchema },
  },
})
