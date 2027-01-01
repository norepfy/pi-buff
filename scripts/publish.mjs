import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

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
