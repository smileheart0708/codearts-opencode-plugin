import { credentialFingerprint, type ChatSessionStatus } from "../codearts/chat-session.js"
import type { SigningCredential } from "../codearts/signer.js"

export type PersistedLease = {
  readonly root: string
  readonly akHash: string
  readonly createdAt: number
}

export type LeaseManagerOptions = {
  readonly send: (input: {
    readonly root: string
    readonly status: ChatSessionStatus
    readonly credential: SigningCredential
  }) => Promise<void>
  readonly resolveCredential: () => Promise<SigningCredential | undefined>
  readonly load: () => Promise<readonly PersistedLease[]>
  readonly save: (leases: readonly PersistedLease[]) => Promise<void>
  readonly now?: () => number
  readonly intervalMs?: number
  readonly maxLifetimeMs?: number
}

type Lease = {
  readonly root: string
  readonly akHash: string
  readonly createdAt: number
  readonly active: Set<string>
  readonly timer: ReturnType<typeof setInterval>
  credential: SigningCredential
  closed: boolean
}

const STORAGE_VERSION = 1
const DEFAULT_INTERVAL_MS = 30_000
const DEFAULT_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000

/** 持久化数据来自本地存储，按外部输入收窄。 */
export function parsePersistedLeases(value: unknown): readonly PersistedLease[] {
  if (!isRecord(value) || value.version !== STORAGE_VERSION || !Array.isArray(value.leases)) return []
  return value.leases.flatMap((item) => {
    if (!isRecord(item)) return []
    const root = item.root
    const akHash = item.akHash
    const createdAt = item.createdAt
    if (typeof root !== "string" || root === "" || typeof akHash !== "string" || akHash === "") return []
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return []
    return [{ root, akHash, createdAt }]
  })
}

export function toPersistedLeases(leases: readonly PersistedLease[]) {
  return {
    version: STORAGE_VERSION,
    leases: leases.map((lease) => ({
      root: lease.root,
      akHash: lease.akHash,
      createdAt: lease.createdAt,
    })),
  }
}

