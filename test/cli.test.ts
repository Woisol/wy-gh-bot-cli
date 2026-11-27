import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const appId = 101;
const installationId = 202;
const botLogin = "fixture-app[bot]";
const issuePath = "/repos/demo/project/issues/5/comments";
const commentArgs = ["comment", "--repo", "demo/project", "--issue", "5", "--body", "a reply", "--dedupe-key", "evt-5"];
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ format: "pem", type: "pkcs1" });

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "wy-gh-bot-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function invoke(cwd: string, ...args: string[]) {
  try {
    return { ...await run(process.execPath, [cli, ...args], { cwd, env: {}, timeout: 15000 }), code: 0 };
  } catch (error) {
    const result = error as { code?: string | number; stdout?: string; stderr?: string };
    if (typeof result.code !== "number") throw error;
    return { code: result.code, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  }
}

function verifyJwt(request: IncomingMessage) {
  const authorization = request.headers.authorization ?? "";
  assert.match(authorization, /^bearer /i);
  const [header, claims, signature] = authorization.slice(7).split(".");
  assert(header && claims && signature);
  assert.equal(JSON.parse(Buffer.from(header, "base64url").toString()).alg, "RS256");
  const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
  assert.equal(Number(payload.iss), appId);
  const now = Math.floor(Date.now() / 1000);
  assert(payload.iat <= now && payload.exp > now && payload.exp <= now + 600);
  assert(verify("RSA-SHA256", Buffer.from(header + "." + claims), publicKey, Buffer.from(signature, "base64url")));
}

function fixtureComment(id: number, login: string, body: string, viaId?: number) {
  return {
    id, body, html_url: "https://example.test/issuecomment-" + id,
    user: { login, type: login.endsWith("[bot]") ? "Bot" : "User" },
    performed_via_github_app: viaId === undefined ? null : { id: viaId },
  };
}

type StubResult = { data: unknown; status?: number; headers?: Record<string, string> };

async function stubApi(t: TestContext, options: {
  explicitInstallation?: boolean;
  granted?: Record<string, string>;
  owner?: string;
  comments?: (request: IncomingMessage, url: URL, payload: { body?: string }) => StubResult;
} = {}) {
  const calls: string[] = [];
  const errors: unknown[] = [];
  const scopes: unknown[] = [];
  const granted = options.granted ?? { issues: "write", pull_requests: "write", workflows: "write" };
  const installation = { id: installationId, account: { login: options.owner ?? "demo" }, permissions: granted };
  const cwd = tempDir(t);
  let api = "";
  const server = createServer(async (request, response: ServerResponse) => {
    try {
      const url = new URL(request.url ?? "", api);
      assert(url.pathname.startsWith("/api/v3/"));
      const path = url.pathname.slice("/api/v3".length);
      calls.push(request.method + " " + path);
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const payload = raw ? JSON.parse(raw) : {};
      let result: StubResult;
      if (path.startsWith("/app") || path.endsWith("/installation")) {
        verifyJwt(request);
        if (path === "/app") result = { data: { id: appId, name: "Fixture App", slug: "fixture-app" } };
        else if (path === "/app/installations") {
          result = { data: [{ id: installationId, account: { login: "demo" }, target_type: "User" }] };
        } else if (path === "/repos/demo/project/installation" || path === "/app/installations/202") {
          assert.equal(request.method, "GET");
          result = { data: installation };
        } else {
          assert.equal(path, "/app/installations/202/access_tokens");
          assert.equal(request.method, "POST");
          assert.deepEqual(payload.repositories, ["project"]);
          assert(payload.permissions && Object.keys(payload.permissions).length > 0);
          assert(!("workflows" in payload.permissions));
          scopes.push(payload.permissions);
          result = { data: { token: "stub-installation-token" }, status: 201 };
        }
      } else {
        assert.equal(request.headers.authorization, "token stub-installation-token");
        result = options.comments?.(request, url, payload) ?? { data: [] };
      }
      response.writeHead(result.status ?? 200, { "content-type": "application/json", ...result.headers });
      response.end(JSON.stringify(result.data));
    } catch (error) {
      errors.push(error);
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "fixture assertion failed" }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    assert.deepEqual(errors, []);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  api = "http://127.0.0.1:" + address.port + "/api/v3";
  writeFileSync(join(cwd, "config.json"), JSON.stringify({
    appId, privateKey: pem, apiUrl: api,
    ...(options.explicitInstallation === false ? {} : { installationId }),
  }), { mode: 0o600 });
  return { cwd, calls, scopes };
}

test("help、空参数、PR 预演和输入校验，预演不读取无效配置", async (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, "config.json"), "not json");
  for (const flag of ["--help", "-h"]) {
    const result = await invoke(cwd, flag);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /用法/);
  }
  assert.equal((await invoke(cwd)).code, 2);
  writeFileSync(join(cwd, "reply.md"), "正文\n");
  const result = await invoke(cwd, "comment", "--repo=demo/project", "--pr=5", "--body-file=reply.md", "--dry-run");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /\/issues\/5\/comments \(kind=pull\)/);
  assert.match(result.stdout, /正文\n\n<!-- wy-gh-bot:pull-5-[a-f0-9]{16} -->\n$/);
  for (const args of [
    [...commentArgs, "--pr", "5"],
    [...commentArgs, "--body-file", "reply.md"],
    [...commentArgs, "--issue=0"],
    [...commentArgs, "--repo=demo/project/extra"],
    [...commentArgs, "--dedupe-key=bad -->"],
    [...commentArgs, "--dryrun"],
  ]) assert.equal((await invoke(cwd, ...args, "--dry-run")).code, 2);
});

