import assert from "node:assert/strict"
import { test } from "node:test"
import type { WelfareCampaign } from "../codearts/welfare.js"
import type { WelfareListData } from "../rpc.js"
import { welfareDetail, welfarePicks } from "./welfare.js"

function campaign(overrides: Partial<WelfareCampaign> = {}): WelfareCampaign {
  return {
    campaignId: 1,
    title: "每日签到",
    claimable: true,
    description: "签到领积分",
    jumpUrl: "https://example.com/campaign",
    actionText: "立即领取",
    pendingTotalAmount: 0,
    claimActions: [],
    ...overrides,
  }
}

test("expands claim actions into one pick per benefit tier", () => {
  const data: WelfareListData = {
    campaigns: [
      campaign({
        claimActions: [
          { benefitId: "tier-1", benefitText: "第一档", status: "ELIGIBLE", actionText: "领取" },
          // 空文案回落到活动标题，避免出现只有按钮文案的裸行。
          { benefitId: "tier-2", benefitText: "", status: "CLAIMED", actionText: "已领取" },
        ],
      }),
    ],
  }
  const picks = welfarePicks(data)
  assert.equal(picks.length, 2)
  assert.deepEqual(
    picks.map((pick) => [pick.title, pick.benefitId, pick.claimable, pick.description]),
    [
      ["第一档", "tier-1", true, "每日签到"],
      ["每日签到", "tier-2", false, "每日签到"],
    ],
  )
})

test("keeps claimable campaigns and derives the pending amount description", () => {
  const [pick] = welfarePicks({
    campaigns: [campaign({ description: "", pendingTotalAmount: 300, claimable: false })],
  })
  assert.equal(pick?.benefitId, undefined)
  assert.equal(pick?.claimable, false)
  assert.equal(pick?.description, "待发放 300 积分")
})

test("lists every non-empty detail line", () => {
  const [pick] = welfarePicks({ campaigns: [campaign({ description: "", jumpUrl: "" })] })
  assert.equal(welfareDetail(pick!), "立即领取")
})
