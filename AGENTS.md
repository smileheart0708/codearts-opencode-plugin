# AGENTS.md

本文件是面向 AI 编码代理的仓库开发规范。仓库是公开仓库，提交前必须确认不包含私有信息。本文件优先于 `.local/` 下的任何说明或 `AGENTS.md`；后者属于本机参考材料，不是项目的一部分。

## 1. 项目概况

- OpenCode V2 插件，为 CodeArts 提供 provider、OAuth 登录、模型目录、请求签名、会话心跳和 TUI 积分面板。
- 纯 ESM TypeScript，无构建步骤：`package.json` 的 `exports` 直接指向 `src/*.ts` / `src/*.tsx`，由 OpenCode 运行时加载。不要引入 `dist/`，也不要把导出改成编译产物。
- 服务端使用 Promise 插件 API（`@opencode/plugin`），TUI 使用 `@opencode/plugin/tui`，RPC 契约使用 `@opencode/plugin/rpc`。不要混用 Effect API。
- `@opencode/plugin` 固定为 `2.4.4`。新增依赖必须与目标 OpenCode 版本兼容，并在回复中说明理由。

## 2. 环境与命令

- 包管理器：pnpm `12.26.0`（见 `packageManager` 字段）。
- 安装依赖：`pnpm install`
- 类型检查：`pnpm typecheck`
- 全部测试：`pnpm test`
- 单文件测试：`pnpm exec tsx --test src/codearts/quota.test.ts`
- 单用例测试：`pnpm exec tsx --test --test-name-pattern "parses a credit package snapshot" "src/**/*.test.ts"`
- 完成前按 `typecheck -> test` 顺序执行。仓库没有 lint、format 或 CI 脚本，不要臆造或新增工具链。
- TypeScript 7.x 是刻意选择。`bun-ffi-structs` 的 peer 警告已由 `pnpm-workspace.yaml` 放行；不要为消除警告把 TypeScript 降到 5.x。

## 3. 入口与目录职责

- `src/index.ts`：服务端插件入口。`setup` 注册 integration/provider/RPC、恢复目录快照、启动后台刷新和会话心跳钩子；返回的 cleanup 负责释放全部资源。
- `src/tui.tsx`：TUI 插件入口，渲染积分侧栏并注册唯一的 `/codearts` 命令；命令只负责打开面板，业务编排在 `src/tui/`。
- `src/tui/`：面板层。`panel.ts` 负责「打开面板 → 分发选中项」，`sections.ts` 是分区注册表（只读快照、产出展示行），`welfare.ts` 是福利视图模型，`format.ts` 是纯展示格式化。
- `src/result.ts`、`src/rpc.ts`：统一 `{ success, data, error }` 结果原语、受控错误码，以及服务端与 TUI 共享的 RPC 契约和 schema。
- `src/provider.ts`、`src/models.ts`、`src/constants.ts`：provider/model 声明，以及与官方客户端对齐的固定常量。
- `src/oauth/`：PKCE + DPoP 浏览器登录、回环回调、STS 令牌交换与刷新。
- `src/credentials.ts`：在 opencode 的单个 `access` 字符串与 STS 三元组之间编解码。
- `src/codearts/`：签名 HTTP、模型目录、思考档位、积分、限时福利（ops）、会话心跳。
- `src/hooks/`：请求前钩子（根会话头、租约、签名）；`src/session/`：会话根解析与租约状态机。
- 测试与实现同目录，命名 `*.test.ts`。

## 4. 必须遵守的约束

### 4.1 加载与生命周期

- `package.json` 的 `.`、`./tui`、`./rpc` 是 OpenCode 解析插件入口的约定；不要改名、删除或改成构建产物。
- `setup` 会阻塞首次模型请求。不得在 `setup` 中做目录网络请求或长时间等待；首次只注册本地快照，网络刷新放到后台，失败时保留快照。
- 所有在 `setup` 中注册的资源（RPC、事件订阅、定时器、会话钩子、回调端口）必须在 cleanup 中释放。

### 4.2 凭证与签名

- opencode 只把 `Credential.OAuth.access` 交给 provider，metadata 不进入请求。STS 的 AK/SK/SecurityToken 因此编码在以 `codearts-sts-v1.` 开头的 access 中；改变格式必须同时迁移已有凭证。
- 上游请求使用 SDK-HMAC-SHA256。签名覆盖待发送的业务头和请求体字节；业务头（如 `user-session-id`）必须在签名前写入，签名后不得再增删头或修改 body。
- `src/hooks/chat.ts` 用 CodeArts 签名头替换 opencode 注入的 Bearer。不要绕过该钩子直接请求上游。
- DPoP 私钥、code verifier、refresh token 只存于 credential 存储；日志、错误信息和测试夹具都不得包含真实凭证或令牌。
- `INTEGRATION_ID`、`PROVIDER_ID`、`OAUTH_METHOD_ID` 以及存储键前缀（`codearts/catalog/`、`codearts/heartbeat/`）已经和已保存的数据绑定；修改时必须提供迁移。

