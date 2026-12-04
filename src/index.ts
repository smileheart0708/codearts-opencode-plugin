import { Plugin } from "@opencode/plugin"
import { DISPLAY_NAME, INTEGRATION_ID } from "./constants.js"
import { closeCallbackServers } from "./oauth/callback-server.js"
import { createOAuthMethod } from "./oauth/method.js"
import { providerDefinition } from "./provider.js"

export default Plugin.define({
  id: "codearts",
  setup: async (ctx) => {
    const method = createOAuthMethod()
    await ctx.integration.transform((editor) => {
      editor.update(INTEGRATION_ID, (integration) => {
        integration.name = DISPLAY_NAME
      })
      editor.method.update(method)
    })
    await ctx.provider.transform((editor) => {
      editor.add(providerDefinition)
    })
    return () => closeCallbackServers()
  },
})
