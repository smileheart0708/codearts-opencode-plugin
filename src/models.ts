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