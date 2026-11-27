import assert from "node:assert/strict";
import test from "node:test";
import { buildCommentBody, defaultDedupeKey, hasMarker, markerKey } from "../src/lib/marker.js";

test("默认键按类型、编号和规范化正文稳定生成", () => {
  const key = defaultDedupeKey("issue", 42, "hello");
  assert.equal(key, "issue-42-2cf24dba5fb0a30e");
  assert.equal(key, defaultDedupeKey("issue", 42, "hello\r\n "));
  assert.notEqual(key, defaultDedupeKey("pull", 42, "hello"));
  assert.notEqual(key, defaultDedupeKey("issue", 43, "hello"));
  assert.notEqual(key, defaultDedupeKey("issue", 42, "hello again"));
});

test("构造正文时在末尾单独追加完整 HTML 标记", () => {
  const body = buildCommentBody("第一行  \n第二行 \r\n", "Event:15");
  assert.equal(body, "第一行  \n第二行\n\n<!-- wy-gh-bot:Event:15 -->");
  assert.equal(markerKey(body + "\r\n"), "Event:15");
  assert.equal(hasMarker(body, "Event:15"), true);
});

test("仅匹配完整末尾标记，不匹配相似键或引文", () => {
  assert.equal(hasMarker("hi\n\n<!-- wy-gh-bot:key-12 -->", "key-1"), false);
  assert.equal(hasMarker("hi\n\n<!-- wy-gh-bot:key-1 -->\nmore", "key-1"), false);
  assert.equal(hasMarker("> <!-- wy-gh-bot:key-1 -->", "key-1"), false);
  assert.equal(hasMarker("\x60<!-- wy-gh-bot:key-1 -->\x60", "key-1"), false);
});

test("拒绝包含换行、闭合标记或超长的键", () => {
  for (const key of ["", "bad\nkey", "key\n", "key --> injected", "a".repeat(129)]) {
    assert.throws(() => buildCommentBody("hi", key), /非法的去重键/);
  }
});
