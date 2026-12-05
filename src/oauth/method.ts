import type { Credential } from "@opencode/plugin"
import type { IntegrationMethodRegistration, IntegrationOAuthAuthorization } from "@opencode/plugin/promise/integration"
import { startSessionRelease } from "../codearts/session.js"
import { INTEGRATION_ID, OAUTH_METHOD_ID } from "../constants.js"
import { decodeAccess, toCredential } from "../credentials.js"
import { createAttempt } from "./attempt.js"
import { oauth } from "./config.js"
import { createDPoPKey, restoreDPoPKey } from "./dpop.js"
import { createPkce, createTicketID } from "./pkce.js"
import { exchangeCode, refreshTokens } from "./token.js"

export function createOAuthMethod(): IntegrationMethodRegistration {
  return {
    integrationID: INTEGRATION_ID,
    method: { id: OAUTH_METHOD_ID, type: "oauth", label: "通过浏览器登录 CodeArts" },
    authorize: async () => {
      // authorize 抛错会被适配层当成 defect（客户端只看到 500），所以端口占用这类失败
      // 也走 callback 拒绝，让界面显示真实原因。
      const attempt = await createAttempt({ timeoutMs: oauth.timeoutMs, redirectPath: oauth.redirectPath }).catch(
        (cause: unknown) => new Error(cause instanceof Error ? cause.message : String(cause)),
      )
      if (attempt instanceof Error) return failed(attempt.message)

      const pkce = createPkce()
      const dpop = createDPoPKey()
      const url = authorizeURL({
        codeChallenge: pkce.challenge,
        ticketID: createTicketID(),
        port: new URL(attempt.redirectUri).port,
      })
      const callback = (async () => {
        try {
          const code = await attempt.wait()
          const tokens = await exchangeCode({
            code,
            codeVerifier: pkce.verifier,
            redirectUri: attempt.redirectUri,
            dpop,
          })
          return toCredential({ tokens, dpop, codeVerifier: pkce.verifier })
        } finally {
          await attempt.dispose()
        }
      })()
      // 授权被取消后 opencode 不再等待这个 Promise；挂空 catch，避免 Node 报未处理的拒绝。
      callback.catch(() => {})
      return {
        url: url.toString(),
        instructions: "浏览器已打开 CodeArts 登录页；登录成功后自动完成绑定，无需粘贴。",
        // 比本地等待上限宽一分钟，让插件自己的超时先给出明确原因。
        expiresAt: Date.now() + oauth.timeoutMs + 60_000,
        mode: "auto",
        callback,
        submit: (redirect) => attempt.submit(redirect),
      }
    },
    refresh: async (credential) => {
      const codeVerifier = metadataString(credential, "codeVerifier")
      const dpop = restoreDPoPKey(credential.metadata?.dpopKey)
      if (!codeVerifier || !dpop) throw new Error("缺少刷新所需的授权上下文，请重新登录 CodeArts")
      const tokens = await refreshTokens({ refresh: credential.refresh, codeVerifier, dpop })
      return toCredential({ tokens, dpop, codeVerifier, previous: credential })
    },
    revoke: async (credential) => {
      // 官方登出只释放云端会话槽位，不撤销 STS 凭证；本地凭证由 opencode 删除。
      // 不能 await：opencode 会等 revoke 结束才删凭证，等待网络会阻塞 TUI。
      startSessionRelease(decodeAccess(credential.access))
    },
    label: (credential) => metadataString(credential, "account"),
  }
}

function authorizeURL(input: { codeChallenge: string; ticketID: string; port: string }) {
  const url = new URL(`${oauth.portal}/authorize`)
  url.searchParams.set("theme", String(oauth.theme))
  url.searchParams.set("locale", oauth.locale)
  url.searchParams.set("uri_scheme", oauth.clientID)
  url.searchParams.set("client_id", oauth.clientID)
  url.searchParams.set("port", input.port)
  url.searchParams.set("code_challenge", input.codeChallenge)
  url.searchParams.set("code_challenge_method", "SHA-256")
  url.searchParams.set("ticket_id", input.ticketID)
  url.searchParams.set("plugin-name", oauth.pluginName)
  url.searchParams.set("plugin-version", oauth.pluginVersion)
  return url
}

function metadataString(credential: Credential.OAuth, key: string) {
  const value = credential.metadata?.[key]
  return typeof value === "string" && value !== "" ? value : undefined
}

function failed(message: string): IntegrationOAuthAuthorization {
  const callback = Promise.reject(new Error(message))
  callback.catch(() => {})
  return { url: "", instructions: message, mode: "auto", callback }
}
