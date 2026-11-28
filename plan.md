# wy-gh-bot-cli 落地执行计划

> 本文档是可执行的步骤清单。按顺序执行，每步都带**验证命令**；验证不过就停下来排查，不要往下走。
>
> 执行目录：`~/Code/wy-gh-bot-cli`
>
> 公开版以 `APP_ID`、`INSTALLATION_ID`、`CLIENT_ID` 和示例文件名代替本机配置值。原始步骤保留作参考，实际验收命令与偏移见文末执行记录。

## 0. 背景与已确认的事实

| 项目 | 值 | 说明 |
| --- | --- | --- |
| App ID | `APP_ID` | JWT 的 `iss`，数字型 ✅ |
| Installation ID | `INSTALLATION_ID` | 已安装在账户级（非单仓），数字型 ✅ |
| ~~Client ID~~ | `CLIENT_ID` | OAuth 用，与安装令牌无关，**本计划完全不用** |
| App 私钥 | 留在本仓库内的 `secrets/` 目录 | **按你的决定，不移出仓库**（文件名形如 `your-app.private-key.pem`）。已实测：`.gitignore` 的 `*.pem` 规则生效，`git status --porcelain -uall` 不显示它，不会误提交。注意这是「被忽略但仍在仓库目录内」，属于可接受的折中，第 12 节只做确认不做迁移 |
| 远端仓库 | `Woisol/wy-gh-bot-cli` | **当前不存在**，需要新建并推送 |
| 触发方式 | `dsh-session-superagent` 唤醒会话 | 方案 A：唤醒后由会话调用本 CLI |
| 评论署名 | 不需要来源说明 | 正文不加任何自动声明 |

**与当前工作区无关**：全部操作在 `~/Code/wy-gh-bot-cli` 及其同名远端仓完成，不要动 `~/Code/wy-git-commit-cli`。

**本次的三条约定**：

- **配置放项目根目录**：不放用户家目录（不写 `~/.config/wy-gh-bot/`）。凭证与运行参数统一收敛到项目根的 `config.json`，需要时可被命令行参数或环境变量覆盖。

**已验证的技术结论**（实测，非推测）：

1. `gh` CLI **不能**签 JWT / 换 installation token（无相关子命令），只能透传 `GH_TOKEN`。所以「以 App 身份发评论」这一步必须自建。
2. 不依赖 `gh` 进程，走 octokit 直连 API。`@octokit/rest` 与 `@octokit/auth-app` 均为 ESM、`engines.node >= 20`，与项目 `type: module` + Node 24 匹配。
3. octokit 已提供 `apps.getRepoInstallation` / `apps.listInstallations` / `apps.createInstallationAccessToken`，无需手写请求。
4. `dsh-session-superagent` 的 `watch_start` 支持 `goal` 参数（会拼进唤醒消息，**截断到 500 字符**），`watch_ack` 的 `comment` 默认 `false`（只打标签不回评论）。
5. App 的 webhook **不能**用 `gh webhook forward` 转发（官方文档明确只支持 repo/org webhook，且仅限测试）。本计划不涉及 webhook。

## 1. 新建远端仓库并推送

> ⚠️ **不要用 `--add-readme`**。它会先在远端建一条 README 提交，而本地仓库当前是**空仓库（无提交、无 README）**，之后 `git push` 会因「无公共祖先 / non-fast-forward」被拒，反而要 `--force`。本地没有 README 时也不需要它。

### 1.1 先提交，再建远端（顺序不能反）

> ⚠️ **实测确认**：本地仓库当前是 **unborn 分支**（`main` 尚无任何提交）。此时直接 `gh repo create --source=. --push` 会失败：
>
> ```
> `--push` enabled but no commits found in /tmp/xxx
> ```
>
> 而且**远端仓库根本不会被创建**（我实测验证过，API 返回 404）。所以必须先 `git commit` 产生提交，再建远端。

