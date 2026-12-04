import { Integration, Provider } from "@opencode/plugin"
import { DISPLAY_NAME, INTEGRATION_ID, PROVIDER_ID } from "./constants.js"
import { models } from "./models.js"

export const providerDefinition = {
  info: {
    id: Provider.ID.make(PROVIDER_ID),
    // 绑定 integration，/connect 完成后 provider 才可用。
    integrationID: Integration.ID.make(INTEGRATION_ID),
    name: DISPLAY_NAME,
    activation: "auto",
    // 对接点：CodeArts 模型走哪个 provider 包（例如 "@ai-sdk/openai-compatible"），确定后填写。
    package: "",
  } satisfies Provider.Info,
  models,
}
