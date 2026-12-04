import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { credentialFingerprint, type ChatSessionStatus } from "../codearts/chat-session.js"
import type { SigningCredential } from "../codearts/signer.js"
import { createLeaseManager, parsePersistedLeases, toPersistedLeases, type PersistedLease } from "./lease.js"

const CREDENTIAL_A: SigningCredential = { accessKeyID: "AK_A", secretAccessKey: "SK_A", securityToken: "ST_A" }
const CREDENTIAL_A_REFRESHED: SigningCredential = { ...CREDENTIAL_A, securityToken: "ST_A2" }
const CREDENTIAL_B: SigningCredential = { accessKeyID: "AK_B", secretAccessKey: "SK_B", securityToken: "ST_B" }
const START = 1_000_000
const DAY = 24 * 60 * 60 * 1000

type Sent = {
  readonly root: string
  readonly status: ChatSessionStatus
  readonly credential: SigningCredential
}

function setup(t: TestContext, loaded: readonly PersistedLease[] = []) {
  t.mock.timers.enable({ apis: ["setInterval"] })
  let clock = START
  let credential: SigningCredential | undefined = CREDENTIAL_A
  let failing: ChatSessionStatus | undefined
  const sent: Sent[] = []
  const saves: PersistedLease[][] = []
  const manager = createLeaseManager({
    send: async (input) => {
      if (failing === input.status) throw new Error(`send ${input.status} failed`)
      sent.push(input)
    },
    resolveCredential: async () => credential,
    load: async () => loaded,
    save: async (entries) => {
      saves.push([...entries])
    },
    now: () => clock,
    intervalMs: 30_000,
  })

  return {
    manager,
    sent,
    saves,
    advance: (ms: number) => {
      clock += ms
    },
    setCredential: (value: SigningCredential | undefined) => {
      credential = value
    },
    fail: (status: ChatSessionStatus | undefined) => {
      failing = status
    },
  }
}

function leaseTest(
  name: string,
  run: (t: TestContext, s: ReturnType<typeof setup>) => Promise<void>,
  loaded: readonly PersistedLease[] = [],
) {
  test(name, async (t) => {
    const s = setup(t, loaded)
    await s.manager.ready()
    await run(t, s)
  })
}

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setImmediate(resolve))
}

leaseTest("busy on creation and idle only after the whole root tree settles", async (_t, s) => {
  await s.manager.ensure("root", CREDENTIAL_A)
  assert.deepEqual(
    s.sent.map((item) => [item.root, item.status]),
    [["root", "busy"]],
  )

  // 生产里根自身的 started 会先于租约建立到达而丢失，只有子会话的 started 会被记录；
  // 子会话结束不能释放仍在执行中的根槽位。
  s.manager.started("root", "child")
  s.manager.terminal("root", "child", START)
  await flush()
  assert.deepEqual(
    s.sent.map((item) => item.status),
    ["busy"],
  )

  s.manager.terminal("root", "root", START)
  await flush()
  assert.deepEqual(
    s.sent.map((item) => item.status),
    ["busy", "idle"],
  )
})

leaseTest("ignores a terminal event that predates the lease", async (_t, s) => {
  await s.manager.ensure("root", CREDENTIAL_A)
  s.manager.started("root", "root")
  s.manager.terminal("root", "root", START - 1)
  await flush()

  assert.deepEqual(
    s.sent.map((item) => item.status),
    ["busy"],
  )
})

leaseTest("refreshes the signing credential on every tick", async (t, s) => {
  await s.manager.ensure("root", CREDENTIAL_A)
  s.setCredential(CREDENTIAL_A_REFRESHED)
  s.advance(30_000)
  t.mock.timers.tick(30_000)
  await flush()

  assert.deepEqual(
    s.sent.map((item) => item.credential.securityToken),
    ["ST_A", "ST_A2"],
  )
})

leaseTest("releases at the 24h lifetime cap", async (t, s) => {
  await s.manager.ensure("root", CREDENTIAL_A)
  s.advance(DAY)
  t.mock.timers.tick(30_000)
  await flush()

  assert.deepEqual(
    s.sent.map((item) => item.status),
    ["busy", "idle"],
  )
})

leaseTest("releases the old account before taking the new one", async (_t, s) => {
  await s.manager.ensure("root", CREDENTIAL_A)
  s.setCredential(CREDENTIAL_B)
  await s.manager.ensure("root", CREDENTIAL_B)

  assert.deepEqual(
    s.sent.map((item) => [item.status, item.credential.accessKeyID]),
    [
      ["busy", "AK_A"],
      ["idle", "AK_A"],
      ["busy", "AK_B"],
    ],
  )
})

leaseTest("coalesces concurrent ensure calls for the same root", async (_t, s) => {
  await Promise.all([s.manager.ensure("root", CREDENTIAL_A), s.manager.ensure("root", CREDENTIAL_A)])

  assert.deepEqual(
    s.sent.map((item) => item.status),
    ["busy"],
  )
})

leaseTest("releaseAll releases every live lease", async (_t, s) => {
  await s.manager.ensure("one", CREDENTIAL_A)
  await s.manager.ensure("two", CREDENTIAL_A)
  await s.manager.releaseAll()

  const idles = s.sent.filter((item) => item.status === "idle").map((item) => item.root)
  assert.deepEqual(idles.sort(), ["one", "two"])
})

leaseTest("reconciles a matching persisted lease on startup", async (_t, s) => {
  assert.deepEqual(
    s.sent.map((item) => [item.root, item.status]),
    [["persisted", "idle"]],
  )
  assert.deepEqual(s.saves.at(-1), [])
}, [{ root: "persisted", akHash: credentialFingerprint(CREDENTIAL_A), createdAt: START }])

leaseTest("keeps a persisted lease for another account", async (_t, s) => {
  assert.deepEqual(s.sent, [])
  assert.deepEqual(s.saves.at(-1), [
    { root: "persisted", akHash: credentialFingerprint(CREDENTIAL_B), createdAt: START },
  ])
}, [{ root: "persisted", akHash: credentialFingerprint(CREDENTIAL_B), createdAt: START }])

leaseTest("drops an expired persisted lease without sending", async (_t, s) => {
  assert.deepEqual(s.sent, [])
  assert.deepEqual(s.saves.at(-1), [])
}, [{ root: "expired", akHash: credentialFingerprint(CREDENTIAL_A), createdAt: START - DAY }])

leaseTest("persists a failed idle and retries it on the next reconcile", async (_t, s) => {
  await s.manager.ensure("root", CREDENTIAL_A)
  s.fail("idle")
  s.manager.terminal("root", "root", START)
  await flush()

  assert.ok(s.saves.some((entries) => entries.some((entry) => entry.root === "root")))

  s.fail(undefined)
  await s.manager.reconcile()
  await flush()

  assert.deepEqual(
    s.sent.filter((item) => item.status === "idle").map((item) => item.root),
    ["root"],
  )
  assert.deepEqual(s.saves.at(-1), [])
})

test("validates the persisted snapshot shape", () => {
  const entry = { root: "ses_root", akHash: "abcdef", createdAt: START }
  assert.deepEqual(parsePersistedLeases(undefined), [])
  assert.deepEqual(parsePersistedLeases({ version: 1, leases: [entry] }), [entry])
  assert.deepEqual(parsePersistedLeases({ version: 2, leases: [entry] }), [])
  assert.deepEqual(parsePersistedLeases({ version: 1, leases: [{ root: "ses_root" }] }), [])
  assert.deepEqual(toPersistedLeases([entry]), { version: 1, leases: [entry] })
})