```bash
cd ~/Code/wy-gh-bot-cli

# 1) 先确认工作区内容（当前应有 .gitignore / package.json / tsconfig.json / src/ / plan.md，且不含私钥）
git status --short

# 2) 先产生第一个提交
git add -A
git commit -m "feat: 以 GitHub App bot 身份评论 issue/PR 的 CLI"

# 3) 确认提交存在，再建远端
git log --oneline -1
```

### 1.2 建远端并推送

```bash
cd ~/Code/wy-gh-bot-cli

gh repo create Woisol/wy-gh-bot-cli \
  --public \
  --description "以 GitHub App bot 身份评论 issue/PR 的 CLI" \
  --source=. \
  --push \
  --remote=origin
```

**验证**：

```bash
gh repo view Woisol/wy-gh-bot-cli --json nameWithOwner,visibility,url
git remote -v                  # origin 应指向 github.com:Woisol/wy-gh-bot-cli.git
git log --oneline -1          # 应有 1 条提交
git status --short            # 应为空（干净工作区）
```

**若推送被拒（non-fast-forward / 无公共祖先）**，说明远端已有一条无关提交，用这条补救：

```bash
git fetch origin
git rebase --onto origin/main --root   # 把本地这条提交重放到远端 main 之上
git push -u origin main
```

## 2. 安装依赖

```bash
cd ~/Code/wy-gh-bot-cli

pnpm add @octokit/rest@22.0.1 @octokit/auth-app@8.3.1 @octokit/plugin-retry@8.1.1 @octokit/plugin-throttling@11.0.5
pnpm add -D typescript@5.7.3 tsx@4.23.15 @types/node@22.18.5
```

> 版本说明：`typescript` 最新是 7.x，**这里刻意用 5.x 稳定线**（tsconfig 与 NodeNext 兼容成熟）；`@types/node` 用 22.x 匹配实际运行时的 Node 24 生态。
>
> `plugin-retry` 和 `plugin-throttling` 用于自动重试与限速，避免触发安装级 5000 req/h 后被静默限流。

**验证**：

```bash
pnpm list --depth 0
```

## 3. 代码改造（6 处：4 处清理 + config.json 支持 + 去发布字段）

### 3.1 `src/cli.ts`：`String.fromCharCode(10)` 换成真实换行

写文件时因转义问题临时用了 `String.fromCharCode(10)`，实际应为字符串字面量 `'\n'`。

> ⚠️ **不要用** `sed -i 's/.../\n/g'`（单引号形式）。那会让 sed 输出**真实换行**，把 JS 字符串撑断、语法直接报错。必须让 sed 输出**反斜杠 + n 两个字符**，所以要用双引号并写 `\\n`。

```bash
cd ~/Code/wy-gh-bot-cli

# 注意是双引号，且内部写 \\n（sed 收到 \\n → 输出字面 \n）
sed -i "s/String.fromCharCode(10)/'\\\\n'/g" src/cli.ts

grep -c 'String.fromCharCode' src/cli.ts    # 应输出 0
grep -n "'\\n'" src/cli.ts | head -3   # 应看到引号包裹的换行符字面量
```

**验证语法**（改完务必检查，避免把文件改坏）：

```bash
pnpm run typecheck     # 无输出 = 通过（走 tsconfig 严格模式）
```

### 3.2 `src/lib/reply.ts`：`MARKER_PREFIX` 导入移到文件顶部

当前 `import { MARKER_PREFIX } from "./marker.js";` 在文件**末尾**（ESM 合法但难看）。移到文件开头，与其他 import 合并：

```ts
import { buildCommentBody, defaultDedupeKey, hasMarker, MARKER_PREFIX } from "./marker.js";
```

### 3.3 `src/lib/reply.ts`：`octokit: any` 收紧为 `Octokit` 类型

把 `CommentInput` 里的 `octokit: any` 改为 `octokit: Octokit`，并补上：

```ts
import type { Octokit } from "@octokit/rest";
```

### 3.4 补上 retry/throttling 插件

> 这一节我原先写错了（`Octokit.default.extend(...)` 不存在，`retry`/`throttling` 也不是这样调用的）。下面是**已在本机运行时验证过**的写法。

在 `src/lib/app.ts` 里挂插件，**只对业务客户端挂，App JWT 客户端保持轻量**：

```ts
import { Octokit } from "@octokit/rest";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";

// 正确的组合方式：Octokit.plugin(...) 是静态方法，接收插件函数本身（不要先调用）
const BotOctokit = Octokit.plugin(retry, throttling);

const onRateLimit = (retryAfter, options, octokit, retryCount) => {
  // 写操作一律不重试：避免网络抖动导致重复评论
  // 幂等标记是兜底，但不该依赖它
  if (options.method !== "GET") return false;
  if (retryCount >= 2) return false;
  console.error(`命中限速，${retryAfter}s 后重试（第 ${retryCount + 1} 次）`);
  return true;   // 返回 true 才会真正重试
};

const onSecondaryRateLimit = (retryAfter, options, octokit) => {
  if (options.method !== "GET") return false;
  console.error(`命中二级限速，${retryAfter}s 后重试`);
  return true;
};

export function makeOctokit(token: string, apiUrl: string) {
  return new BotOctokit({
    auth: token,
    baseUrl: apiUrl,
    userAgent: "wy-gh-bot-cli",
    throttle: { onRateLimit, onSecondaryRateLimit },
  });
}
```

**已验证的行为**（本机 runtime 测试）：

- `typeof Octokit.plugin === "function"` ✅；`typeof Octokit.default === "undefined"` ❌（所以 `.default.extend` 必然抛错）
- `Octokit.plugin(retry, throttling)` 构造成立，插件链长度 3
- `throttle` 里 **`onRateLimit` 与 `onSecondaryRateLimit` 两个都必须提供**，否则构造时直接抛错：
  `octokit/plugin-throttling error: You must pass the onSecondaryRateLimit and onRateLimit error handlers.`
- handler 第 4 个参数才是重试次数（`retryCount`），**没有** `octokit.rateLimitRetryCount` 这个属性（我原文写错了）；**返回值 `true` 才触发重试**，返回 undefined/false 都不会重试

> 关键结论：**写操作（`options.method !== "GET"`）返回 `false` 不重试**。POST 评论绝不自动重试。

### 3.5 让 `config.ts` 支持项目根目录的 `config.json`

> 当前 `src/lib/config.ts` **只认环境变量和命令行参数**，读不了 `config.json`。按约定配置要放项目根目录，这一步必须做。

改造 `loadConfig`，优先级为 **命令行参数 > 环境变量 > `config.json`**：

```ts
import { readFileSync } from "node:fs";

const DEFAULT_CONFIG_FILE = "config.json";

/** 读配置文件：显式给了路径但读不到要报错；默认路径不存在则视为未配置，返回空对象。 */
function readConfigFile(argv, env, cwd) {
  const explicit = flagValue(argv, "config") ?? env.GH_APP_CONFIG;
  const path = explicit ?? cwd + "/" + DEFAULT_CONFIG_FILE;
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    if (explicit) throw new ConfigError("读不到配置文件：" + path);
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError("配置文件不是合法 JSON：" + path + "：" + (e.message || e));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError("配置文件内容应是一个 JSON 对象：" + path);
  }
  return parsed;
}

/** 私钥：内联优先，其次文件路径；两者都给要报错。config.json 的键名与环境变量对齐。 */
function readPrivateKey(argv, env, file) {
  const inline = flagValue(argv, "private-key") ?? env.GH_APP_PRIVATE_KEY ?? file.privateKey;
  const keyFile = flagValue(argv, "key-file") ?? env.GH_APP_PRIVATE_KEY_FILE ?? file.privateKeyFile;
  if (inline && keyFile) throw new ConfigError("同时给了内联私钥和私钥文件路径，二选一");
  if (inline) return inline;
  if (keyFile) {
    try {
      return readFileSync(keyFile, "utf8");
    } catch (e) {
      throw new ConfigError("读不到私钥文件 " + keyFile + ": " + (e.message || e));
    }
  }
  throw new ConfigError("缺少私钥：config.json 的 privateKey/privateKeyFile，或 GH_APP_PRIVATE_KEY / GH_APP_PRIVATE_KEY_FILE");
}

export function loadConfig(argv, env = process.env, cwd = process.cwd()) {
  const base = readConfigFile(argv, env, cwd);

  const appId = flagValue(argv, "app-id") ?? env.GH_APP_ID ?? base.appId;
  if (!appId) throw new ConfigError("缺少 App ID：--app-id / GH_APP_ID，或 config.json 的 appId");

  const installationId =
    flagValue(argv, "installation-id") ?? env.GH_APP_INSTALLATION_ID ?? base.installationId;
  const clientId = flagValue(argv, "client-id") ?? env.GH_APP_CLIENT_ID ?? base.clientId;
  const apiUrl =
    flagValue(argv, "api-url") ?? env.GH_API_URL ?? base.apiUrl ?? "https://api.github.com";

  return {
    appId,
    privateKey: readPrivateKey(argv, env, base),
    ...(installationId ? { installationId } : {}),
    ...(clientId ? { clientId } : {}),
    apiUrl,
  };
}
```

