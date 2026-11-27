import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { positiveInteger, type Flags } from "./args.js";

export interface AppConfig {
  appId: number;
  privateKey: string;
  installationId?: number;
  apiUrl: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function readConfigFile(file: string, explicit: boolean): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if (!explicit && (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new ConfigError(`读不到配置文件：${file}`);
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    // 某些 JSON 错误消息含原文片段，配置可能有内联私钥。
    throw new ConfigError(`配置文件不是合法 JSON：${file}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ConfigError(`配置文件内容应是 JSON 对象：${file}`);
  }
  return data as Record<string, unknown>;
}

function readPrivateKey(inline: unknown, file: unknown, baseDir: string): string {
  if (inline !== undefined && file !== undefined) {
    throw new ConfigError("同一优先级的内联私钥与私钥文件路径只能给一个");
  }
  if (inline !== undefined) {
    if (typeof inline !== "string" || !inline.trim()) throw new ConfigError("内联私钥应为非空字符串");
    return inline;
  }
  if (file === undefined) {
    throw new ConfigError("缺少私钥：设置 config.json 的 privateKeyFile、GH_APP_PRIVATE_KEY_FILE 或 --key-file");
  }
  if (typeof file !== "string" || !file.trim()) throw new ConfigError("私钥文件路径应为非空字符串");
  try {
    const key = readFileSync(resolve(baseDir, file), "utf8");
    if (key.trim()) return key;
  } catch {
    throw new ConfigError(`读不到私钥文件：${file}`);
  }
  throw new ConfigError(`私钥文件为空：${file}`);
}

function normalizeApiUrl(value: unknown): string {
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if ((url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
          !url.username && !url.password && !url.search && !url.hash) {
        return url.href.replace(/\/+$/, "");
      }
    } catch {
      // 统一报错，避免带出可能包含凭证的 URL。
    }
  }
  throw new ConfigError("apiUrl 应为不含认证信息、查询或片段的 HTTPS URL（本机回环允许 HTTP）");
}

export function loadConfig(flags: Flags, env = process.env, cwd = process.cwd()): AppConfig {
  const explicit = flags.config ?? env.GH_APP_CONFIG;
  if (explicit !== undefined && !explicit.trim()) throw new ConfigError("配置文件路径不能为空");
  const path = resolve(cwd, explicit ?? "config.json");
  const file = readConfigFile(path, explicit !== undefined);

  const appId = positiveInteger(flags["app-id"] ?? env.GH_APP_ID ?? file.appId);
  if (!appId) throw new ConfigError("需要正整数 App ID：--app-id / GH_APP_ID / config.json 的 appId");

  const rawInstallationId = flags["installation-id"] ?? env.GH_APP_INSTALLATION_ID ?? file.installationId;
  const installationId = positiveInteger(rawInstallationId);
  if (rawInstallationId !== undefined && !installationId) throw new ConfigError("Installation ID 应为正整数");

  const apiUrl = normalizeApiUrl(flags["api-url"] ?? env.GH_API_URL ?? file.apiUrl ?? "https://api.github.com");
  // 私钥是一组选项，高优先级提供任一种就覆盖低优先级的整组。
  const key = flags["private-key"] !== undefined || flags["key-file"] !== undefined
    ? readPrivateKey(flags["private-key"], flags["key-file"], cwd)
    : env.GH_APP_PRIVATE_KEY !== undefined || env.GH_APP_PRIVATE_KEY_FILE !== undefined
      ? readPrivateKey(env.GH_APP_PRIVATE_KEY, env.GH_APP_PRIVATE_KEY_FILE, cwd)
      : readPrivateKey(file.privateKey, file.privateKeyFile, dirname(path));

  return { appId, privateKey: key, installationId, apiUrl };
}
