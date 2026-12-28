import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stagePackage } from "../../scripts/publish.mjs";

test("release staging publishes only the English README", t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-publish-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({
    name: "demo", version: "1.0.0", files: ["cli/*.mjs", "README.zh.md"],
  }));
  writeFileSync(join(root, "README.md"), "English\n");
  writeFileSync(join(root, "README.zh.md"), "中文\n");
  mkdirSync(join(root, "cli"));
  writeFileSync(join(root, "cli/demo.mjs"), "export {};\n");

  const { stage, cleanup } = stagePackage(root);
  t.after(cleanup);
  assert.equal(readFileSync(join(stage, "README.md"), "utf8"), "English\n");
  assert.ok(!existsSync(join(stage, "README.zh.md")));
  assert.ok(existsSync(join(stage, "cli/demo.mjs")));
  assert.ok(existsSync(join(stage, "package.json")));
});
