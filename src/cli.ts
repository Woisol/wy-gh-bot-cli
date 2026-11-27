#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createAppOctokit, createClient, getAppIdentity } from "./lib/app.js";
import { parseArgs, positiveInteger, splitRepo, UsageError, type Flags } from "./lib/args.js";
import { ConfigError, loadConfig } from "./lib/config.js";
import { buildCommentBody, defaultDedupeKey, DEDUPE_KEY_PATTERN } from "./lib/marker.js";
import { listMyComments, postComment, type ItemKind } from "./lib/reply.js";

const USAGE = `wy-gh-bot —— 以 GitHub App 的 bot 身份评论 issue/PR

用法:
  ./dist/cli.js whoami [--list-installations]
  ./dist/cli.js comment --repo <owner/name> (--issue <n> | --pr <n>)
                        (--body <text> | --body-file <path>)
                        [--dedupe-key <key>] [--dry-run]
  ./dist/cli.js mine --repo <owner/name> --number <n>

配置: 命令行 > 环境变量 > 当前目录的 config.json
  --config            GH_APP_CONFIG               配置文件路径
  --app-id            GH_APP_ID                   数字 App ID
  --installation-id   GH_APP_INSTALLATION_ID      可选，省略时按仓库自动定位安装
  --key-file          GH_APP_PRIVATE_KEY_FILE     PEM 文件路径
  --private-key       GH_APP_PRIVATE_KEY          内联 PEM，与私钥文件二选一
  --api-url           GH_API_URL                  默认 https://api.github.com
`;

function readBody(flags: Flags): string {
  const file = flags["body-file"];
  const inline = flags.body;
  if ((file === undefined) === (inline === undefined)) {
    throw new UsageError("--body 与 --body-file 必须且只能给一个");
  }
  let body = inline;
  if (file !== undefined) {
    try {
      body = readFileSync(file, "utf8");
    } catch {
      throw new UsageError(`读不到 --body-file：${file}`);
    }
  }
  if (!body?.trim()) throw new UsageError("评论内容不能为空");
  return body;
}

function targetNumber(flags: Flags): { number: number; kind: ItemKind } {
  if ((flags.issue === undefined) === (flags.pr === undefined)) {
    throw new UsageError("--issue 与 --pr 必须且只能给一个");
  }
  const number = positiveInteger(flags.issue ?? flags.pr);
  if (!number) throw new UsageError("--issue / --pr 编号应为正整数");
  return { number, kind: flags.pr === undefined ? "issue" : "pull" };
}

function requireRepo(flags: Flags): string {
  if (!flags.repo) throw new UsageError("缺少 --repo owner/name");
  splitRepo(flags.repo);
  return flags.repo;
}

async function whoami(flags: Flags) {
  const config = loadConfig(flags);
  const app = await createAppOctokit(config);
  const identity = await getAppIdentity(app);
  console.log(`app:          ${identity.name} (id ${identity.id})`);
  console.log(`bot 身份:      ${identity.botLogin}`);
  console.log(`installation: ${config.installationId ?? "未配置，将按仓库自动解析"}${config.installationId ? " (来自配置)" : ""}`);

  if (flags["list-installations"]) {
    const installs = await app.paginate(app.rest.apps.listInstallations, { per_page: 100 });
    if (!installs.length) console.log("  该 App 尚未安装到任何账号");
    for (const inst of installs) {
      const account = inst.account && "login" in inst.account ? inst.account.login : "(未知账号)";
      console.log(`  安装 ${inst.id}: ${account} (${inst.target_type})`);
    }
    if (config.installationId && !installs.some((inst) => inst.id === config.installationId)) {
      throw new ConfigError("配置的 Installation ID 不属于当前 App");
    }
  }
}

async function comment(flags: Flags) {
  const repo = requireRepo(flags);
  const { number, kind } = targetNumber(flags);
  const body = readBody(flags);
  const dedupeKey = flags["dedupe-key"] ?? defaultDedupeKey(kind, number, body);
  if (!DEDUPE_KEY_PATTERN.test(dedupeKey)) {
    throw new UsageError("--dedupe-key 应为 1 至 128 个 ASCII 字符，以字母或数字开头，可用 . _ : -");
  }

  if (flags["dry-run"]) {
    console.log(`[dry-run] POST /repos/${repo}/issues/${number}/comments (kind=${kind})`);
    console.log(`[dry-run] 去重键: ${dedupeKey}`);
    console.log(`--- body ---\n${buildCommentBody(body, dedupeKey)}`);
    return;
  }

  const client = await createClient(loadConfig(flags), repo, kind);
  const result = await postComment({ ...client, repo, number, body, dedupeKey });
  if (result.skipped) {
    console.log("skip: 已存在同标记评论, 本次跳过");
    return;
  }
  console.log(`ok: ${result.htmlUrl} by ${result.author}`);
}

async function mine(flags: Flags) {
  const repo = requireRepo(flags);
  const number = positiveInteger(flags.number);
  if (!number) throw new UsageError("--number 应为正整数");
  const client = await createClient(loadConfig(flags), repo, "read");
  const list = await listMyComments({ ...client, repo, number });
  if (!list.length) console.log("(本工具未在该条上发过评论)");
  for (const c of list) console.log(`#${c.id}\n${c.body}\n`);
}

async function main(): Promise<void> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : "无法解析参数"}`);
    process.exitCode = 2;
    return;
  }
  const { command, flags } = parsed;
  if (flags.help || !command || command === "help") {
    process.stdout.write(USAGE);
    process.exitCode = command || flags.help ? 0 : 2;
    return;
  }
  try {
    if (command === "whoami") return await whoami(flags);
    if (command === "comment") return await comment(flags);
    if (command === "mine") return await mine(flags);
    throw new UsageError(`未知子命令：${command}`);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ConfigError) {
      console.error(`error: ${error.message}`);
      process.exitCode = error instanceof UsageError ? 2 : 1;
      return;
    }
    // 只打印错误摘要。请求对象可能包含令牌、API 返回的正文或头部。
    const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
    const label = command === "comment" ? "评论未确认，请先查阅现有评论再重跑" : "请求失败";
    console.error(`error: ${label}${typeof status === "number" ? ` (HTTP ${status})` : "，请检查网络、App 私钥和配置"}`);
    process.exitCode = 1;
  }
}

await main();
