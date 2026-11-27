import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parseArgs } from "../src/lib/args.js";
import { loadConfig } from "../src/lib/config.js";

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "wy-gh-bot-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const parse = (...args: string[]) => parseArgs(args).flags;

test("默认 config.json 使用当前目录并接受数字或字符串 ID", (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, "config.json"), JSON.stringify({ appId: 101, installationId: "202", privateKey: "fixture" }));
  assert.deepEqual(loadConfig(parse(), {}, cwd), {
    appId: 101, installationId: 202, privateKey: "fixture", apiUrl: "https://api.github.com",
  });
});

test("命令行优先于环境变量，私钥来源按组覆盖", (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, "config.json"), JSON.stringify({
    appId: 1, installationId: 2, privateKeyFile: "never-read.fixture", apiUrl: "https://config.example/api/v3",
  }));
  writeFileSync(join(cwd, "flag.fixture"), "from-flag\n");
  const env = { GH_APP_ID: "3", GH_APP_PRIVATE_KEY: "from-env", GH_API_URL: "https://env.example/api/v3/" };
  const base = loadConfig(parse(), env, cwd);
  assert.equal(base.appId, 3);
  assert.equal(base.privateKey, "from-env");
  assert.equal(base.apiUrl, "https://env.example/api/v3");

  assert.deepEqual(loadConfig(parse("--app-id=4", "--key-file", "flag.fixture", "--api-url=https://api.example/"), env, cwd), {
    appId: 4, installationId: 2, privateKey: "from-flag\n", apiUrl: "https://api.example",
  });
  assert.throws(() => loadConfig(parse("--private-key", "fixture", "--key-file", "flag.fixture"), env, cwd), /只能给一个/);
  assert.throws(() => loadConfig(parse(), { ...env, GH_APP_PRIVATE_KEY_FILE: "flag.fixture" }, cwd), /只能给一个/);
});

test("显式配置内的相对私钥路径随配置文件解析", (t) => {
  const cwd = tempDir(t);
  mkdirSync(join(cwd, "cfg"));
  writeFileSync(join(cwd, "cfg", "key.fixture"), "relative fixture");
  writeFileSync(join(cwd, "cfg", "alt.json"), JSON.stringify({ appId: 1, privateKeyFile: "./key.fixture" }));
  assert.equal(loadConfig(parse("--config=cfg/alt.json"), { GH_APP_CONFIG: "ignored.json" }, cwd).privateKey, "relative fixture");
  assert.equal(loadConfig(parse(), { GH_APP_CONFIG: "cfg/alt.json" }, cwd).privateKey, "relative fixture");
  assert.throws(() => loadConfig(parse("--config", "missing.json"), {}, cwd), /读不到配置文件/);
});

test("默认配置缺失时可以完全使用环境变量", (t) => {
  const cwd = tempDir(t);
  const config = loadConfig(parse(), { GH_APP_ID: "8", GH_APP_PRIVATE_KEY: "env-only" }, cwd);
  assert.equal(config.appId, 8);
  assert.equal(config.privateKey, "env-only");
  assert.equal(config.installationId, undefined);
});

test("校验 JSON、ID、API URL 并避免在解析错误中回显配置正文", (t) => {
  const cwd = tempDir(t);
  const path = join(cwd, "config.json");
  writeFileSync(path, "do-not-include-fixture-text");
  assert.throws(() => loadConfig(parse(), {}, cwd), (error) => {
    assert.match(String(error), /不是合法 JSON/);
    assert.doesNotMatch(String(error), /do-not-include-fixture-text/);
    return true;
  });
  writeFileSync(path, "[]");
  assert.throws(() => loadConfig(parse(), {}, cwd), /应是 JSON 对象/);
  writeFileSync(path, JSON.stringify({ appId: 1, privateKey: "fixture" }));
  for (const value of ["0", "-1", "1.2", "9007199254740992", "abc"]) {
    assert.throws(() => loadConfig(parse("--app-id=" + value), {}, cwd), /正整数 App ID/);
    assert.throws(() => loadConfig(parse("--installation-id=" + value), {}, cwd), /Installation ID 应为正整数/);
  }
  assert.throws(() => loadConfig(parse("--api-url=http://example.org"), {}, cwd), /HTTPS URL/);
  assert.throws(() => loadConfig(parse("--api-url=https://u:pass@example.org"), {}, cwd), /HTTPS URL/);
});
