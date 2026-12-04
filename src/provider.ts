import { Integration, Provider } from "@opencode/plugin"
import {
  APP_ID,
  CHAT_BASE_URL,
  DISPLAY_NAME,
  INTEGRATION_ID,
  PROVIDER_ID,
  PROVIDER_PACKAGE,
} from "./constants.js"

export const providerInfo = {
  id: Provider.ID.make(PROVIDER_ID),
  // 绑定 integration：登录前 activation=auto 不出现，登录后自动出现。
  integrationID: Integration.ID.make(INTEGRATION_ID),
  name: DISPLAY_NAME,
  activation: "auto",
  package: PROVIDER_PACKAGE,
  settings: { baseURL: CHAT_BASE_URL },
  // 固定业务头；每请求的签名头由 hooks/chat.ts 补齐。
  headers: {
    "app-id": APP_ID,
    is_confidential: "false",
  },
  // 官方 /api/v2 provider 始终带 tool_stream；CodeArts 只接受 max_tokens。
  body: { tool_stream: true },
  compatibility: {
    reasoningField: "reasoning_content",
    maxTokensField: "max_tokens",
  },
} satisfies Provider.Info