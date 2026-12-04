import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { sendChatSessionHeartbeat } from "./chat-session.js"

const CREDENTIAL = { accessKeyID: "AKID", secretAccessKey: "SECRET", securityToken: "TOKEN" }
const URL = "https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/chat-session/heartbeat"

type Captured = {
  readonly url: string
  readonly method: string | undefined
  readonly headers: Record<string, string>
  readonly body: string
}

function fetcher(status: number, captured?: Captured[]) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    captured?.push({
      url,
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: new TextDecoder().decode(init.body as Uint8Array),
    })
    return new Response("{}", { status })
  }
}

test("sends a signed busy heartbeat with the root session id", async () => {
  const captured: Captured[] = []
  await sendChatSessionHeartbeat({
    rootSessionID: "ses_root",
    status: "busy",
    credential: CREDENTIAL,
    fetch: fetcher(200, captured),
  })

  const request = captured[0]
  assert.equal(request?.url, `${URL}?status=busy`)
  assert.equal(request?.method, "PUT")
  assert.equal(request?.body, "{}")
  assert.equal(request?.headers["user-session-id"], "ses_root")
  assert.equal(request?.headers["content-type"], "application/json")
  assert.equal(request?.headers["x-auth-token"], "TOKEN")
  assert.equal(request?.headers["x-security-token"], "TOKEN")
  assert.equal(request?.headers["app-id"], "CodeAgent3.0")
  assert.match(request?.headers.authorization ?? "", /^SDK-HMAC-SHA256 Access=AKID, SignedHeaders=.*user-session-id/)
})

test("sends idle as the release signal", async () => {
  const captured: Captured[] = []
  await sendChatSessionHeartbeat({
    rootSessionID: "ses_root",
    status: "idle",
    credential: CREDENTIAL,
    fetch: fetcher(200, captured),
  })

  assert.equal(captured[0]?.url, `${URL}?status=idle`)
  assert.equal(captured[0]?.body, "{}")
})

test("rejects non-2xx responses", async () => {
  await assert.rejects(
    sendChatSessionHeartbeat({
      rootSessionID: "ses_root",
      status: "busy",
      credential: CREDENTIAL,
      fetch: fetcher(500),
    }),
    /HTTP 500/,
  )
})

test("writes an opt-in debug log without credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codearts-heartbeat-"))
  const file = join(dir, "log.txt")
  const previous = process.env.CODEARTS_HEARTBEAT_DEBUG
  process.env.CODEARTS_HEARTBEAT_DEBUG = file
  try {
    await sendChatSessionHeartbeat({
      rootSessionID: "ses_root",
      status: "busy",
      credential: CREDENTIAL,
      fetch: fetcher(200),
    })

    const text = await readFile(file, "utf8")
    assert.match(text, /heartbeat status=busy root=ses_root http=200/)
    assert.doesNotMatch(text, /SECRET|TOKEN/)
  } finally {
    if (previous === undefined) delete process.env.CODEARTS_HEARTBEAT_DEBUG
    else process.env.CODEARTS_HEARTBEAT_DEBUG = previous
    await rm(dir, { recursive: true, force: true })
  }
})