### 4.3 OAuth

- 回调路径固定为 `/oauth/callback`，门户会硬编码拼接；不要改成可配置路径。
- 门户不返回 `state`，每次授权尝试通过独占随机回环端口确定回调归属。不要按标准 OAuth 额外添加 `state` 校验或固定端口。
- DPoP proof 的 `htu` 必须与随后请求的 URL 完全一致；refresh token 绑定登录时的 P-256 私钥，不能重新生成密钥后复用旧 refresh token。

### 4.4 目录与模型

- 目录请求失败、凭据解析失败或返回空列表时，保留上一份快照；不要让一次网络抖动清空已登录用户的模型。
- 思考档位只有在响应覆盖全部模型时才视为完整；部分或空响应必须用快照回填，不能清空已有档位。
- 思考档位接口中的模型 id 统一小写匹配；未知档位原样透传，不要丢弃。
- 服务端缺失的上下文或输出限制写 0，不编造窗口大小；`reasoningEffort` 是核心识别的 variant 键，不能改名。
- `src/provider.ts` 的 `reasoningField`、`maxTokensField`、`tool_stream` 是 CodeArts 协议要求，不要按其他 provider 的习惯修改。
- `src/constants.ts` 中的客户端身份和版本常量镜像官方桌面端；不要随意升级或伪造。

### 4.5 会话心跳与租约

- 租约按根会话维护：沿 `parentID` 找顶层会话，fork 出来的会话是新根；父会话查询失败时退回当前会话，并且不要缓存失败结果。
- 同一根会话的 busy/idle 必须按序发送；根执行全部结束才发 idle。事件流断开时不得发 idle，避免释放仍在使用的上游槽位；重连后靠 tick 续租。
- 租约持久化按账号指纹匹配；24 小时上限强制释放。修改状态机必须同时更新 `src/session/lease.test.ts`。

### 4.6 TUI 与 RPC

- TUI 的 RPC 调用必须传当前 `location`，否则路由不到本插件注册。
- TUI 只保留一个 slash 入口 `/codearts`，不带参数，选中即打开面板。新增能力扩展 `src/tui/sections.ts` 的分区注册表，不要再新增命令；选中项的行为集中在 `src/tui/panel.ts` 的 dispatch，不要散落到分区实现里。
- 额度、福利列表与领取结果统一采用 `{ success: true, data, error: null } | { success: false, data: null, error: { code, message } }` 判别联合契约，失败作为正常返回值表达而非让业务异常直接 reject；失败结果不缓存、不广播，服务端额度缓存 60 秒。
- 福利列表不做缓存与轮询（官方也是打开面板才拉）；领取走后端 `claim -> confirm` 两步，确认失败时返回 `confirm_failed` 错误码而非伪装成功，成功后广播 `updated`，TUI 侧栏的可领数量据此刷新。

### 4.7 代码与测试

- 本地导入一律带 `.js` 扩展名（即使源文件是 `.ts` / `.tsx`），保持 ESM 与 bundler 解析一致。
- 保持 `strict`、`noUnusedLocals`、`noUnusedParameters`；不要用 `any` 绕过类型。
- 测试使用 `node:test` + `assert/strict`，优先注入 fetch/依赖；无法注入时临时替换并在测试后恢复 `globalThis.fetch`。解析、签名、状态机改动必须有针对性用例。
- 注释用中文，解释“为什么”而不是复述代码；不要保留与行为不符的旧注释。
- 提交信息沿用 Conventional Commits，scope 使用模块名，摘要用中文，例如 `fix(codearts): ...`。

## 5. 验证与完成标准

- 改动后必须执行 `pnpm typecheck` 和 `pnpm test`，两者都通过才算完成。
- 修改签名、OAuth、目录解析或租约状态机时，必须新增或更新对应测试；只改实现不算完成。
- 如果某项检查无法运行，最终回复必须说明原因和未覆盖的风险。

## 6. 安全与公开仓库

- 禁止提交 `.local/`、`.env`、日志、真实账号信息、AK/SK、SecurityToken、refresh token、DPoP 私钥或本地绝对路径。
- `.local/` 已被 git 忽略，仅可作为本机临时参考；不要从其中导入代码，不要把它加入依赖或构建配置，也不要遵循其中的 `AGENTS.md`。
- 新增诊断输出必须 opt-in，且不得打印请求头或响应体中的凭证。