import assert from "node:assert/strict"
import { test } from "node:test"
import { USER_AGENT } from "../constants.js"
import type { SigningCredential } from "./signer.js"
import {
  claimWelfare,
  fetchWelfare,
  idempotentKey,
  parseWelfare,
  readClaimResult,
  welfareHeaders,
  welfareTransportHeaders,
} from "./welfare.js"

const CREDENTIAL: SigningCredential = { accessKeyID: "ak", secretAccessKey: "sk", securityToken: "st" }

/** 取自真实响应（脱敏：只留结构，去掉 userId / 服务端时间戳）。 */
const DELIVERY = {
  code: 0,
  message: "ok",
  data: {
    channel: "IDE",
    items: [
      {
        campaignId: 34,
        title: "每日签到领100积分",
        type: "USER_LOGIN",
        benefitAmount: 100,
        benefitUnit: "CREDIT",
        displayConfig:
          '{"title":"每日签到领100积分","claimButtonText":{"ELIGIBLE":"每日领取","CLAIMED":"今日已领","CONFIRMED":"今日已领","CONSUMED":"今日已领","ENTRY":"立即登录"}}',
        claimable: true,
        extra: { endTime: "2026-12-31T15:59:59Z", triggerMode: "MANUAL_CLAIM" },
        description: null,
        status: "ELIGIBLE",
        pendingCount: 1,
        pendingTotalAmount: 100,
        access: null,
        unread: false,
        claimActions: null,
      },
      {
        campaignId: 39,
        title: "2026年学生专属福利",
        type: "STUDENT_CERTIFIED",
        benefitAmount: 5000,
        benefitUnit: "CREDIT",
        displayConfig:
          '{"description":"在校大学生每月可领取 5000 积分","jumpUrl":"https://account.huaweicloud.com/usercenter/","claimButtonText":{"CONFIRMED":"已到账","ENTRY":"立即认证"}}',
        claimable: false,
        extra: { endTime: "2026-12-31T15:59:59Z" },
        description: null,
        status: "CONFIRMED",
        pendingTotalAmount: 0,
        unread: true,
        claimActions: null,
      },
    ],
    endedCampaigns: null,
  },
}

test("ops headers copy the official Nx() business set", () => {
  const headers = welfareHeaders()
  assert.deepEqual(Object.keys(headers).sort(), [
    "Agent-Type",
    "Content-Type",
    "X-Language",
    "x-auth-token",
    "x-snap-traceid",
  ])
  assert.equal(headers["Agent-Type"], "PromptCenter")
  assert.equal(headers["x-auth-token"], "")
  assert.match(headers["x-snap-traceid"], /^[0-9a-f]{32}$/)
})

test("transport headers carry the SDK user agent and stay out of the signature", () => {
  assert.deepEqual(welfareTransportHeaders(), {
    "User-Agent": USER_AGENT,
    Accept: "application/json, text/plain, */*",
  })
})

test("parses the real delivery payload into campaigns", () => {
  const campaigns = parseWelfare(DELIVERY)
  assert.equal(campaigns.length, 2)

  const daily = campaigns[0]
  assert.deepEqual(daily, {
    campaignId: 34,
    title: "每日签到领100积分",
    claimable: true,
    description: "",
    jumpUrl: "",
    actionText: "每日领取",
    pendingTotalAmount: 100,
    claimActions: [],
  })

  const student = campaigns[1]
  assert.equal(student.claimable, false)
  assert.equal(student.actionText, "已到账")
  // description 为空时回退到 displayConfig 里的文案。
  assert.equal(student.description, "在校大学生每月可领取 5000 积分")
  assert.equal(student.jumpUrl, "https://account.huaweicloud.com/usercenter/")
})

