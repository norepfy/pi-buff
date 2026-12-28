import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stagePackage } from "../../scripts/publish.mjs";
import { releaseManifest } from "../../scripts/pack-search.mjs";

test("search releases bind a stable version to its tag and the publishing repository", () => {
  const pkg = { name: "pi-buff-search", version: "0.1.10", repository: { url: "original" } };
  const release = releaseManifest(pkg, "pi-search-v0.1.10");
  assert.deepEqual(releaseManifest(pkg, ""), release);
  assert.equal(release.repository.url, "git+https://github.com/norepfy/pi-buff.git");
  assert.equal(release.repository.directory, "packages/pi-search");
  assert.equal(pkg.repository.url, "original");
  for (const tag of ["v0.1.10", "pi-search-v0.1.1", "pi-search-v0.1.10-beta"])
    assert.throws(() => releaseManifest(pkg, tag), /Expected release tag/);
  assert.throws(() => releaseManifest({ ...pkg, name: "pibuff" }, ""), /pi-buff-search/);
  assert.throws(() => releaseManifest({ ...pkg, version: "0.2.0-rc.1" }, ""), /stable/);
});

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