test("whoami 仅读本地配置，用 JWT 查询 App 与安装", async (t) => {
  const { cwd, calls } = await stubApi(t);
  const result = await invoke(cwd, "whoami", "--list-installations");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Fixture App \(id 101\)/);
  assert.match(result.stdout, /fixture-app\[bot\]/);
  assert.match(result.stdout, /安装 202: demo \(User\)/);
  assert.deepEqual(calls, ["GET /app", "GET /app/installations"]);
});

test("自动定位安装，忽略其他作者冒用标记，发评后重跑跳过，mine 只报当前 App", async (t) => {
  const marker = "<!-- wy-gh-bot:evt-5 -->";
  const records = [fixtureComment(1, "someone", marker, appId), fixtureComment(2, "other-app[bot]", marker, 303)];
  const { cwd, calls, scopes } = await stubApi(t, {
    explicitInstallation: false,
    comments(request, url, payload) {
      assert(url.pathname.endsWith(issuePath));
      if (request.method === "GET") return { data: records };
      assert.equal(request.method, "POST");
      assert.equal(payload.body, "a reply\n\n" + marker);
      const created = fixtureComment(3, botLogin, payload.body, appId);
      records.push(created);
      return { data: created, status: 201 };
    },
  });
  const first = await invoke(cwd, ...commentArgs);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /ok: .* by fixture-app\[bot\]/);
  assert.deepEqual(calls.slice(0, 5), [
    "GET /app", "GET /repos/demo/project/installation", "POST /app/installations/202/access_tokens",
    "GET " + issuePath, "POST " + issuePath,
  ]);
  const again = await invoke(cwd, ...commentArgs, "--body=rewritten retry");
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /^skip:/);
  assert.equal(calls.filter((call) => call === "POST " + issuePath).length, 1);
  const mine = await invoke(cwd, "mine", "--repo=demo/project", "--number=5");
  assert.equal(mine.code, 0, mine.stderr);
  assert.doesNotMatch(mine.stdout, /^#[12]\b/m);
  assert.match(mine.stdout, /^#3\na reply\n/);
  assert.deepEqual(scopes, [{ issues: "write" }, { issues: "write" }, { issues: "read", pull_requests: "read" }]);
});

