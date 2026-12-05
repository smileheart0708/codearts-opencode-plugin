# codearts-opencode-plugin

将华为云 CodeArts（码道）的模型接入 [OpenCode](https://opencode.ai) 的插件。安装并登录后，CodeArts 的模型会出现在 OpenCode 的模型列表中，可直接用于会话、工具调用与代码任务。

本项目为社区维护的第三方插件，不是华为云官方产品。CodeArts 账号、服务开通与计费均遵循华为云的相关条款。

## 功能

- **模型接入**：按账号可用的服务端模型目录自动注册 CodeArts 模型，包含上下文与输出限制、思考档位（reasoning effort），并在模型支持时启用图片输入。
- **浏览器登录**：使用 OAuth 授权码 + PKCE + DPoP 完成登录，换取华为云 STS 临时凭证，并在过期前自动刷新，无需手动填写 AK/SK。
- **请求签名**：所有模型请求按 CodeArts 客户端协议完成 SDK-HMAC-SHA256 签名，业务头与请求体在签名前固定。
- **会话租约**：会话执行期间向服务端续租，执行结束后按序释放，降低长会话被上游提前回收的概率。
- **积分侧栏**：终端界面（TUI）侧栏展示当前账号的积分用量与可领取福利数量。积分每 5 分钟刷新一次，并在会话执行完成后同步；福利数量取自面板最近一次获取的结果。
- **`/codearts` 面板**：查看账户用量、套餐类型与限时福利，并可直接领取符合条件的福利。

## 环境要求

- OpenCode V2，且其插件 SDK 与本插件依赖的 `@opencode/plugin@2.4.4` 兼容。可用 `opencode --version` 查看当前版本。
- 可正常登录的华为云账号，并已开通 CodeArts 相关服务。
- OpenCode 与浏览器需运行在**同一台机器**上。登录流程使用本机回环地址接收授权回调，远程服务器或容器环境需要自行打通回调端口。
- 可访问以下域名：

  | 域名 | 用途 |
  | --- | --- |
  | `codearts.huaweicloud.com` | 登录授权页 |
  | `sts.cn-north-4.myhuaweicloud.com` | 临时凭证交换与刷新 |
  | `snap-access.cn-north-4.myhuaweicloud.com` | 模型目录、模型请求、积分与福利 |

## 安装

使用 OpenCode CLI 安装，命令会把插件写入全局配置 `~/.config/opencode/opencode.json(c)`：

```bash
opencode plugin add codearts-opencode-plugin
```

安装完成后重启正在运行的 OpenCode。

如需手动配置，在全局 `opencode.json(c)` 的 `plugins` 数组中添加包名：

```jsonc
{
  "plugins": ["codearts-opencode-plugin"]
}
```

本插件包含服务端入口（`.`）、TUI 入口（`./tui`）与 RPC 契约（`./rpc`），因此必须配置在 `opencode.json(c)`，不能写入仅用于纯 TUI 插件的 `cli.json`。

### 从 GitHub 安装

也可以直接从公开仓库安装源码版本，无需经过 npm：

```bash
opencode plugin add github:smileheart0708/codearts-opencode-plugin
```

- 该方式需要能够访问 `github.com`，安装时会同时解析 `package.json` 中的依赖。
- 不指定分支或提交时，安装后停留在当时的提交；需要更新时执行 `opencode plugin update`。生产环境建议固定到具体提交哈希。
- GitHub 版本与 npm 发布版本可能不同步，通常仍推荐使用 npm 安装。

## 登录

### 终端界面（TUI）

1. 执行 `/connect`。
2. 选择 `CodeArts`。
3. 选择 `通过浏览器登录 CodeArts`。
4. 浏览器会打开 CodeArts 登录页，完成登录后自动回到 OpenCode，无需复制粘贴授权码。

登录成功后，CodeArts 提供方会自动出现在模型列表中；登录前不会显示其模型。

### 命令行

```bash
opencode auth login codearts
```

登录流程与 TUI 一致，会在浏览器中完成授权。授权等待上限为 5 分钟。

查看已保存的账号或切换账号：

```bash
opencode auth list
opencode auth switch
```

退出登录：

```bash
opencode auth logout codearts
```

## 使用

选择模型：

```text
/models
```

在列表中选择 `CodeArts` 下的模型。若目录中包含多个思考档位，模型变体（variant）会以档位名列出；未选择档位时不下发默认档位。

查看用量与福利：

```text
/codearts
```

面板包含两个分区：

- **账户**：当前套餐的积分用量、剩余额度或按 token 计费说明。
- **限时福利**：当前账号可参与的活动与各档权益，可领取项标记为「可领取」，选中后执行领取。

积分侧栏仅在终端界面显示。福利列表在打开面板时实时获取，不做后台轮询。

## 更新与卸载

```bash
opencode plugin check
opencode plugin update
opencode plugin remove codearts-opencode-plugin
```

插件与 OpenCode 的插件 SDK 存在版本对应关系。升级 OpenCode 后如出现加载失败或模型不可用，请同步升级本插件。

## 故障排查

| 现象 | 处理方式 |
| --- | --- |
| 登录页未自动返回 | 确认 OpenCode 与浏览器在同一台机器，且本机防火墙未拦截回环端口；授权超过 5 分钟会超时，重新执行登录即可。 |
| 登录后没有 CodeArts 模型 | 执行 `/connect` 确认账号已连接；重启 OpenCode 以重新加载模型目录快照。 |
| 模型请求返回鉴权错误 | 在 `/connect` 中重新登录；凭证不可用或刷新失败时需重新授权。 |
| 积分或福利加载失败 | 确认账号已登录且网络可访问 `snap-access.cn-north-4.myhuaweicloud.com`；额度查询失败不会清空上一次成功结果。 |
| 插件未加载 | 确认包名已写入全局 `opencode.json(c)` 的 `plugins`，并检查 OpenCode 版本是否与 `@opencode/plugin@2.4.4` 兼容。 |

## 安全说明

- 插件不接触账号密码。浏览器授权完成后，访问令牌、刷新令牌与 DPoP 私钥保存在 OpenCode 的凭据存储中。
- 上游请求使用短期 STS 凭证，并由 SDK-HMAC-SHA256 对业务头与请求体签名；插件不向任何非华为云域名发送凭证。
- 插件不包含遥测，不上报使用数据。

## 开发

仓库为纯 ESM TypeScript，无构建步骤，`package.json` 的 `exports` 直接指向 `src` 下的入口文件。

```bash
pnpm install
pnpm typecheck
pnpm test
```

实现概览：

| 模块 | 职责 |
| --- | --- |
| `src/index.ts` | 服务端入口：注册 integration 与 provider、目录快照、RPC、后台刷新与会话钩子。 |
| `src/oauth/` | PKCE + DPoP 浏览器登录、回环回调、STS 令牌交换与刷新。 |
| `src/codearts/` | 请求签名、模型目录与思考档位、积分、限时福利、会话心跳。 |
| `src/hooks/` | 请求前钩子：根会话头、租约与签名头。 |
| `src/session/` | 根会话解析与租约状态机。 |
| `src/tui/` | 积分侧栏、`/codearts` 面板、分区注册与格式化。 |
| `src/rpc.ts` | 服务端与 TUI 共享的 RPC 契约与结果类型。 |

修改签名、OAuth、目录解析或租约状态机时，需要同步更新对应测试，并保证 `pnpm typecheck` 与 `pnpm test` 均通过。

## 许可证

本项目以 AGPL-3.0-only 授权发布，许可证全文见 [LICENSE](LICENSE)。