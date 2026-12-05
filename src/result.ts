/**
 * 插件统一结果契约与受控错误码：成功恒为 `{ success: true, data, error: null }`，
 * 失败恒为 `{ success: false, data: null, error }`，保证 `error` 始终为必需字段且可按 `success` 收窄。
 */
export const ERROR_CODES = [
  "unauthenticated",
  "rejected",
  "confirm_failed",
  "upstream",
  "invalid_response",
  "transport",
  "unknown",
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export type ResultError<Code extends string = ErrorCode> = {
  readonly code: Code
  readonly message: string
}

export type Result<T, Code extends string = ErrorCode> =
  | {
      readonly success: true
      readonly data: T
      readonly error: null
    }
  | {
      readonly success: false
      readonly data: null
      readonly error: ResultError<Code>
    }

export function ok<T>(data: T): Result<T, never> {
  return { success: true, data, error: null }
}

export function fail<Code extends string = ErrorCode>(code: Code, message: string): Result<never, Code> {
  return { success: false, data: null, error: { code, message } }
}

/** 带语义错误码的内部异常，便于边界层直接映射为结构化 ResultError，而不依赖错误文案解析。 */
export class CodedError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "CodedError"
    this.code = code
  }
}

export function toResultError(error: unknown, fallbackMessage: string, fallbackCode: ErrorCode = "upstream"): ResultError {
  if (error instanceof CodedError) {
    return { code: error.code, message: error.message || fallbackMessage }
  }
  if (error instanceof Error) {
    return { code: fallbackCode, message: error.message || fallbackMessage }
  }
  return { code: "unknown", message: fallbackMessage }
}
