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

test("sets the root header before signing and ensures the lease for primary requests", async () => {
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
  assert.equal(signedWith, "ses_root")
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