export const INTEGRATION_ID = "codearts"
export const PROVIDER_ID = "codearts"
export const OAUTH_METHOD_ID = "browser"
export const DISPLAY_NAME = "CodeArts"

// snap-access 只实现了 cn-north-4。镜像的是 CodeArts Agent 26.11.400 的
// commercialVersionDomain.newFramework.productDomain，客户端升级时同步这组值。
const REGION = "cn-north-4"
export const API_BASE_URL = `https://snap-access.${REGION}.myhuaweicloud.com`
export const CHAT_BASE_URL = `${API_BASE_URL}/api/v2`

export const APP_ID = "CodeAgent3.0"
export const LANGUAGE = "zh-cn"

// 运行时请求头。登录用的是另一组身份（oauth/config.ts 的 snap_AIIDE），两组不能混用。
export const IDE_NAME = "CodeArts Agent"
export const IDE_VERSION = "26.11.400"
export const PLUGIN_NAME = "snap_vscode"
export const PLUGIN_VERSION = "26.11.400"
export const SUPPORTED_CLIENT = "VSCODE_H"

// 官方走华为云 SDK 的 HttpClient，客户端级默认头里固定这个 UA：`DevKit-VSCode:<扩展 id>|<displayName>:D1`。
// 它由传输层补，不参与签名；缺了会被识别成非官方客户端流量。
export const USER_AGENT = "DevKit-VSCode:huaweicloud.codearts-snap|CodeArts Agent:D1"

// 与 @opencode/ai/providers/openai-compatible 的 chat 路径 /chat/completions 拼接。
export const PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible"