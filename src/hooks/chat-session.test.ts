import assert from "node:assert/strict"
import { test } from "node:test"
import type { SigningCredential } from "../codearts/signer.js"
import { encodeAccess } from "../credentials.js"
import { createChatRequestHook } from "./chat-session.js"

const ACCESS = encodeAccess(
  { accessKeyID: "AKID", secretAccessKey: "SECRET", securityToken: "TOKEN" },
  Date.now() + 60_000,
)

function request() {
  return new Request("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${ACCESS}`, "content-type": "application/json" },
    body: "{}",
  })
}

test("sets the immediate session header before signing and ensures the lease for primary requests", async () => {
  const ensured: Array<{ root: string; credential: SigningCredential }> = []
  let signedWith: string | null = null
  const hook = createChatRequestHook({
    resolveRoot: async (_sessionID: string): Promise<string> => "ses_root",
    ensureLease: async (root, credential) => {
      ensured.push({ root, credential })
    },
    sign: async (value) => {
      signedWith = value.headers.get("user-session-id")
    },
  })

  await hook({ sessionID: "ses_child", kind: "primary", request: request() })

  assert.deepEqual(
    ensured.map((item) => item.root),
    ["ses_root"],
  )
  assert.equal(ensured[0]?.credential.accessKeyID, "AKID")
  assert.equal(signedWith, "ses_child")
})

test("sets the root header for auxiliary requests without a lease", async () => {
  let ensured = 0
  let signedWith: string | null = null
  const hook = createChatRequestHook({
    resolveRoot: async () => "ses_root",
    ensureLease: async () => {
      ensured += 1
    },
    sign: async (value) => {
      signedWith = value.headers.get("user-session-id")
    },
  })

  await hook({ sessionID: "ses_root", kind: "title", request: request() })

  assert.equal(ensured, 0)
  assert.equal(signedWith, "ses_root")
})

test("does not wait longer than the first busy timeout", async () => {
  const hook = createChatRequestHook({
    resolveRoot: async () => "ses_root",
    ensureLease: () => new Promise<void>(() => undefined),
    sign: async () => undefined,
    firstBusyTimeoutMs: 20,
  })
  const started = Date.now()

  await hook({ sessionID: "ses_root", kind: "primary", request: request() })

  assert.ok(Date.now() - started < 2_000)
})

test("leaves non-CodeArts credentials untouched", async () => {
  let resolved = 0
  const hook = createChatRequestHook({
    resolveRoot: async () => {
      resolved += 1
      return "ses_root"
    },
    ensureLease: async () => undefined,
    sign: async () => undefined,
  })
  const value = new Request("https://example.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer sk-not-codearts" },
    body: "{}",
  })

  await hook({ sessionID: "ses_root", kind: "primary", request: value })

  assert.equal(resolved, 0)
  assert.equal(value.headers.get("user-session-id"), null)
})

test("uses the opencode session title as the request label", async () => {
  let signed: Request | undefined
  const hook = createChatRequestHook<string>({
    resolveRoot: async () => "ses_root",
    resolveSession: async () => ({ parentID: "ses_parent", title: " reverse session work " }),
    promptContext: () => ({ messageID: "msg_123", label: "prompt fallback" }),
    ensureLease: async () => undefined,
    sign: async (value) => {
      signed = value
    },
  })

  await hook({
    sessionID: "ses_child",
    kind: "primary",
    model: { id: "deepseek-v4" },
    request: request(),
  })

  assert.ok(signed)
  assert.equal(signed.headers.get("x-ot-session-id"), "ses_child")
  assert.equal(signed.headers.get("x-ot-parent-session-id"), "ses_parent")
  assert.equal(signed.headers.get("user-session-id"), "ses_parent")
  assert.equal(signed.headers.get("user-msg-id"), "msg_123")
  assert.equal(signed.headers.get("x-user-prompt-label"), "reverse session work")
  assert.equal(signed.headers.get("x-ot-client-type"), "IDE")
  assert.equal(signed.headers.get("model-id"), "deepseek-v4")
  const body = JSON.parse(await signed.text()) as Record<string, unknown>
  assert.equal(body.user_prompt, "reverse session work")
})

test("falls back to the current user input while the title is unavailable", async () => {
  let signed: Request | undefined
  const hook = createChatRequestHook<string>({
    resolveRoot: async () => "ses_root",
    resolveSession: async () => ({ parentID: "", title: undefined }),
    promptContext: () => ({ messageID: "msg_123", label: "first turn input" }),
    ensureLease: async () => undefined,
    sign: async (value) => {
      signed = value
    },
  })

  await hook({
    sessionID: "ses_root",
    kind: "primary",
    model: { id: "deepseek-v4" },
    request: request(),
  })

  assert.ok(signed)
  assert.equal(signed.headers.get("x-user-prompt-label"), "first turn input")
  const body = JSON.parse(await signed.text()) as Record<string, unknown>
  assert.equal(body.user_prompt, "first turn input")
})

test("keeps subagent requests as background work", async () => {
  let signed: Request | undefined
  const hook = createChatRequestHook<string>({
    resolveRoot: async () => "ses_root",
    resolveSession: async () => ({ parentID: "ses_parent", title: "reverse session work" }),
    promptContext: () => ({ messageID: "msg_123", label: "first turn input" }),
    resolveAgent: async () => ({ mode: "subagent", hidden: false }),
    ensureLease: async () => undefined,
    sign: async (value) => {
      signed = value
    },
  })

  await hook({
    sessionID: "ses_child",
    agent: "general",
    kind: "primary",
    model: { id: "deepseek-v4" },
    request: request(),
  })

  assert.ok(signed)
  assert.equal(signed.headers.get("x-ot-function"), "agent")
  assert.equal(signed.headers.get("x-session-user-message"), null)
  assert.equal(signed.headers.get("x-user-prompt-label"), null)
  const body = JSON.parse(await signed.text()) as Record<string, unknown>
  assert.equal("user_prompt" in body, false)
})

test("treats all agents as user messages only in root sessions", async () => {
  const signed: Request[] = []
  const hook = createChatRequestHook<string>({
    resolveRoot: async () => "ses_root",
    resolveSession: async (sessionID) => ({
      parentID: sessionID === "ses_root" ? "" : "ses_root",
      title: undefined,
    }),
    promptContext: () => ({ messageID: "msg_123", label: "current input" }),
    resolveAgent: async () => ({ mode: "all", hidden: false }),
    ensureLease: async () => undefined,
    sign: async (value) => {
      signed.push(value)
    },
  })

  for (const sessionID of ["ses_root", "ses_child"]) {
    await hook({
      sessionID,
      agent: "custom",
      kind: "primary",
      model: { id: "deepseek-v4" },
      request: request(),
    })
  }

  assert.equal(signed[0]?.headers.get("x-session-user-message"), "true")
  assert.equal(signed[0]?.headers.get("x-user-prompt-label"), "current input")
  assert.equal(signed[1]?.headers.get("x-session-user-message"), null)
  assert.equal(signed[1]?.headers.get("x-user-prompt-label"), null)
})

test("caps the request label without splitting a surrogate pair", async () => {
  let signed: Request | undefined
  const hook = createChatRequestHook<string>({
    resolveRoot: async () => "ses_root",
    resolveSession: async () => ({ parentID: "", title: undefined }),
    promptContext: () => ({ messageID: "msg_123", label: "a".repeat(99) + "😀" + "tail" }),
    ensureLease: async () => undefined,
    sign: async (value) => {
      signed = value
    },
  })

  await hook({
    sessionID: "ses_root",
    kind: "primary",
    model: { id: "deepseek-v4" },
    request: request(),
  })

  assert.ok(signed)
  const body = JSON.parse(await signed.text()) as Record<string, unknown>
  const label = body.user_prompt as string
  assert.equal(Array.from(label).length, 100)
  assert.ok(label.endsWith("😀"))
  assert.doesNotMatch(label, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
})
