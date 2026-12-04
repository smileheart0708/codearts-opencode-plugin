import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "codearts",
  setup() {
    // 基线占位：证明插件入口能被 opencode 解析并加载。
    // CodeArts 登录、心跳保活、模型注册随后在此实现。
  },
})