> **相对路径解析**：`config.json` 里的 `privateKeyFile` 写成 `./secrets/xxx.pem` 时，`readFileSync` 按**当前工作目录**解析。计划里所有命令都在 `~/Code/wy-gh-bot-cli` 下执行，所以这样写可行；换目录调用时改绝对路径或加 `--config`。

**验证**：

```bash
cd ~/Code/wy-gh-bot-cli
# 只给 config.json，不设任何环境变量，应能跑通
env -u GH_APP_ID -u GH_APP_INSTALLATION_ID -u GH_APP_PRIVATE_KEY_FILE ./dist/cli.js whoami --list-installations
# 期望：正常打印 app / bot 身份 / installation，说明 config.json 被读到了
```

## 4. 补齐单元测试

当前只有 `src/lib/`，没有测试目录。补上 `test/marker.test.ts`（纯函数，无需网络）：

```bash
mkdir -p ~/Code/wy-gh-bot-cli/test
```

覆盖：默认去重键稳定性、`buildCommentBody` 拼接、`hasMarker` 不误伤同前缀其他键。

**验证**：

```bash
cd ~/Code/wy-gh-bot-cli
pnpm test
# 期望：全部通过，无网络请求
```

## 5. 构建与类型检查

```bash
cd ~/Code/wy-gh-bot-cli
pnpm run typecheck
pnpm run build
chmod +x dist/cli.js          # bin 需要可执行位
```

**验证**：

```bash
ls -l dist/cli.js             # 确认有 x 权限
./dist/cli.js --help          # 应打印用法，退出码 0
./dist/cli.js                 # 不给参数应打印用法，退出码 2
```

## 6. 配置凭证并验证身份（whoami）

### 6.1 在项目根目录写 `config.json`

按约定，配置不进家目录，统一放**项目根**：`~/Code/wy-gh-bot-cli/config.json`。

```json
{
  "appId": "APP_ID",
  "installationId": "INSTALLATION_ID",
  "privateKeyFile": "./secrets/your-app.private-key.pem"
}
```

> `privateKeyFile` 用**相对路径**时，相对于**当前工作目录**解析；因此在 `~/Code/wy-gh-bot-cli` 下运行命令即可。若要在别处调用，改写成绝对路径，或始终带 `--config /绝对路径/config.json`。

**`config.json` 必须加进 `.gitignore`**（它含 App ID / 安装 ID，不该进公开仓）：

```bash
cd ~/Code/wy-gh-bot-cli
printf 'config.json\n' >> .gitignore
git check-ignore -v config.json      # 应打印命中的规则
```

> 现阶段 `src/lib/config.ts` **还不支持读 `config.json`**（它只认环境变量和命令行参数）。这一步属于第 3 节要改的代码，见 **3.5**。先别急着跑 `whoami`，把 3.5 做完再回来。

### 6.2 跑 `whoami` 验证身份

```bash
cd ~/Code/wy-gh-bot-cli
./dist/cli.js whoami --list-installations
```

