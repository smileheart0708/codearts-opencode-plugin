import { createHash, randomBytes } from "node:crypto"

/** 门户票据 ID：32 字节 hex，单次有效，取代标准 OAuth 的 state 参数。 */
export function createTicketID() {
  return randomBytes(32).toString("hex")
}

export function createPkce() {
  const verifier = randomBytes(32).toString("base64url")
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }
}