export function createLeaseManager(options: LeaseManagerOptions) {
  const now = options.now ?? Date.now
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const maxLifetimeMs = options.maxLifetimeMs ?? DEFAULT_MAX_LIFETIME_MS
  const leases = new Map<string, Lease>()
  /** 已经从内存租约里移除、但 idle 还没成功送达的条目；留着用于重启后重试。 */
  const releasing = new Map<string, PersistedLease>()
  const sendQueues = new Map<string, Promise<void>>()
  const ensureQueues = new Map<string, Promise<void>>()
  let writes: Promise<void> = Promise.resolve()
  let reconciling: Promise<void> = Promise.resolve()
  let ready: Promise<void> = Promise.resolve()

  /** 同一根会话的 busy/idle 必须按入队顺序到达服务端，否则新租约的 busy 可能被旧 idle 覆盖。 */
  const enqueue = (root: string, task: () => Promise<void>) => {
    const previous = sendQueues.get(root) ?? Promise.resolve()
    const next = previous.then(task, task)
    sendQueues.set(root, next.catch(() => undefined))
    return next
  }

  const snapshot = (): PersistedLease[] => [
    ...[...leases.values()].map(toEntry),
    ...releasing.values(),
  ]

  const persist = () => {
    const entries = snapshot()
    writes = writes.then(() => options.save(entries)).catch(() => undefined)
    return writes
  }

  const sendIdle = async (lease: Lease) => {
    const current = await options.resolveCredential().catch(() => undefined)
    const matched = current !== undefined && credentialFingerprint(current) === lease.akHash
    if (matched) lease.credential = current
    await options.send({ root: lease.root, status: "idle", credential: lease.credential })
  }

  const release = (root: string) => {
    const lease = leases.get(root)
    if (!lease) return
    leases.delete(root)
    lease.closed = true
    clearInterval(lease.timer)
    // 先落盘再发 idle：进程在发送途中退出时，下次启动还能补发。
    releasing.set(root, toEntry(lease))
    void persist()
    void enqueue(root, () => sendIdle(lease))
      .then(() => {
        releasing.delete(root)
        void persist()
      })
      .catch(() => undefined)
  }

  const tick = async (root: string) => {
    const lease = leases.get(root)
    if (!lease || lease.closed) return
    if (now() - lease.createdAt >= maxLifetimeMs) {
      release(root)
      return
    }

    const current = await options.resolveCredential().catch(() => undefined)
    if (current !== undefined && credentialFingerprint(current) !== lease.akHash) {
      release(root)
      return
    }
    if (current !== undefined) lease.credential = current
    await options.send({ root, status: "busy", credential: lease.credential })
  }

  const started = (root: string, sessionID: string) => {
    leases.get(root)?.active.add(sessionID)
  }

  const terminal = (root: string, sessionID: string, eventCreatedAt: number) => {
    const lease = leases.get(root)
    if (!lease || lease.closed) return
    // 事件流积压时，旧执行的终态可能在租约建立后才送达。
    if (eventCreatedAt < lease.createdAt) return
    lease.active.delete(sessionID)
    if (lease.active.size === 0) release(root)
  }

  const create = (root: string, credential: SigningCredential) => {
    const lease: Lease = {
      root,
      akHash: credentialFingerprint(credential),
      createdAt: now(),
      // 租约由根的 primary 请求建立，根自身的 session.execution.started 可能先于该请求到达而未被记录。
      // 这里把根计入 active，保证只有根的终态才清空整棵树；否则子会话的终态会提前触发 idle。
      active: new Set([root]),
      timer: setInterval(() => {
        void enqueue(root, () => tick(root)).catch(() => undefined)
      }, intervalMs),
      credential,
      closed: false,
    }
    leases.set(root, lease)
    releasing.delete(root)
    void persist()
    return lease
  }

  const ensureNow = async (root: string, credential: SigningCredential) => {
    await ready
    const existing = leases.get(root)
    if (existing && !existing.closed) {
      if (existing.akHash === credentialFingerprint(credential)) {
        existing.credential = credential
        return
      }
      // 同一根会话换了账号：先释放旧账号的槽位，busy 会排在 idle 之后发出。
      release(root)
    }

    create(root, credential)
    await enqueue(root, () => options.send({ root, status: "busy", credential }))
  }

  const ensure = (root: string, credential: SigningCredential) => {
    const previous = ensureQueues.get(root) ?? Promise.resolve()
    const next = previous.then(
      () => ensureNow(root, credential),
      () => ensureNow(root, credential),
    )
    ensureQueues.set(root, next.catch(() => undefined))
    return next
  }

  const reconcile = () => {
    const run = async () => {
      // 读失败时不要写回：否则一次存储抖动就会把待补发的租约抹掉。
      const entries = await options.load().catch(() => undefined)
      if (entries === undefined) return
      const handled = new Set(releasing.keys())
      let credential: SigningCredential | undefined
      const resolve = async () => {
        credential ??= await options.resolveCredential().catch(() => undefined)
        return credential
      }

      // 先重试上次没送达的 idle，成功就从 releasing 和存储里一起清掉。
      for (const [root, entry] of [...releasing]) {
        const current = await resolve()
        if (current === undefined || credentialFingerprint(current) !== entry.akHash) continue
        try {
          await enqueue(root, () => options.send({ root, status: "idle", credential: current }))
          releasing.delete(root)
        } catch {
          // 留在 releasing，下一次凭证事件或重启再试。
        }
      }

      const keep: PersistedLease[] = []
      for (const entry of entries) {
        if (handled.has(entry.root) || leases.has(entry.root) || releasing.has(entry.root)) continue
        if (now() - entry.createdAt >= maxLifetimeMs) continue

        const current = await resolve()
        if (current === undefined || credentialFingerprint(current) !== entry.akHash) {
          keep.push(entry)
          continue
        }

        try {
          await enqueue(entry.root, () => options.send({ root: entry.root, status: "idle", credential: current }))
        } catch {
          keep.push(entry)
        }
      }

      // 保留没释放成功的条目；活跃租约放在最后，同一 root 以当前租约为准。
      const merged = new Map<string, PersistedLease>()
      for (const entry of keep) merged.set(entry.root, entry)
      for (const entry of snapshot()) merged.set(entry.root, entry)
      const value = [...merged.values()]
      writes = writes.then(() => options.save(value)).catch(() => undefined)
      await writes
    }

    const next = reconciling.then(run, run)
    reconciling = next.catch(() => undefined)
    return next
  }

  const releaseAll = async () => {
    const roots = [...leases.keys()]
    for (const root of roots) release(root)
    await Promise.allSettled(roots.map((root) => sendQueues.get(root) ?? Promise.resolve()))
    await persist()
  }

  ready = reconcile().catch(() => undefined)

  return {
    ready: () => ready,
    ensure,
    started,
    terminal,
    reconcile,
    releaseAll,
  }
}

function toEntry(lease: Lease): PersistedLease {
  return { root: lease.root, akHash: lease.akHash, createdAt: lease.createdAt }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}