import { parseArgs as parseNodeArgs } from "node:util";

const options = {
  help: { type: "boolean", short: "h" },
  config: { type: "string" },
  "app-id": { type: "string" },
  "installation-id": { type: "string" },
  "private-key": { type: "string" },
  "key-file": { type: "string" },
  "api-url": { type: "string" },
  "list-installations": { type: "boolean" },
  repo: { type: "string" },
  issue: { type: "string" },
  pr: { type: "string" },
  number: { type: "string" },
  body: { type: "string" },
  "body-file": { type: "string" },
  "dedupe-key": { type: "string" },
  "dry-run": { type: "boolean" },
} as const;

export function parseArgs(args: string[]) {
  const { values: flags, positionals } = parseNodeArgs({ args, options, allowPositionals: true });
  if (positionals.length > 1) throw new UsageError("只接受一个子命令，请用选项传入参数");
  return { command: positionals[0], flags };
}

export type Flags = ReturnType<typeof parseArgs>["flags"];

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export function positiveInteger(value: unknown): number | undefined {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  return undefined;
}

export function splitRepo(repo: string) {
  const [owner, name, extra] = repo.split("/");
  if (!owner || !name || extra !== undefined || !/^[a-z\d-]+$/i.test(owner) ||
      !/^[a-z\d._-]+$/i.test(name) || name === "." || name === "..") {
    throw new UsageError("仓库名应为 owner/name");
  }
  return { owner, name };
}