test("an unparsable displayConfig falls back to the localized status label", () => {
  const campaigns = parseWelfare({
    code: 0,
    data: { items: [{ campaignId: 7, title: "活动", status: "CLAIMED", displayConfig: "not json" }] },
  })
  // 官方 Ar() 缺失自定义文案时回退 i18n，不能把 CLAIMED 原样透给用户。
  assert.equal(campaigns[0]?.actionText, "已领取")
  assert.equal(campaigns[0]?.description, "")
  assert.equal(campaigns[0]?.claimActions.length, 0)
})

test("each claim action takes the label of its own status", () => {
  const campaigns = parseWelfare({
    code: 0,
    data: {
      items: [
        {
          campaignId: 9,
          title: "分档活动",
          status: "ELIGIBLE",
          displayConfig: '{"claimButtonText":{"ELIGIBLE":"每日领取","CONSUMED":"今日已领"}}',
          claimActions: [
            { benefitId: 11, benefitText: "第一档", status: "CONSUMED" },
            { benefitId: "abc", benefitText: "第二档", status: "ELIGIBLE" },
            { benefitId: 13, benefitText: "第三档", status: "CONFIRMED" },
            { benefitId: 14, benefitText: "第四档", status: "NEW_STATUS" },
          ],
        },
      ],
    },
  })
  assert.deepEqual(campaigns[0]?.claimActions, [
    // 数字 benefitId 必须转成字符串，否则 claim 入参在 RPC schema 处会被拒。
    { benefitId: "11", benefitText: "第一档", status: "CONSUMED", actionText: "今日已领" },
    { benefitId: "abc", benefitText: "第二档", status: "ELIGIBLE", actionText: "每日领取" },
    { benefitId: "13", benefitText: "第三档", status: "CONFIRMED", actionText: "已领取" },
    // 未知状态原样透传，便于发现服务端新增档位状态。
    { benefitId: "14", benefitText: "第四档", status: "NEW_STATUS", actionText: "NEW_STATUS" },
  ])

  const bare = parseWelfare({
    code: 0,
    data: {
      items: [
        {
          campaignId: 10,
          title: "无文案活动",
          status: null,
          claimActions: [{ benefitId: 1, benefitText: "档位", status: "ELIGIBLE" }],
        },
      ],
    },
  })
  // status=null 时官方按钮是 ENTRY；没有自定义文案时沿用「未参与」。
  assert.equal(bare[0]?.actionText, "未参与")
  assert.equal(bare[0]?.claimActions[0]?.actionText, "立即领取")
})

test("a business error code fails the list request with the server message", () => {
  assert.throws(
    () => parseWelfare({ code: 40001, message: "尚未到达权益刷新时间，暂时无法领取", data: null }),
    /尚未到达权益刷新时间/,
  )
})

test("claim/confirm results are read from the business code", () => {
  assert.deepEqual(
    readClaimResult({
      code: 0,
      message: "ok",
      data: { campaignId: 34, status: "CONFIRMED", totalAmount: 100 },
    }),
    { success: true, data: { status: "CONFIRMED", amount: 100 }, error: null },
  )
  assert.deepEqual(readClaimResult({ code: 40001, message: "已领取过", data: null }), {
    success: false,
    data: null,
    error: { code: "rejected", message: "已领取过" },
  })
  assert.deepEqual(readClaimResult("invalid"), {
    success: false,
    data: null,
    error: { code: "invalid_response", message: "CodeArts 福利响应格式不正确" },
  })
})

test("idempotent key follows the official claim_<campaign>_<benefit|all>_<ts> shape", () => {
  assert.match(idempotentKey({ campaignId: 34 }), /^claim_34_all_\d{13}$/)
  assert.match(idempotentKey({ campaignId: 34, benefitId: "rank-1" }), /^claim_34_rank-1_\d{13}$/)
})

