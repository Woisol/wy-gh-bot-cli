import { createHash } from "node:crypto";

export const MARKER_PREFIX = "wy-gh-bot:";
export const DEDUPE_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
const MARKER_START = `<!-- ${MARKER_PREFIX}`;
const MARKER_END = " -->";

/** 自定义键可使用事件 ID，让触发器改写正文后重跑仍得到同一个键。 */
export function defaultDedupeKey(kind: string, number: number, body: string): string {
  const hash = createHash("sha256").update(body.trimEnd()).digest("hex");
  return `${kind}-${number}-${hash.slice(0, 16)}`;
}

export function buildCommentBody(body: string, dedupeKey: string): string {
  if (!DEDUPE_KEY_PATTERN.test(dedupeKey)) throw new Error("非法的去重键");
  return `${body.trimEnd()}\n\n${MARKER_START}${dedupeKey}${MARKER_END}`;
}

export function markerKey(body: string): string | undefined {
  const trimmed = body.trimEnd();
  const lastLine = trimmed.slice(trimmed.lastIndexOf("\n") + 1);
  if (!lastLine.startsWith(MARKER_START) || !lastLine.endsWith(MARKER_END)) return undefined;

  const key = lastLine.slice(MARKER_START.length, -MARKER_END.length);
  return DEDUPE_KEY_PATTERN.test(key) ? key : undefined;
}

export function hasMarker(existingBody: string, dedupeKey: string): boolean {
  return markerKey(existingBody) === dedupeKey;
}