> 3.5 未完成时，等价的临时验证方式（全部走环境变量）：
>
> ```bash
> export GH_APP_ID=APP_ID
> export GH_APP_INSTALLATION_ID=INSTALLATION_ID
> export GH_APP_PRIVATE_KEY_FILE=$PWD/secrets/your-app.private-key.pem
> ```

**期望输出**：

```
app:          <App 名> (id APP_ID)
bot 身份:      <slug>[bot]
installation: INSTALLATION_ID (来自配置)
  安装 INSTALLATION_ID: Woisol (User)
```

> 这是**最关键的一步**：只有 `whoami` 通过，说明私钥、App ID、Installation ID 三者对得上，后面的发评论才有意义。

**若失败**，按症状排查：

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| `bad_signature` / `JWT has an invalid signature` | 私钥与 App 不匹配，或私钥文件被截断 | 重新 `Generate a private key`，重新下载 |
| `Not Found (HTTP 404)` | Installation ID 错，或该仓库没装 App | 用 `--list-installations` 看真实 ID；App 装在账户级需确认仓库在安装范围内 |
| `This installation has not yet been authorized` | App 权限被改后未重新批准安装 | 去 App 安装页点 Review 并 Accept |

## 7. 创建测试 issue

用 **你自己的身份**（`gh`，用户令牌）在 `wy-gh-bot-cli` 仓创建测试 issue：

```bash
cd ~/Code/wy-gh-bot-cli
gh issue create --repo Woisol/wy-gh-bot-cli \
  --title "测试 issue：验证 wy-gh-bot 的 App 身份评论" \
  --body "用于验证 wy-gh-bot-cli 以 App bot 身份发评论的测试 issue。请使用 wy-gh-bot comment 回复。"
```

**验证**：记下返回的 issue 编号，比如 `#1`。

```bash
gh issue view 1 --repo Woisol/wy-gh-bot-cli --json number,title,state
```

## 8. 预演（dry-run，不需要真实凭证）

```bash
cd ~/Code/wy-gh-bot-cli
./dist/cli.js comment --repo Woisol/wy-gh-bot-cli --issue 1 \
  --body "验证：wy-gh-bot 以 App 身份发评论" --dry-run
```

**期望**：打印将发送的完整正文，**且末尾带 `<!-- wy-gh-bot:... -->` 标记**，不发任何网络请求。

## 9. 真实发送并验证身份

```bash
cd ~/Code/wy-gh-bot-cli
./dist/cli.js comment --repo Woisol/wy-gh-bot-cli --issue 1 \
  --body "验证：wy-gh-bot 以 App 身份发评论"
```

**验证**（用你自己的 `gh` 去看，这是唯一能确认身份的方式）：

```bash
# 注意：--comments 与 --json 互斥（同时给会报 "specify only one of"），
# 要看评论就直接用 --json comments
gh issue view 1 --repo Woisol/wy-gh-bot-cli --json comments \
  --jq '.comments[] | {author: .author.login, body: .body}'
```

**必须满足**：

- `author.login` 是 **`<slug>[bot]`**，**不是** `Woisol`
- 正文末尾有 `<!-- wy-gh-bot:... -->` 标记

## 10. 验证幂等（防重）

用**完全相同**的命令再跑一次：

```bash
./dist/cli.js comment --repo Woisol/wy-gh-bot-cli --issue 1 \
  --body "验证：wy-gh-bot 以 App 身份发评论"
```

**期望**：输出 `skip: 已存在同标记评论, 本次跳过`，且 issue 上的评论数**没有增加**。

```bash
# 统计评论条数（同样只用 --json comments，别加 --comments）
gh issue view 1 --repo Woisol/wy-gh-bot-cli --json comments --jq '.comments | length'
```

> 这一步是触发器方案的根基：superagent 轮询重试、手动重跑都不能刷屏。**幂等没过就别往下走。**

## 11. 接入 session-superagent（方案 A）

在 DSH 会话里用 `watch_start` 建守，**关键在 `goal` 参数**——它会拼进唤醒消息，告诉会话「醒来后该干什么」。

