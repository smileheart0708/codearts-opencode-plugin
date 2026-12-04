import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import type { KeyObject } from "node:crypto"

/** 门户只接受 ES256 的 DPoP proof，且 refresh_token 绑定签发时的这把 P-256 密钥。 */
const CURVE = "P-256"
const ALG = "ES256"
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

export type DPoPKey = {
  privateKey: KeyObject
  /** 公钥 JWK，原样嵌入 proof 头部。 */
  publicKey: Record<string, string>
  /** 可持久化的私钥 JWK；刷新时必须原样回放，否则 STS 拒绝。 */
  privateJWK: Record<string, string>
}

export function createDPoPKey(): DPoPKey {
  return fromPrivateKey(generateKeyPairSync("ec", { namedCurve: CURVE }).privateKey)
}

/** 从 metadata 里恢复上次登录用的密钥；拿不到合法 JWK 时返回 undefined。 */
export function restoreDPoPKey(value: unknown): DPoPKey | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const jwk = value as Record<string, unknown>
  const [kty, crv, x, y, d] = [jwk.kty, jwk.crv, jwk.x, jwk.y, jwk.d]
  if (kty !== "EC" || crv !== CURVE) return undefined
  if (typeof x !== "string" || typeof y !== "string" || typeof d !== "string") return undefined
  try {
    return fromPrivateKey(createPrivateKey({ key: { kty: "EC", crv: CURVE, x, y, d }, format: "jwk" }))
  } catch {
    return undefined
  }
}

/** htu 必须与随后请求的 URL 逐字符一致，否则 STS 判 proof 无效。 */
export function signDPoPProof(key: DPoPKey, method: string, url: string): string {
  const header = { alg: ALG, typ: "dpop+jwt", jwk: key.publicKey }
  const payload = {
    htm: method,
    htu: url,
    iat: Math.floor(Date.now() / 1000),
    jti: randomBytes(32).toString("hex"),
  }
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
  const signature = sign("sha256", Buffer.from(signingInput), { key: key.privateKey, dsaEncoding: "ieee-p1363" })
  return `${signingInput}.${base64url(normalizeLowS(signature))}`
}

function fromPrivateKey(privateKey: KeyObject): DPoPKey {
  const secret = privateKey.export({ format: "jwk" })
  const publicKey = createPublicKey(privateKey).export({ format: "jwk" })
  const { kty, crv, x, y } = publicKey
  const d = secret.d
  if (!kty || !crv || !x || !y || !d) throw new Error("无法导出 P-256 密钥")
  return { privateKey, publicKey: { kty, crv, x, y }, privateJWK: { kty, crv, x, y, d } }
}

function base64url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url")
}

/** jose 产出低 S 签名，STS 对高 S 更挑剔；P-256 曲线阶固定，归一化没有额外依赖。 */
function normalizeLowS(signature: Buffer) {
  const s = BigInt(`0x${signature.subarray(32).toString("hex")}`)
  if (s <= P256_ORDER / 2n) return signature
  const bytes = Buffer.from((P256_ORDER - s).toString(16).padStart(64, "0"), "hex")
  return Buffer.concat([signature.subarray(0, 32), bytes])
}
