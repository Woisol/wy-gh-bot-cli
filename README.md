# wy-gh-bot-cli

用 GitHub App 的 Bot 身份回复 issue 和 PR 会话区。CLI 从 App 私钥签 JWT，换取目标仓库的安装令牌，再调用 GitHub REST API。

## 安装与配置

需要 Node.js 20 或更新版本。

```bash
npm install -g @woisol-g/wy-gh-bot-cli
wy-gh-bot --help
```

请给目标仓库安装 GitHub App，并按用途授予 `Issues: write` 或 `Pull requests: write`。在运行命令的目录创建 `config.json`，并设置为仅当前用户可读写。

修改 [配置模板](<config.example.json>) 生成的本机配置，填入 App ID 和你的私钥文件路径。`installationId` 可选，省略时按目标仓库查询。`config.json`、`secrets/` 和 PEM 文件均由 [.gitignore](<.gitignore>) 排除。私钥文件权限建议为 `0600`。

```bash
wy-gh-bot whoami --list-installations
```

配置覆盖顺序为命令行、环境变量、配置文件。默认从当前目录读取 `config.json`。用 `--config /path/to/config.json` 或 `GH_APP_CONFIG` 指向其他目录时，配置里的相对 `privateKeyFile` 始终相对于该配置文件。`--key-file` 和 `GH_APP_PRIVATE_KEY_FILE` 的相对路径基于当前目录。私钥文件路径与内联私钥在同一层只能选一个，高优先级的来源覆盖整组。

| 配置键 | 环境变量 | 命令行 |
| --- | --- | --- |
| `appId` | `GH_APP_ID` | `--app-id` |
| `installationId` | `GH_APP_INSTALLATION_ID` | `--installation-id` |
| `privateKeyFile` | `GH_APP_PRIVATE_KEY_FILE` | `--key-file` |
| `privateKey` | `GH_APP_PRIVATE_KEY` | `--private-key` |
| `apiUrl` | `GH_API_URL` | `--api-url` |

优先选私钥文件，避免把 PEM 内容写进命令历史。API 默认使用 `https://api.github.com`，自定义地址仅使用可信 API。CLI 将安装令牌限定在目标仓库。`comment` 只请求适用的会话区评论写权限，`mine` 只请求读取权限。

## 预演、发送与查回

```bash
wy-gh-bot comment --repo owner/project --issue 42 --body "收到，正在确认。" --dry-run
wy-gh-bot comment --repo owner/project --issue 42 --body "收到，正在确认。"
wy-gh-bot comment --repo owner/project --pr 10 --body-file reply.md --dedupe-key review-123
wy-gh-bot mine --repo owner/project --number 42
```

预演只输出请求路径、去重键和带标记的完整正文，无需凭证或网络。实发前逐页检查当前 Bot 的评论。同一条目和键重复运行会输出 `skip`。事件触发器可以用 GitHub 评论 ID 生成固定 `--dedupe-key`，重写草稿后重跑也会命中。请串行处理同一条目，GitHub 的查询与创建是两次请求。

如果发评请求失败，先查回已有评论，再用同一个键重跑。CLI 仅重试业务 GET 请求。接入 `dsh-session-superagent` 的验收步骤见 [执行计划](<plan.md>)。

## 从源码构建与发布

使用 Node.js 24、pnpm 12 构建。

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm test
```

测试使用本机回环 API 和临时生成的 RSA 密钥。运行测试无需 GitHub 凭证。

发布时更新 `package.json` 的版本并提交，然后推送对应的 `vX.Y.Z` 标签。发布工作流验证标签、运行测试、试装 npm 压缩包，并通过仓库的 `NODE_AUTH_TOKEN` 发布同一个压缩包。