```
watch_start repo=Woisol/wy-gh-bot-cli \
  intervalSec=60 \
  onlyNewComments=true \
  goal=处理 wy-gh-bot-cli 的新 issue/PR：先读代码定位问题，再组织回复。发评论一律调用 ~/Code/wy-gh-bot-cli/dist/cli.js comment（凭证已在项目根 config.json 里，直接在 ~/Code/wy-gh-bot-cli 下运行即可），不要使用 gh issue comment。回复正文不要加来源声明。
```

> `goal` **会被截断到 500 字符**（源码实测），命令要精炼。
>
> **不要给 `watch_ack` 传 `comment: true`**：那会用 `gh` 以 `Woisol` 身份发第二条评论，与方案 A 的目标冲突。默认只打标签即可。

**验证**：

```
watch_status          # 确认守已建立、间隔正确
watch_doctor repo=Woisol/wy-gh-bot-cli   # 确认 gh 可用、隔离目录可写
```

然后手动在测试 issue 上加一条评论，观察会话是否被唤醒、以及唤醒后是否用 CLI 而非 `gh` 发评论。

## 12. 收尾与安全

1. **私钥留在 `secrets/`**（按你的决定，不迁移）。已实测确认隔离有效：`git status --porcelain -uall` 只列出代码文件，**不含** `secrets/`。需要做的只是**别让忽略规则失效**：

```bash
cd ~/Code/wy-gh-bot-cli
git check-ignore -v secrets/*.pem     # 应打印命中的 *.pem 规则
```

> 仍建议在 `.gitignore` 里补一行 `secrets/`：比仅靠 `*.pem` 更抗「有人把私钥改名成无扩展名」这类意外。

2. **`config.json` 必须被忽略**（含 App ID 与安装 ID）：已在 6.1 加进 `.gitignore`，这里复核一次：

```bash
git check-ignore -v config.json
```

3. **`.env` 不提交**：`.gitignore` 已含 `.env` / `.env.local`，无需额外处理。

4. **App 权限最小化**：当前给了 `issues`、`contents(read)`、`pull_requests`。如需行级评审评论，`pull_requests` 必须是 **write**（只读会 403）。不要顺手给 `contents: write`。

5. **推送最终状态**（`config.json` 与 `secrets/` 都不该出现在提交里）：

```bash
git add -A
git status --short          # 确认没有 config.json / secrets/ 下的任何东西
git commit -m "chore: 补充测试与文档"
git push
```

> 配置不再散落家目录，所以**没有**额外的 `~/.config/wy-gh-bot/env` 要维护；下次重跑只要在项目根即可。

## 13. 验收标准

- [x] 远端 `Woisol/wy-gh-bot-cli` 存在且 `main` 分支有提交
- [x] `pnpm run typecheck` 与 `pnpm run build` 均通过
- [x] `pnpm test` 全部通过
- [x] `package.json` 已删除 `bin` 与 `files`（不发 npm 包）
- [x] 项目根 `config.json` 已建好，且被 `.gitignore` 忽略
- [x] **不设任何环境变量**，仅靠 `config.json` 也能跑通 `whoami`（验证 3.5 生效）
- [x] `whoami --list-installations` 显示 `<slug>[bot]` 与 `INSTALLATION_ID`
- [x] 测试 issue 上有评论，作者为 `<slug>[bot]`（**不是** `Woisol`）
- [x] 同命令重跑输出 `skip`，评论数不增加
- [x] Superagent 唤醒独立 DSH SDK 测试会话，会话调用 CLI 发出 Bot 评论
- [x] `git status` 干净；提交里没有 `secrets/`、`config.json`、任何 `*.pem`

## 14. 已知边界（本次不做）

- **不做 webhook**：需要自写 DSH 插件做公网接收与验签。已确认 App webhook 不能用 `gh webhook forward` 转发；你有 Cloudflare tunnel，公网这一关可行，难点只在插件。后续打算向 `dsh-session-superagent` 提 issue/PR 加 webhook 支持。
- **不做行级评审评论**：当前只发 issue/PR 会话区评论（走 `issues/{n}/comments`）。行级评审走 `pulls/{n}/comments`，需要单独扩展。
- **不做 OAuth 用户授权**：Client ID 相关流程不涉及。
- **不做代码推送/打标签/关单**：需要 `contents: write`，风险面更大，不在本次范围。

