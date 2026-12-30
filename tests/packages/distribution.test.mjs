import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import test from "node:test";
import { marked } from "marked";
import { parseHTML } from "linkedom";

// Pi's Git installer clones the repository, not just the npm files.
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const packages = join(import.meta.dirname, "../../packages");

test("English and Chinese READMEs link to each other and use tracked local images", () => {
  const root = join(packages, "..");
  const files = new Set(git(root, "ls-files", "--recurse-submodules").split("\n"));
  // Also validate new skill docs in a working tree before staging them.
  const newDocs = git(root, "ls-files", "--others", "--exclude-standard", "--", "skills/*/README*.md");
  if (newDocs) for (const path of newDocs.split("\n")) files.add(path);
  for (const path of files) {
    // Discover projects even when both translations are missing.
    if (/^(?:package\.json|packages\/[^/]+\/package\.json|skills\/[^/]+\/SKILL\.md)$/.test(path)) {
      const readme = posix.join(posix.dirname(path), "README.md");
      assert.ok(files.has(readme), "Missing README: " + readme);
    }
    if (!/(^|\/)README(?:\.zh)?\.md$/.test(path)) continue;
    const dir = posix.dirname(path);
    const other = path.endsWith(".zh.md") ? "README.md" : "README.zh.md";
    const doc = readFileSync(join(root, path), "utf8");
    if (path === "skills/bitter-lesson/README.md") {
      assert.ok(!files.has(posix.join(dir, "README.zh.md")), path + " must stay English-only");
    } else {
      assert.ok(files.has(posix.join(dir, other)), path + " has no " + other);
      const { document } = parseHTML(marked.parse(doc));
      const base = new URL(path, "https://docs.invalid/");
      const target = new URL(other, base);
      assert.ok([...document.querySelectorAll("a[href]")].some(anchor => {
        const link = URL.parse(anchor.getAttribute("href"), base);
        return link?.origin === target.origin && link.pathname === target.pathname;
      }), path + " must link to " + other);
    }
    for (const [, src] of doc.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) {
      if (!src.includes(":")) assert.ok(files.has(posix.join(dir, src)), path + ": missing " + src);
    }
  }
});

for (const entry of git(packages, "ls-files", "--stage").split("\n")) {
  if (!entry.startsWith("160000 ")) continue;
  const name = entry.split("\t")[1];
  test(name + " only tracks files needed for distribution", () => {
    const dir = join(packages, name);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.deepEqual(Object.keys(pkg.devDependencies ?? {}), []);
    const allowed = new Set([...pkg.files, ".gitattributes", ".gitignore", "LICENSE", "README.md",
      "README.zh.md", "CHANGELOG.md", "package.json", "package-lock.json"]);
    const tracked = git(dir, "ls-files").split("\n").filter(path => existsSync(join(dir, path)));
    const extra = tracked.filter(path => !allowed.has(path.split("/")[0]) ||
      /\.(?:test|spec)\.[cm]?[jt]s$/.test(path));
    assert.deepEqual(extra, [], "Move development files to tests/packages/" + name + ": " + extra.join(", "));
  });
}
