import assert from "node:assert/strict"
import { test } from "node:test"
import { createRootResolver } from "./root.js"

function resolverFor(sessions: Record<string, string | undefined>) {
  const calls: string[] = []
  const resolver = createRootResolver<string>(async (sessionID) => {
    calls.push(sessionID)
    return { parentID: sessions[sessionID] }
  })
  return { resolver, calls }
}

test("walks nested parent ids up to the top-level session", async () => {
  const { resolver, calls } = resolverFor({
    child: "parent",
    parent: "root",
    root: undefined,
  })

  assert.equal(await resolver.resolve("child"), "root")
  assert.deepEqual(calls, ["child", "parent", "root"])
  assert.equal(await resolver.resolve("child"), "root")
  assert.deepEqual(calls, ["child", "parent", "root"])
})

test("treats a forked session as its own root", async () => {
  const { resolver } = resolverFor({ fork: undefined })
  assert.equal(await resolver.resolve("fork"), "fork")
})

test("falls back to the current session when the parent cannot be read", async () => {
  const resolver = createRootResolver<string>(async (sessionID) => {
    if (sessionID === "child") return { parentID: "missing" }
    throw new Error("not found")
  })

  assert.equal(await resolver.resolve("child"), "missing")
})

test("does not cache a root derived from a failed parent lookup", async () => {
  let failing = true
  const resolver = createRootResolver<string>(async (sessionID) => {
    if (sessionID === "parent" && failing) throw new Error("transient")
    if (sessionID === "child") return { parentID: "parent" }
    if (sessionID === "parent") return { parentID: "root" }
    return { parentID: undefined }
  })

  // 首次 parent 查询失败时退回当前会话，但不能把错误结果写进缓存。
  assert.equal(await resolver.resolve("child"), "parent")
  failing = false
  // 恢复后应重新解析到真正的根。
  assert.equal(await resolver.resolve("child"), "root")
})

test("stops a parent chain cycle", async () => {
  const { resolver } = resolverFor({ a: "b", b: "a" })
  assert.equal(await resolver.resolve("a"), "a")
})

test("forgets a cached session on deletion", async () => {
  const { resolver, calls } = resolverFor({ child: "root", root: undefined })

  assert.equal(await resolver.resolve("child"), "root")
  resolver.forget("root")
  assert.equal(await resolver.resolve("root"), "root")
  assert.deepEqual(calls, ["child", "root", "root"])
})