## 人工补充

- 所有 git 提交按照 wy-git-commit Skill 使用 wgc cli 提交。

## 执行记录 · 2026-11-28（Asia/Shanghai）

### 偏移与原因

| 原计划 | 实际执行 |
| --- | --- |
| 1、3.5 | 本地是无提交的 `main`。先完成实现、离线验证和公开内容检查，再用 `wgc` 做首个提交并创建远端。原 3.5 的实网验证依赖第 5 节构建和第 6 节凭证，因此留到构建完成后处理。公开计划中的 App ID、安装 ID、Client ID 和实际私钥文件名已替换成占位符。本机配置保留计划指定的实际值。 |
| 2、3.4 | 按计划锁定依赖版本并提交锁文件。pnpm 12 提示 `esbuild` 构建脚本被禁止。项目显式保持禁用，用锁文件中的平台预编译包运行 `tsx`。`retry` 和 `throttling` 分别处理通用失败和限速，均只对业务 GET 生效，两类限速各最多重试两次，等待超过 60 秒时返回错误。POST 不重发已用模拟 HTTP 500、429 验证。 |
| 3.5、6.1 | 配置内相对私钥路径改为基于配置文件目录。三层覆盖以整个私钥来源为一组，同层冲突报错。移除了旧代码中未使用的 OAuth Client ID。安装令牌限于目标仓库，API 自定义地址也用于换取令牌。 |
| 3、4、5 | 补齐严格类型、编号和参数校验，并加上配置和本地 HTTP 集成测试。默认去重键改为 SHA-256 的前 16 个十六进制字符，基于规范化正文。通过分页检查当前 App Bot 发出的完整末尾标记。查询和创建不是原子操作，调用方应串行处理同一条目。构建自动设置 CLI 可执行权限，包设置 `private: true`。 |
| 6、12 | 本机配置文件模式为 `0600`。CC Safety Net 拦截了私钥文件权限修改，原模式 `0664` 仍需在本机终端收紧至 `0600`。暂存区按公开文件清单逐项核对。会话内通过常规 CLI 入口完成鉴权和发评。 |
| 9、10 | `gh issue view --json comments` 的 GraphQL 输出把 Bot 作者显示为 `wy-whale`。改用 GitHub REST 的 `user.login`、`user.type` 和 `performed_via_github_app` 确认发帖身份。 |
| 11 | 使用 `wy-gh-bot:preview` 标签限定验收条目。原会话先用只观察模式核对轮询，随后在独立 DSH SDK 会话用固定测试模型跑通实网唤醒和回评。固定脚本核验 GitHub 评论 ID、作者和所属 Issue 后才调用 CLI。测试守已停止，Web 会话的守已恢复为每 60 秒只观察。 |
| 12 | GitHub 返回的安装权限比计划多 `workflows: write`。CLI 按安装授予的权限，为目标仓库申请评论写权限或 `mine` 所需读权限，令牌请求排除工作流和代码写权限。App 设置中的 `Workflows: write` 建议在确认其他用途后收回。 |

### 本地验收

- `pnpm install --frozen-lockfile`、`pnpm run typecheck`、`pnpm run build` 通过，构建产物模式 `0755`。
- `pnpm test` 共 18 项通过。覆盖配置优先级、JWT 验签、自动和显式查安装、安装账号及权限校验、跨第 11 页查重，以及 HTTP 500 和 429 时的 GET 和 POST 行为。PR 会话区发送由回环 API 验证。
- `--help` 和 `-h` 退出码为 `0`，空参数退出码为 `2`。非法配置下无凭证预演仍通过。

### GitHub 与 DSH 验收

