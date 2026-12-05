import type { WelfareListData } from "../rpc.js"

/**
 * TUI 侧的福利视图模型：与 `src/codearts/welfare.ts` 的协议解析分层——
 * 那边只负责把上游响应解析成 `WelfareCampaign`，这里负责把活动展开成「用户可操作的一行」。
 */
export type WelfarePick = {
  readonly campaignId: number
  readonly benefitId?: string
  readonly title: string
  readonly description: string
  readonly jumpUrl: string
  /** 服务端按该活动/档位自身状态算好的按钮文案，标题与状态行直接复用。 */
  readonly actionText: string
  readonly claimable: boolean
}

/**
 * 官方面板是「活动 + 每档权益一行」的平铺列表，已领取/已到账的也保留，
 * 只是按钮变成不可点；这里同样全量展示，不做过滤。
 */
export function welfarePicks(data: WelfareListData): readonly WelfarePick[] {
  const picks: WelfarePick[] = []
  for (const campaign of data.campaigns) {
    if (campaign.claimActions.length > 0) {
      for (const action of campaign.claimActions) {
        picks.push({
          campaignId: campaign.campaignId,
          benefitId: action.benefitId,
          title: action.benefitText === "" ? campaign.title : action.benefitText,
          description: campaign.title,
          jumpUrl: campaign.jumpUrl,
          actionText: action.actionText,
          claimable: action.status === "ELIGIBLE",
        })
      }
      continue
    }
    picks.push({
      campaignId: campaign.campaignId,
      title: campaign.title,
      description:
        campaign.description === "" && campaign.pendingTotalAmount > 0
          ? `待发放 ${campaign.pendingTotalAmount} 积分`
          : campaign.description,
      jumpUrl: campaign.jumpUrl,
      actionText: campaign.actionText,
      claimable: campaign.claimable,
    })
  }
  return picks
}

/** 不可领取项的详情：只罗列有内容的行，避免在弹窗里留下空行。 */
export function welfareDetail(pick: WelfarePick): string {
  return [pick.actionText, pick.description, pick.jumpUrl].filter((line) => line !== "").join("\n")
}
