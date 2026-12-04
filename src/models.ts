import { Model, Provider } from "@opencode/plugin"
import type { CatalogModel } from "./codearts/catalog.js"
import { PROVIDER_ID } from "./constants.js"

/**
 * 目录模型 -> opencode 模型声明。只翻译服务端给出的字段：
 * 缺失的 limit 写 0（运行时有自己的回退），cost 留空（上游是人民币+倍率，无法换算成美元）。
 */
export function toModelInfo(models: readonly CatalogModel[]): readonly Model.Info[] {
  return models.map((model) => ({
    id: Model.ID.make(model.id),
    modelID: Model.ID.make(model.wireID),
    providerID: Provider.ID.make(PROVIDER_ID),
    name: model.name,
    capabilities: {
      tools: true,
      input: model.images ? ["text", "image"] : ["text"],
      output: ["text"],
    },
    // reasoningEffort 是 opencode 核心识别的键：用户选中该 variant 时，核心把 settings 合并进
    // providerOptions，openai-compatible 协议再下发为上游 reasoning_effort；键名改错会静默失效。
    // Model.Info 没有“默认 variant”字段，未选档位时不会下发默认档（官方 default_strength 在此无落点）。
    variants: model.thinkingStrengths.map((strength) => ({
      id: Model.VariantID.make(strength),
      settings: { reasoningEffort: strength },
    })),
    cost: [],
    status: "active",
    enabled: model.enabled,
    time: { released: 0 },
    limit: {
      context: model.context,
      ...(model.input === undefined ? {} : { input: model.input }),
      output: model.output,
    },
  }))
}