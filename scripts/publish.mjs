import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function stagePackage(sourceDir) {
  sourceDir = resolve(sourceDir);
  const manifest = JSON.parse(readFileSync(join(sourceDir, "package.json"), "utf8"));
  if (!existsSync(join(sourceDir, "README.md"))) {
    throw new Error(`${manifest.name} is missing README.md`);
  }

  // Let npm select the files it would publish, then stage them without the
  // localized README so the registry metadata always uses README.md.
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--dry-run", "--json"], {
    cwd: sourceDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }));
  const stage = mkdtempSync(join(tmpdir(), "pibuff-publish-"));
  try {
    for (const { path } of packed.files) {
      if (/^readme(?:\.|$)/i.test(path) && path !== "README.md") continue;
      const source = join(sourceDir, path);
      const target = join(stage, path);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      chmodSync(target, statSync(source).mode);
    }
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  return { stage, manifest, cleanup: () => rmSync(stage, { recursive: true, force: true }) };
}

function main() {
  const args = process.argv.slice(2);
  let source = resolve(fileURLToPath(new URL("..", import.meta.url)));
  if (args[0] === "--package") {
    if (!args[1]) throw new Error("--package requires a directory");
    source = resolve(args[1]);
    args.splice(0, 2);
  }
  const command = args[0] === "stage" ? ["stage", "publish", ...args.slice(1)] : ["publish", ...args];
  const { stage, cleanup } = stagePackage(source);
  try {
    const result = spawnSync("npm", command, { cwd: stage, stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
