import { createServer } from "node:http"
import type { Server, ServerResponse } from "node:http"

export type CallbackServer = {
  /** 实际占用的回环地址；必须原样作为 redirect_uri 参与换 token。 */
  redirectUri: string
  close: () => Promise<void>
}

const running = new Set<Server>()

/**
 * 每个授权尝试独占一个回环端口（由内核分配），因此不存在多尝试抢固定端口、
 * 也不需要按 state 路由——门户回调根本不回带 state。
 */
export async function startCallbackServer(input: {
  path: string
  onRedirect: (url: URL) => void
}): Promise<CallbackServer> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    if (url.pathname !== input.path) {
      respond(response, 404, "未找到回调路径，请回到 opencode 重新发起登录。")
      return
    }
    respond(response, 200, pageFor(url))
    input.onRedirect(url)
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  }).catch((cause: unknown) => {
    server.close()
    throw new Error(`无法启动本地回调服务：${cause instanceof Error ? cause.message : String(cause)}`)
  })
  running.add(server)
  const address = server.address()
  if (typeof address !== "object" || address === null) {
    await closeServer(server)
    throw new Error("无法获取本地回调端口")
  }
  return {
    redirectUri: `http://127.0.0.1:${address.port}${input.path}`,
    close: () => closeServer(server),
  }
}

/** 插件卸载时兜底关闭所有仍开着的回调端口。 */
export async function closeCallbackServers() {
  await Promise.all([...running].map((server) => closeServer(server)))
}

/** 浏览器看到的页面：纯文本足够，避免把门户返回的错误拼进 HTML。 */
function pageFor(url: URL) {
  const error = url.searchParams.get("error")
  if (error) return `CodeArts 登录失败：${url.searchParams.get("error_description") ?? error}`
  if (url.searchParams.has("code")) return "CodeArts 登录已完成，可以关闭此页面。"
  // 老版本 IAM 账号走 secret 回调，需要另打 snap-manager 的票据接口，本插件暂不支持。
  if (url.searchParams.has("secret")) return "该账号使用旧版 IAM 回调，暂不支持，请改用华为账号登录。"
  return "回调地址缺少 code 参数，请回到 opencode 重新发起登录。"
}

async function closeServer(server: Server) {
  running.delete(server)
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

function respond(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" })
  response.end(body)
}
