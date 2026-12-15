import { cp, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const output = resolve(root, ".output");
const stage = resolve(root, ".azure-functions");

await rm(stage, { recursive: true, force: true });
await mkdir(resolve(stage, "azure/functions"), { recursive: true });
await mkdir(resolve(stage, ".output"), { recursive: true });

for (const [source, destination] of [
  ["azure/functions/host.json", "host.json"],
  ["azure/functions/package.json", "package.json"],
  ["azure/functions/package-lock.json", "package-lock.json"],
  ["azure/functions/index.mjs", "azure/functions/index.mjs"],
  [".output/server", ".output/server"],
  [".output/public", ".output/public"],
]) {
  await cp(resolve(root, source), resolve(stage, destination), { recursive: true });
}

console.log(`Staged Azure Functions package at ${stage}`);
