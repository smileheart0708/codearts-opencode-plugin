/**
 * CodeArts 登录参数。全部取自官方 CodeArts Agent 桌面端的 huaweicloud.authentication 扩展
 * 与 resources/app/product.json，没有一处需要环境变量或密钥：CodeArts 用的是
 * public client + PKCE + DPoP，客户端不持有 client_secret。
 */
export const oauth = {
  region: "cn-north-4",
  /** 门户授权页。登录成功后门户把浏览器重定向回本机回环地址。 */
  portal: "https://codearts.huaweicloud.com/portal",
  /** 华为云 STS：用授权码或 refresh_token 换临时 AK/SK/SecurityToken。 */
  sts: "https://sts.cn-north-4.myhuaweicloud.com",
  tokenPath: "/v1/oauth2/tokens",
  /**
   * 门户用 product.json 的 urlProtocol 校验 uri_scheme 与 client_id，官方桌面端即 codearts-agent。
   * 换 token 时也必须回放同一个值。
   */
  clientID: "codearts-agent",
  /** 门户按插件标识做灰度与风控，值必须与官方客户端一致。 */
  pluginName: "snap_AIIDE",
  pluginVersion: "5.4.2",
  /**
   * 回调路径由门户硬编码拼接（authorize 只传 port，不传 redirect_uri），
   * 所以这里只能是 /oauth/callback，改了门户就回不到本机。
   */
  redirectPath: "/oauth/callback",
  /** 授权页外观：1 浅色、2 深色、3 高对比。只影响页面，不影响校验。 */
  theme: 2,
  locale: "zh-cn",
  /** 等待用户在浏览器完成登录的上限，需小于 opencode 内部 10 分钟的尝试寿命。 */
  timeoutMs: 5 * 60_000,
} as const
