import assert from "node:assert/strict"
import { test } from "node:test"
import { decodeAccess, encodeAccess } from "./credentials.js"

const CREDENTIALS = {
  accessKeyID: "HSTAK",
  secretAccessKey: "SECRET",
  securityToken: "TOKEN",
}

test("access round-trips the STS credential triple", () => {
  const encoded = encodeAccess(CREDENTIALS, 1_800_000_000_000)
  assert.equal(encoded.startsWith("codearts-sts-v1."), true)
  assert.deepEqual(decodeAccess(encoded), CREDENTIALS)
})

test("access rejects a foreign prefix", () => {
  assert.throws(() => decodeAccess("sk-abc"), /STS 前缀/)
})

test("access rejects a payload without the triple", () => {
  const encoded = `codearts-sts-v1.${Buffer.from(JSON.stringify({ ak: "a" })).toString("base64url")}`
  assert.throws(() => decodeAccess(encoded), /AK\/SK/)
})