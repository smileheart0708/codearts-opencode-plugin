import assert from "node:assert/strict"
import { test } from "node:test"
import { ERROR_CODES, Quota, Welfare, fail, ok } from "./rpc.js"

type JsonNode = Record<string, unknown>

function assertEnvelopeSchema(schema: unknown) {
  const root = schema as JsonNode
  assert.equal(root.type, "object")
  const branches = root.oneOf as readonly JsonNode[]
  assert.equal(branches.length, 2)

  const successBranch = branches[0]!
  const failureBranch = branches[1]!

  assert.deepEqual(successBranch.required, ["success", "data", "error"])
  assert.equal(successBranch.additionalProperties, false)
  const successProps = successBranch.properties as JsonNode
  assert.deepEqual(successProps.success, { type: "boolean", const: true })
  assert.deepEqual(successProps.error, { type: "null" })

  assert.deepEqual(failureBranch.required, ["success", "data", "error"])
  assert.equal(failureBranch.additionalProperties, false)
  const failureProps = failureBranch.properties as JsonNode
  assert.deepEqual(failureProps.success, { type: "boolean", const: false })
  assert.deepEqual(failureProps.data, { type: "null" })
  assert.deepEqual(failureProps.error, {
    type: "object",
    properties: {
      code: { type: "string", enum: [...ERROR_CODES] },
      message: { type: "string" },
    },
    required: ["code", "message"],
    additionalProperties: false,
  })
}

test("Quota RPC contract enforces discriminated result envelope on method and event", () => {
  assert.equal(Quota.id, "codearts.quota")
  assertEnvelopeSchema(Quota.methods.get.output)
  assertEnvelopeSchema(Quota.events.updated.schema)
  assert.equal(Quota.methods.get.output, Quota.events.updated.schema)
})

test("Welfare RPC contract enforces discriminated result envelope on list, claim, and event", () => {
  assert.equal(Welfare.id, "codearts.welfare")
  assertEnvelopeSchema(Welfare.methods.list.output)
  assertEnvelopeSchema(Welfare.methods.claim.output)
  assertEnvelopeSchema(Welfare.events.updated.schema)
  assert.equal(Welfare.methods.list.output, Welfare.events.updated.schema)
})

test("ok and fail re-exports match the RPC envelope structure", () => {
  assert.deepEqual(ok({ status: "CONFIRMED", amount: 100 }), {
    success: true,
    data: { status: "CONFIRMED", amount: 100 },
    error: null,
  })
  assert.deepEqual(fail("confirm_failed", "已领取，确认到账失败：确认失败"), {
    success: false,
    data: null,
    error: { code: "confirm_failed", message: "已领取，确认到账失败：确认失败" },
  })
})
