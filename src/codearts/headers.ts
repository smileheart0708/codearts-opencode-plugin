import { randomUUID } from "node:crypto"
import { APP_ID, LANGUAGE } from "../constants.js"
import type { SigningCredential } from "./signer.js"

/** 参与签名的业务头；签名之后不能再增删。 */
export function codeArtsHeaders(credential: SigningCredential): Record<string, string> {
  return {
    "x-auth-token": credential.securityToken,
    "app-id": APP_ID,
    "is_confidential": "false",
    "x-snap-traceid": randomUUID().replaceAll("-", ""),
    "x-language": LANGUAGE,
    "x-security-token": credential.securityToken,
  }
}