- 公开仓库的默认分支为 `main`，首次提交 `9c6e31c` 已推送。[仓库](https://github.com/Woisol/wy-gh-bot-cli)
- 用 `env -i "$(command -v node)" dist/cli.js whoami --list-installations` 验证根目录配置。GitHub 返回 `WY-Whale`、`wy-whale[bot]` 和与本机配置一致的 Woisol 安装。
- 验收 Issue 的预演输出 `<!-- wy-gh-bot:issue-1-ba304c79048d6f80 -->`。实发后 REST 返回 `user.login=wy-whale[bot]`、`user.type=Bot`、`performed_via_github_app.slug=wy-whale`，正文末尾与预演标记一致。[Issue #1](https://github.com/Woisol/wy-gh-bot-cli/issues/1) · [首条 Bot 评论](https://github.com/Woisol/wy-gh-bot-cli/issues/1#issuecomment-7227810018)
- 用相同命令重跑，输出 `skip: 已存在同标记评论, 本次跳过`，评论数 `1 → 1`。缩小令牌权限后重新实测 `mine` 和 `skip`，均通过。
- `watch_doctor` 确认插件版本 2.0.2、GitHub 登录正常、仓库可访问。`watch_trace` 记录 `04:45:59` 发现 #1 的 Bot 评论，原因 `observe`，符合只观察模式。
- Web 会话的 `inline` 投递在会话忙碌时顺延。`worker` 模式报 `cannot get property "sessionController" without inject`。独立 Web 窗口返回 HTTP 401，因此改用独立 SDK 会话完成唤醒验收。[触发留言](https://github.com/Woisol/wy-gh-bot-cli/issues/1#issuecomment-7227847667)

首次评论身份与去重可用以下命令复核。

```bash
gh api repos/Woisol/wy-gh-bot-cli/issues/comments/7227810018 \
  --jq '{author:.user.login,type:.user.type,app:.performed_via_github_app.slug,body}'
env -i "$(command -v node)" dist/cli.js comment --repo Woisol/wy-gh-bot-cli --issue 1 \
  --body "验证：wy-gh-bot 以 App 身份发评论"
```

### Superagent 唤醒回执

- 2026-11-28 05:36:42（Asia/Shanghai），安装的 `dsh-session-superagent` 2.0.2 通过 GitHub 轮询识别验收 Issue 的留言，在独立 DSH SDK 会话空闲后投递唤醒。SDK 收到新的输入并执行第 2 轮，监听历史记为 `ok: true`、`numbers: [1]`。仅模型输出和 Web 路由注册使用测试替身。GitHub 请求、监督插件、DSH 消息和 CLI 均走实际实现。
- 被唤醒的会话先暂停测试守，再经固定脚本核验 Woisol 的触发评论并调用 CLI。GitHub REST 确认回帖创建于 05:36:45（Asia/Shanghai），作者为 `wy-whale[bot]`，类型为 `Bot`，正文末尾为 `<!-- wy-gh-bot:wake-7227847667 -->`。用相同事件键重跑返回 `skip`，Issue 评论数保持 `3 → 3`。[唤醒回评](https://github.com/Woisol/wy-gh-bot-cli/issues/1#issuecomment-7228600264)
- 插件在已投递后记录 `Ticket 登记失败（唤醒已送达）：cannot get property "sessionController" without inject`。SDK 测试进程已退出。原 Web 会话的监听配置为 `inline`、`observe:true`、`onlyNewComments:true`，间隔 60 秒，目标为带 `wy-gh-bot:preview` 标签的 Woisol 条目。
- `allowAuthors` 只筛选 Issue 或 PR 的创建者，条目上的 Bot 评论也能触发监听。普通唤醒只显示 `goal` 前 200 字符，GitHub 标题属于外部数据。面向公开仓库启用自动回评时，应在发评前核验评论作者和目标条目，并以评论 ID 作为去重键。

### 2026-11-28 npm 发布

后续要求改为发布 npm 包，替代原计划中不发布 npm 的约定。包名为 `@woisol-g/wy-gh-bot-cli`，命令为 `wy-gh-bot`。Rolldown 输出一个 ESM CLI 文件，Octokit 由 npm 安装。推送与包版本一致的稳定版本标签后，GitHub Actions 构建、测试、试装并发布 npm 压缩包。
