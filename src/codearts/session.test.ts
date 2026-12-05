import assert from "node:assert/strict"
import { test } from "node:test"
import { API_BASE_URL, USER_AGENT } from "../constants.js"
import type { SigningCredential } from "./signer.js"
import {
  createLocalIPv4,
  formatRequestTime,
  pickLocalIPv4,
  releaseSession,
  startSessionRelease,
  type ReleaseDeps,
} from "./session.js"

const CREDENTIAL: SigningCredential = {
  accessKeyID: "HSTAK",
  secretAccessKey: "SECRET",
  securityToken: "TOKEN",
}
const NOW = new Date("2026-12-05T10:20:30Z")

function depsFor(fetchImpl: typeof fetch): ReleaseDeps {
  return {
    fetch: fetchImpl,
    now: () => NOW,
    deviceName: () => "PC-01",
    deviceType: () => "Windows",
    ipAddress: () => "192.168.1.20",
  }
}

test("releaseSession sends the signed logout payload to XCenter", async () => {
  let captured: { url: URL; init: RequestInit } | undefined
  const fetchImpl = (async (input, init) => {
    captured = { url: input as URL, init: init ?? {} }
    return new Response(null, { status: 200 })
  }) as typeof fetch

  await releaseSession(CREDENTIAL, depsFor(fetchImpl))

  assert.ok(captured)
  assert.equal(captured.url.toString(), `${API_BASE_URL}/v1/sessions`)
  const init = captured.init
  assert.equal(init.method, "POST")
  const headers = init.headers as Record<string, string>
  assert.equal(headers["content-type"], "application/json")
  assert.equal(headers["agent-type"], "PromptCenter")
  assert.equal(headers["x-language"], "zh-cn")
  assert.match(headers["x-snap-traceid"] ?? "", /^[0-9a-f]{32}$/)
  assert.equal(headers["x-security-token"], "TOKEN")
  assert.match(headers.authorization ?? "", /^SDK-HMAC-SHA256 Access=HSTAK, /)
  assert.match(
    headers.authorization ?? "",
    /SignedHeaders=agent-type;content-type;host;x-language;x-sdk-date;x-security-token;x-snap-traceid,/,
  )
  // UA / Accept 是 SDK 传输层补的，不能进签名集合。
  assert.equal(headers["User-Agent"], USER_AGENT)
  assert.equal(headers.Accept, "application/json, text/plain, */*")

  const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array))
  assert.deepEqual(body, {
    device_name: "PC-01",
    device_type: "Windows",
    ip_address: "192.168.1.20",
    request_time: formatRequestTime(NOW),
    client_type: "CodeArts Agent",
    client_version: "26.11.400",
    status: 1,
  })
})

test("releaseSession rejects with status only, never with the response body", async () => {
  const fetchImpl = (async () => new Response("SECRET-BODY", { status: 403 })) as typeof fetch
  await assert.rejects(releaseSession(CREDENTIAL, depsFor(fetchImpl)), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /HTTP 403/)
    assert.equal(error.message.includes("SECRET-BODY"), false)
    return true
  })
})

test("startSessionRelease returns before the upstream responds", async () => {
  let finish!: (response: Response) => void
  const fetchImpl = (async () => new Promise<Response>((resolve) => {
    finish = resolve
  })) as typeof fetch
  const started = performance.now()
  startSessionRelease(CREDENTIAL, depsFor(fetchImpl), () => {})
  assert.ok(performance.now() - started < 50)
  finish(new Response(null, { status: 200 }))
})

test("pickLocalIPv4 prefers physical adapters and skips virtual or APIPA addresses", () => {
  const selected = pickLocalIPv4({
    Ethernet: [{ family: "IPv4", internal: false, address: "192.168.1.20" }],
    "vEthernet (WSL)": [{ family: "IPv4", internal: false, address: "10.1.1.5" }],
    Loopback: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "172.16.0.9" }],
    APIPA: [{ family: "IPv4", internal: false, address: "169.254.1.1" }],
  })
  assert.equal(selected, "192.168.1.20")
})

test("pickLocalIPv4 returns an empty string when no usable address exists", () => {
  assert.equal(pickLocalIPv4({docker0: [{ family: 4, internal: false, address: "172.17.0.1" }]}), "")
})

test("createLocalIPv4 rescans the adapters only after the TTL", () => {
  let clock = 1_000
  let scans = 0
  const address = createLocalIPv4(
    {
      interfaces: () => {
        scans += 1
        return { Ethernet: [{ family: "IPv4", internal: false, address: "192.168.1.20" }] }
      },
      now: () => clock,
    },
    1_000,
  )

  assert.equal(address(), "192.168.1.20")
  clock += 999
  assert.equal(address(), "192.168.1.20")
  assert.equal(scans, 1)

  clock += 1
  assert.equal(address(), "192.168.1.20")
  assert.equal(scans, 2)
})

test("createLocalIPv4 does not cache an empty result", () => {
  let available = false
  let scans = 0
  const address = createLocalIPv4({
    interfaces: () => {
      scans += 1
      return available ? { Ethernet: [{ family: "IPv4", internal: false, address: "192.168.1.20" }] } : {}
    },
  })

  assert.equal(address(), "")
  available = true
  assert.equal(address(), "192.168.1.20")
  assert.equal(scans, 2)
})
