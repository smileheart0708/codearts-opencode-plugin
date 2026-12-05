import { randomUUID } from "node:crypto"
import { hostname, networkInterfaces, platform } from "node:os"
import { API_BASE_URL, IDE_NAME, LANGUAGE, PLUGIN_VERSION, USER_AGENT } from "../constants.js"
import { signedHeaders, type SigningCredential } from "./signer.js"

const SESSION_URL = new URL("/v1/sessions", API_BASE_URL)
const REQUEST_TIMEOUT_MS = 5_000
const ACCEPT = "application/json, text/plain, */*"
// 官方用 status=0 上报登录、status=1 上报登出；服务端只把 0 视为有效会话。
const LOGOUT_STATUS = 1

type InterfaceInfo = {
  readonly family: string | number
  readonly internal: boolean
  readonly address: string
}

export type ReleaseDeps = {
  readonly fetch: typeof fetch
  readonly now: () => Date
  readonly deviceName: () => string
  readonly deviceType: () => string
  readonly ipAddress: () => string
}

const defaultDeps: ReleaseDeps = {
  // 包一层而不是直接持有全局 fetch，测试才能临时替换 globalThis.fetch 后仍命中替身。
  fetch: (input, init) => globalThis.fetch(input, init),
  now: () => new Date(),
  deviceName: () => hostname(),
  deviceType: () => deviceType(platform()),
  ipAddress: () => pickLocalIPv4(networkInterfaces()),
}

/**
 * 释放云端 XCenter 会话槽位（官方 `POST /v1/sessions`，status=1）。
 * 它不撤销 STS 凭证，也不代表账号被服务端禁用；本地凭证的删除由 opencode 负责。
 */
export async function releaseSession(credential: SigningCredential, deps: ReleaseDeps = defaultDeps): Promise<void> {
  const now = deps.now()
  const body = sessionBody(deps, now)
  const headers = {
    "content-type": "application/json",
    "Agent-Type": "PromptCenter",
    "X-Language": LANGUAGE,
    "x-snap-traceid": randomUUID().replace(/-/g, ""),
  }
  const signed = signedHeaders({ method: "POST", url: SESSION_URL, headers, body, credential, now })
  const response = await deps.fetch(SESSION_URL, {
    method: "POST",
    headers: { ...signed, "User-Agent": USER_AGENT, Accept: ACCEPT },
    body: body as BodyInit,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    keepalive: true,
  })
  // 官方只看 HTTP 状态、不解析响应体；这里也不能要求 JSON，否则空响应会被误判为失败。
  if (!response.ok) throw new Error(`CodeArts 会话下线失败: HTTP ${response.status}`)
}

/**
 * 供 OAuth revoke 钩子使用：发出请求后立即返回，不等待上游响应。
 * opencode 会等 revoke 结束才删除本地凭证，等待网络会阻塞 UI；失败只做可选诊断。
 */
export function startSessionRelease(
  credential: SigningCredential,
  deps: ReleaseDeps = defaultDeps,
  onError: (error: unknown) => void = reportError,
): void {
  void releaseSession(credential, deps).catch(onError)
}

function sessionBody(deps: ReleaseDeps, now: Date): Uint8Array {
  return new Uint8Array(
    Buffer.from(
      JSON.stringify({
        device_name: deps.deviceName(),
        device_type: deps.deviceType(),
        ip_address: deps.ipAddress(),
        request_time: formatRequestTime(now),
        client_type: IDE_NAME,
        client_version: PLUGIN_VERSION,
        status: LOGOUT_STATUS,
      }),
      "utf8",
    ),
  )
}

export function formatRequestTime(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
}

function deviceType(value: NodeJS.Platform): string {
  switch (value) {
    case "win32":
      return "Windows"
    case "darwin":
      return "MacOS"
    default:
      return "Linux"
  }
}

const EXCLUDED_ADAPTER = /(loopback|virtual|vmware|vbox|docker|vethernet|hyper-v|wsl|tap|tun|tailscale|zerotier)/i
const PREFERRED_ADAPTER = /(eth|en|wlan|wi-fi|ethernet|以太网|本地连接|无线局域网)/i

/** 复刻官方选 IP 的偏好：排除虚拟网卡与 APIPA，优先物理网卡和常见私网段。 */
export function pickLocalIPv4(interfaces: Readonly<Record<string, readonly InterfaceInfo[] | undefined>>): string {
  const candidates: { address: string; name: string; score: number }[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    if (EXCLUDED_ADAPTER.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" && entry.family !== 4) continue
      if (entry.internal || entry.address.startsWith("169.254.")) continue
      let score = 0
      if (PREFERRED_ADAPTER.test(name)) score += 100
      if (entry.address.startsWith("192.168.")) score += 50
      else if (entry.address.startsWith("10.")) score += 40
      else if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(entry.address)) score += 20
      candidates.push({ address: entry.address, name, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
  return candidates[0]?.address ?? ""
}

const IP_CACHE_TTL_MS = 60_000

/**
 * 带缓存的本机 IPv4。`os.networkInterfaces()` 是同步系统调用（单次毫秒级），而它位于每个
 * 模型请求的路径上（inferhub 的 client-ip）；本机地址基本不变，按 TTL 复用。
 * 没取到地址时不缓存：网卡恢复后不必再空等一个 TTL。
 */
export function createLocalIPv4(
  deps: {
    readonly interfaces: () => Readonly<Record<string, readonly InterfaceInfo[] | undefined>>
    readonly now?: () => number
  } = { interfaces: networkInterfaces },
  ttlMs = IP_CACHE_TTL_MS,
) {
  const now = deps.now ?? Date.now
  let cached: { readonly value: string; readonly at: number } | undefined
  return () => {
    const at = now()
    if (cached && at - cached.at < ttlMs) return cached.value
    const value = pickLocalIPv4(deps.interfaces())
    if (value !== "") cached = { value, at }
    return value
  }
}

export const localIPv4 = createLocalIPv4()

function reportError(error: unknown): void {
  // 诊断默认关闭：登出是尽力通知，失败不能影响本地清理，也不能把响应内容带进日志。
  if (process.env.CODEARTS_DEBUG !== "1") return
  console.warn("[codearts] 会话下线请求未确认:", error instanceof Error ? error.message : "未知错误")
}
