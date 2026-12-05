import { randomUUID } from "node:crypto"
import { APP_ID, LANGUAGE } from "../constants.js"
import type { SigningCredential } from "./signer.js"

/**
 * 参与签名的业务头；签名之后不能再增删。
 * 商业版 HC 路径不把 security token 放进 x-auth-token，只通过 X-Security-token 传递。
 */
export function codeArtsHeaders(credential: SigningCredential, traceID = randomUUID().replaceAll("-", "")) {
  return {
    "x-auth-token": "",
    "app-id": APP_ID,
    "is_confidential": "false",
    "x-snap-traceid": traceID,
    "x-language": LANGUAGE,
    "x-security-token": credential.securityToken,
  }
}