test("PR 实发只请求 Pull requests 写权限，仍使用 issue 会话区接口", async (t) => {
  const { cwd, calls, scopes } = await stubApi(t, {
    granted: { pull_requests: "write", workflows: "write" },
    comments(request, url, payload) {
      assert(url.pathname.endsWith(issuePath));
      if (request.method === "GET") return { data: [] };
      assert.equal(request.method, "POST");
      assert.equal(payload.body, "PR reply\n\n<!-- wy-gh-bot:pr-5 -->");
      return { data: fixtureComment(1, botLogin, payload.body, appId), status: 201 };
    },
  });
  const result = await invoke(cwd, "comment", "--repo=demo/project", "--pr=5", "--body=PR reply", "--dedupe-key=pr-5");
  assert.equal(result.code, 0, result.stderr);
  assert(calls.includes("GET /app/installations/202"));
  assert.deepEqual(scopes, [{ pull_requests: "write" }]);
});

test("安装账号与仓库所有者不符时，在签发令牌前失败", async (t) => {
  const { cwd, calls, scopes } = await stubApi(t, { owner: "other" });
  const result = await invoke(cwd, ...commentArgs);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /安装账号与目标仓库所有者/);
  assert.deepEqual(calls, ["GET /app", "GET /app/installations/202"]);
  assert.deepEqual(scopes, []);
});

test("仅有读取权限时，在签发写令牌前提示缺少权限", async (t) => {
  const { cwd, calls, scopes } = await stubApi(t, { granted: { issues: "read", workflows: "write" } });
  const result = await invoke(cwd, ...commentArgs);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Issues 或 Pull requests 的写入权限/);
  assert.deepEqual(calls, ["GET /app", "GET /app/installations/202"]);
  assert.deepEqual(scopes, []);
});

test("第 11 页存在同 App 标记时，停止扫描并跳过发送", async (t) => {
  let pageCount = 0;
  const { cwd, calls } = await stubApi(t, {
    comments(request, url) {
      assert.equal(request.method, "GET");
      pageCount++;
      const page = Number(url.searchParams.get("page") ?? "1");
      assert.equal(page, pageCount);
      if (page === 11) return { data: [fixtureComment(7, botLogin, "old\n\n<!-- wy-gh-bot:evt-5 -->")] };
      url.searchParams.set("page", String(page + 1));
      return { data: [fixtureComment(page, "someone", "a comment")], headers: { link: "<" + url + '>; rel="next"' } };
    },
  });
  const result = await invoke(cwd, ...commentArgs);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^skip:/);
  assert.equal(pageCount, 11);
  assert(!calls.includes("POST " + issuePath));
});

test("GET 遭遇 HTTP 500 后重试，POST 遇到 HTTP 500 不重发", async (t) => {
  let reads = 0;
  let stored: ReturnType<typeof fixtureComment> | undefined;
  const { cwd, calls } = await stubApi(t, {
    comments(request, _url, payload) {
      if (request.method === "GET") {
        return ++reads === 1 ? { data: { message: "temporary" }, status: 500 } : { data: stored ? [stored] : [] };
      }
      assert(payload.body);
      stored = fixtureComment(3, botLogin, payload.body, appId);
      return { data: { message: "synthetic response error" }, status: 500 };
    },
  });
  const failed = await invoke(cwd, ...commentArgs);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /HTTP 500/);
  assert.doesNotMatch(failed.stderr, /synthetic response error/);
  assert.equal(reads, 2);
  assert.equal(calls.filter((call) => call === "POST " + issuePath).length, 1);
  const again = await invoke(cwd, ...commentArgs);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /^skip:/);
  assert.equal(calls.filter((call) => call === "POST " + issuePath).length, 1);
});

test("主限速重试 GET，二级限速拒绝重试 POST", async (t) => {
  let reads = 0;
  const { cwd, calls } = await stubApi(t, {
    comments(request) {
      if (request.method === "POST") {
        return { data: { message: "You have exceeded a secondary rate limit" }, status: 429, headers: { "retry-after": "1" } };
      }
      if (++reads > 1) return { data: [] };
      return {
        data: { message: "API rate limit exceeded" }, status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) - 2) },
      };
    },
  });
  const result = await invoke(cwd, ...commentArgs);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /命中限速/);
  assert.match(result.stderr, /HTTP 429/);
  assert.equal(reads, 2);
  assert.equal(calls.filter((call) => call === "POST " + issuePath).length, 1);
});
