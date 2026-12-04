import { startCallbackServer, type CallbackServer } from "./callback-server.js"

export type Attempt = {
  /** 本次尝试实际占用的回环 redirect_uri，换 token 时必须原样回放。 */
  redirectUri: string
  /** 等待授权码：浏览器回调到达即结束。 */
  wait: () => Promise<string>
  /** 兜底：浏览器回不到本机时粘贴重定向地址或裸 code。 */
  submit: (redirect: string) => Promise<void>
  dispose: () => Promise<void>
}

/**
 * 门户不认 state：它在 authorize 里只拿到 port，回调固定拼成
 * http://127.0.0.1:<port>/oauth/callback?code=...，所以这里不做 state 校验，
 * 靠"每次尝试独占一个端口"保证回调归属。
 */
export async function createAttempt(input: { timeoutMs: number; redirectPath: string }): Promise<Attempt> {
  let settle!: (code: string) => void
  let fail!: (error: Error) => void
  const authorizationCode = new Promise<string>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  let pending = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (result: { code: string } | { error: Error }) => {
    if (!pending) return
    pending = false
    if (timer) clearTimeout(timer)
    if ("error" in result) fail(result.error)
    else settle(result.code)
  }
  const onRedirect = (url: URL) => {
    const error = url.searchParams.get("error")
    if (error) return finish({ error: new Error(`CodeArts 授权失败：${url.searchParams.get("error_description") ?? error}`) })
    if (url.searchParams.has("secret")) {
      return finish({ error: new Error("该账号使用旧版 IAM 回调，暂不支持，请改用华为账号登录") })
    }
    const code = url.searchParams.get("code")
    if (!code) return finish({ error: new Error("CodeArts 回调地址缺少 code 参数") })
    finish({ code })
  }

  const server: CallbackServer = await startCallbackServer({ path: input.redirectPath, onRedirect })
  timer = setTimeout(() => finish({ error: new Error("等待 CodeArts 授权超时") }), input.timeoutMs)

  return {
    redirectUri: server.redirectUri,
    wait: () => authorizationCode,
    submit: async (value) => {
      const url = parseURL(value)
      if (!url) return finish({ code: value.trim() })
      if (!url.searchParams.has("code") && !url.searchParams.has("error") && !url.searchParams.has("secret")) {
        throw new Error("重定向地址里没有 code 参数，请粘贴登录后浏览器地址栏的完整地址")
      }
      onRedirect(url)
    },
    dispose: async () => {
      finish({ error: new Error("CodeArts 授权已结束") })
      await server.close()
    },
  }
}

function parseURL(value: string) {
  try {
    return new URL(value.trim())
  } catch {
    return undefined
  }
}
