import { createAppAuth } from "@octokit/auth-app";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";
import { Octokit } from "@octokit/rest";
import { splitRepo } from "./args.js";
import type { AppConfig } from "./config.js";

const USER_AGENT = "wy-gh-bot-cli";
const BotOctokit = Octokit.plugin(retry, throttling);
const MAX_RETRIES = 2;

export async function createAppOctokit(config: AppConfig): Promise<Octokit> {
  const auth = createAppAuth({ appId: config.appId, privateKey: config.privateKey });
  const { token } = await auth({ type: "app" });
  return new Octokit({ auth: token, baseUrl: config.apiUrl, userAgent: USER_AGENT });
}

export async function getAppIdentity(app: Octokit) {
  const { data } = await app.rest.apps.getAuthenticated();
  if (!data?.slug) throw new Error("GitHub 未返回当前 App 的 slug");
  return { id: data.id, name: data.name, botLogin: `${data.slug}[bot]` };
}

export function makeOctokit(token: string, apiUrl: string): Octokit {
  const octokit = new BotOctokit({
    auth: token,
    baseUrl: apiUrl,
    userAgent: USER_AGENT,
    // 403/429 交给 throttling 按 GitHub 的限速头处理。
    retry: { retries: MAX_RETRIES, doNotRetry: [400, 401, 403, 404, 410, 422, 429, 451] },
    throttle: {
      onRateLimit: (seconds, options, _octokit, retryCount) => {
        if (options.method !== "GET" || retryCount >= MAX_RETRIES || seconds > 60) return false;
        console.error(`命中限速，${seconds}s 后重试（第 ${retryCount + 1} 次）`);
        return true;
      },
      onSecondaryRateLimit: (seconds, options, _octokit, retryCount) => {
        if (options.method !== "GET" || retryCount >= MAX_RETRIES || seconds > 60) return false;
        console.error(`命中二级限速，${seconds}s 后重试（第 ${retryCount + 1} 次）`);
        return true;
      },
    },
  });
  // retry 插件会把 request.retries 也用于判断是否重发，不在 GET 上显式设置它。
  octokit.hook.before("request", (options) => {
    if (options.method !== "GET") {
      options.request ??= {};
      options.request.retries = 0;
    }
  });
  return octokit;
}

export async function createClient(config: AppConfig, repo: string): Promise<{
  octokit: Octokit;
  identity: Awaited<ReturnType<typeof getAppIdentity>>;
}> {
  const { owner, name } = splitRepo(repo);
  const app = await createAppOctokit(config);
  const identity = await getAppIdentity(app);
  const installationId = config.installationId ?? (
    await app.rest.apps.getRepoInstallation({ owner, repo: name })
  ).data.id;
  const { data } = await app.rest.apps.createInstallationAccessToken({
    installation_id: installationId,
    repositories: [name],
  });
  return { octokit: makeOctokit(data.token, config.apiUrl), identity };
}
