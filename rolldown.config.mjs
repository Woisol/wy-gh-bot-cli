import { readFileSync } from "node:fs";
import { defineConfig } from "rolldown";

const { dependencies } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const packages = Object.keys(dependencies);

export default defineConfig({
  input: "src/cli.ts",
  platform: "node",
  external: (id) => packages.some((name) => id === name || id.startsWith(name + "/")),
  output: {
    dir: "dist",
    entryFileNames: "cli.js",
    format: "esm",
    cleanDir: true,
    codeSplitting: false,
  },
});