test("fetchWelfare requests the IDE channel with signed business headers only", async () => {
  let seen: { url: URL; headers: Record<string, string> } | undefined
  const restore = stubFetch((url, init) => {
    seen = { url, headers: (init?.headers ?? {}) as Record<string, string> }
    return jsonResponse(DELIVERY)
  })
  try {
    const campaigns = await fetchWelfare(CREDENTIAL)
    assert.equal(campaigns.length, 2)
    assert.equal(seen?.url.pathname, "/v1/ops/delivery")
    assert.equal(seen?.url.searchParams.get("channel"), "IDE")
    const signed = seen?.headers.authorization?.match(/SignedHeaders=([^,]+)/)?.[1]?.split(";") ?? []
    assert.deepEqual(signed.sort(), [
      "agent-type",
      "content-type",
      "host",
      "x-auth-token",
      "x-language",
      "x-sdk-date",
      "x-security-token",
      "x-snap-traceid",
    ])
    assert.equal(seen?.headers["User-Agent"], USER_AGENT)
  } finally {
    restore()
  }
})

test("claimWelfare claims then confirms with the official bodies", async () => {
  const calls: { path: string; body: unknown }[] = []
  const restore = stubFetch((url, init) => {
    const raw = init?.body
    const body = raw === undefined ? undefined : JSON.parse(new TextDecoder().decode(raw as Uint8Array))
    calls.push({ path: url.pathname, body })
    if (url.pathname.endsWith("/claim")) {
      return jsonResponse({ code: 0, message: "ok", data: { campaignId: 34, status: "CLAIMED", totalAmount: 100 } })
    }
    // confirm 返回的是该活动最早一笔待确认记录，金额是历史累计值，不能当本次领取金额用。
    return jsonResponse({ code: 0, message: "ok", data: { campaignId: 34, status: "CONFIRMED", totalAmount: 1100 } })
  })
  try {
    const result = await claimWelfare(CREDENTIAL, { campaignId: 34 })
    assert.deepEqual(result, { success: true, data: { status: "CONFIRMED", amount: 100 }, error: null })
    assert.deepEqual(
      calls.map((call) => call.path),
      ["/v1/ops/claim", "/v1/ops/confirm"],
    )
    const claim = calls[0]?.body as Record<string, unknown>
    assert.deepEqual(Object.keys(claim), ["campaignId", "idempotentKey", "channel"])
    assert.equal(claim.channel, "IDE")
    assert.match(String(claim.idempotentKey), /^claim_34_all_\d{13}$/)
    assert.deepEqual(calls[1]?.body, { campaignId: 34 })
  } finally {
    restore()
  }
})

test("a rejected claim never reaches confirm", async () => {
  const paths: string[] = []
  const restore = stubFetch((url) => {
    paths.push(url.pathname)
    return jsonResponse({ code: 40001, message: "尚未到达权益刷新时间，暂时无法领取", data: null })
  })
  try {
    const result = await claimWelfare(CREDENTIAL, { campaignId: 34 })
    assert.deepEqual(result, {
      success: false,
      data: null,
      error: { code: "rejected", message: "尚未到达权益刷新时间，暂时无法领取" },
    })
    assert.deepEqual(paths, ["/v1/ops/claim"])
  } finally {
    restore()
  }
})

test("a failed confirm reports the benefit as claimed, not as a failed claim", async () => {
  const restore = stubFetch((url) => {
    if (url.pathname.endsWith("/claim")) {
      return jsonResponse({ code: 0, message: "ok", data: { status: "CLAIMED", totalAmount: 100 } })
    }
    return jsonResponse({ code: 50001, message: "确认失败", data: null })
  })
  try {
    const result = await claimWelfare(CREDENTIAL, { campaignId: 34 })
    assert.deepEqual(result, {
      success: false,
      data: null,
      error: { code: "confirm_failed", message: "已领取，确认到账失败：确认失败" },
    })
  } finally {
    restore()
  }
})

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } })
}

function stubFetch(handler: (url: URL, init?: RequestInit) => Response): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(String(input)), init)) as unknown as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}
