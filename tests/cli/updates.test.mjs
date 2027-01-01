import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { checkUpdate, update } from "../../cli/updates.mjs";
import { installationScopes } from "../../cli/install.mjs";
import { removedResources, updateFile } from "../../cli/files.mjs";
import { installFakeNpx } from "./fake-npx.mjs";
import { picker } from "../../cli/ui.mjs";

const repo = "github.com/example/demo";
const source = "git:" + repo;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pibuff-update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const home = join(root, "home");
  const global = join(home, "agent");
  const kit = join(root, "kit");
  const catalog = join(root, "catalog");
  const upstream = join(root, "upstream");
  const settings = join(cwd, ".pi/settings.json");
  const checkout = join(cwd, ".pi/git", repo);
  const skill = join(cwd, ".agents/skills/demo/SKILL.md");
  const prompt = join(cwd, ".pi/prompts/demo.md");
  const env = {
    ...process.env, HOME: home, PI_CODING_AGENT_DIR: global, XDG_STATE_HOME: "", XDG_CACHE_HOME: join(root, "cache"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_ALLOW_PROTOCOL: "file",
  };
  const bin = join(root, "bin");
  installFakeNpx(bin, { sourceRoot: catalog });
  env.PATH = bin + ":" + env.PATH;
  env.PI_LOG = join(root, "pi.log");
  // Like Pi, update matches both scopes unless the other one is hidden.
  writeFileSync(join(bin, "pi"), `#!/bin/sh
set -e
echo "$@" >> "$PI_LOG"
if [ "$1" = install ]; then
  [ "$2" = --local ] && [ "$3" = --approve ]
  printf '{"packages":["%s"]}\n' "$4" > .pi/settings.json
  exit 0
fi
if [ "$2" = --approve ]; then
  echo "$PI_CODING_AGENT_DIR" > "$PI_LOG.dir"
  cp "$PI_CODING_AGENT_DIR/settings.json" "$PI_LOG.settings"
fi
[ "$1" = update ] || exit 4
if [ -n "$PI_FAIL" ]; then echo "Pi refused" >&2; exit 5; fi
for dir in "$PI_CODING_AGENT_DIR" .pi; do
  if [ "$dir" = .pi ] && [ "$2" = --no-approve ]; then continue; fi
  [ -d "$dir/git/${repo}" ] || continue
  git -C "$dir/git/${repo}" pull --ff-only -q
done
echo "Pi result"
`, { mode: 0o755 });
  env.FAKE_NPX_SOURCE = catalog;
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim();
  function run(...args) {
    const result = spawnSync(process.execPath, [join(kit, "cli/pibuff.mjs"), ...args], {
      env, cwd, encoding: "utf8", timeout: 5000,
    });
    assert.ifError(result.error);
    return result;
  }
  function keys(args, prompt, input) {
    const steps = Array.isArray(prompt) ? prompt : [[prompt, input]];
    // Exercise Clack's real key handling with pipes in place of a terminal.
    const tty = "process.stdin.isTTY = process.stdout.isTTY = true; process.stdin.setRawMode = () => {}; process.stdout.columns = 100;";
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(tty),
        join(kit, "cli/pibuff.mjs"), ...args], { cwd, env, timeout: 5000 });
      let output = "", step = 0;
      child.stdin.on("error", reject);
      child.stdout.on("data", chunk => {
        output += chunk;
        if (step < steps.length && output.includes(steps[step][0])) {
          const [, text] = steps[step++];
          if (step === steps.length) child.stdin.end(text);
          else child.stdin.write(text);
        }
      });
      child.stderr.on("data", chunk => { output += chunk; });
      child.on("error", reject);
      child.on("close", (code, signal) => {
        try {
          assert.equal(code, 0, `${signal ?? ""}\n${output}`);
          assert.equal(step, steps.length, output);
          resolve(output);
        } catch (error) { reject(error); }
      });
    });
  }
  function ok(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  for (const dir of [cwd, home, upstream, join(catalog, "skills/demo"), join(catalog, "prompts")]) mkdirSync(dir, { recursive: true });
  cpSync("cli", join(kit, "cli"), { recursive: true });
  symlinkSync(resolve("node_modules"), join(kit, "node_modules"), "dir");
  writeFileSync(join(kit, "package.json"), JSON.stringify({ repository: pathToFileURL(catalog).href }));
  git(catalog, "init", "-q", "-b", "main");
  writeFileSync(join(catalog, ".gitmodules"), `[submodule "demo"]
path = packages/demo
url = https://${repo}.git
`);
  git(root, "config", "--global", "user.email", "test@example.com");
  git(root, "config", "--global", "user.name", "Test");
  git(root, "config", "--global", "url." + upstream + ".insteadOf", "https://" + repo);
  git(upstream, "init", "-q", "-b", "main");
  function publish(modules) {
    if (modules !== undefined) writeFileSync(join(catalog, ".gitmodules"), modules);
    git(catalog, "add", ".");
    git(catalog, "commit", "-qm", "catalog");
  }
  function release(version) {
    writeFileSync(join(catalog, "skills/demo/SKILL.md"), version);
    writeFileSync(join(catalog, "prompts/demo.md"), version);
    publish();
    writeFileSync(join(upstream, "index.js"), version);
    git(upstream, "add", ".");
    git(upstream, "commit", "-qm", version);
  }
  release("old");
  ok("--project", "--skill", "demo", "--prompt", "*", "-y");
  git(cwd, "clone", "-q", "https://" + repo, checkout);
  writeFileSync(settings, JSON.stringify({ theme: "dark", packages: [{ source, skills: [] }] }));
  release("new");
  return { cwd, home, global, catalog, publish, checkout, settings, skill, prompt, git, run, keys, ok, upstream, env };
}

test("install confirmation needs explicit approval before installing or trusting project files", async t => {
  const { keys, settings, prompt, env } = fixture(t);
  const original = '{"theme":"dark","packages":[]}';
  writeFileSync(settings, original);
  rmSync(prompt);
  const args = ["--project", "--package", "demo", "--prompt", "demo"];
  await keys(args, "Trust project files", "\r\r");
  assert.equal(readFileSync(settings, "utf8"), original);
  assert.ok(!existsSync(prompt));
  assert.ok(!existsSync(env.PI_LOG));

  await keys(args, "Trust project files", "\x1b[D\r");
  assert.equal(readFileSync(prompt, "utf8"), "new");
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).packages, [source]);
  assert.equal(readFileSync(env.PI_LOG, "utf8"), `install --local --approve ${source}\n`);
});

test("interactive manage preselects scope installs, allows unchecking all, previews paths and removes only on confirm", async t => {
  const { keys, settings, skill, prompt, env } = fixture(t);
  const pi = join(dirname(env.PI_LOG), "bin/pi");
  writeFileSync(pi, `#!/bin/sh
set -e
echo "$@" >> "$PI_LOG"
[ "$1" = remove ] && [ "$2" = --local ] && [ "$3" = --approve ] || exit 4
printf '{"theme":"dark","packages":[]}\n' > .pi/settings.json
`, { mode: 0o755 });
  // Match installed prompt content so only the differing-prompt check is separate.
  // Project picker has skills/demo (checked), prompts/demo (unchecked, differing), packages/demo (checked).
  const uncheckAll = " \x1b[B\x1b[B \r";

  // Decline at confirmation (default No): preview exact paths and remove nothing.
  const declined = await keys(["--project"], [
    ["Check to install, uncheck to uninstall", uncheckAll],
    ["Trust project files", "\r"],
  ]);
  assert.match(declined, /Uninstall · Project/);
  assert.match(declined, /Skills · demo \(installed\)/);
  assert.ok(declined.includes(dirname(skill)), declined);
  assert.match(declined, /Packages · demo \(registered\)/);
  assert.ok(declined.includes(settings), declined);
  assert.ok(existsSync(skill));
  assert.equal(readFileSync(prompt, "utf8"), "old");
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).packages.map(p => p.source ?? p), [source]);
  assert.ok(!existsSync(env.PI_LOG));

  // Confirm (Yes): remove unchecked skill and package, leave differing prompt untouched.
  const confirmed = await keys(["--project"], [
    ["Check to install, uncheck to uninstall", uncheckAll],
    ["Trust project files", "\x1b[D\r"],
  ]);
  assert.match(confirmed, /skills\/demo — uninstalled/);
  assert.match(confirmed, /packages\/demo — uninstalled/);
  assert.ok(!existsSync(skill));
  assert.equal(readFileSync(prompt, "utf8"), "old");
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).packages, []);
  assert.equal(readFileSync(env.PI_LOG, "utf8"), `remove --local --approve ${source}\n`);
});

for (const flags of [[], ["--all"], ["--project"], ["--project", "--all"]]) {
  test(`interactive ${["update", ...flags].join(" ")} preselects skills and packages but not prompts`, async t => {
    const { keys, git, checkout, upstream, skill, prompt, env } = fixture(t);
    await keys(["update", ...flags], "Select updates to apply", "\r");
    assert.equal(readFileSync(skill, "utf8"), "new");
    assert.equal(readFileSync(prompt, "utf8"), "old");
    assert.equal(git(checkout, "rev-parse", "HEAD"), git(upstream, "rev-parse", "HEAD"));
    assert.equal(readFileSync(env.PI_LOG, "utf8"), `update --approve ${source}\n`);
  });
}

test("interactive updates allow deselecting the last item and preselect explicit prompts", async t => {
  const { keys, git, checkout, skill, prompt, env } = fixture(t);
  const head = git(checkout, "rev-parse", "HEAD");
  await keys(["update", "--project", "--package", "demo"], "Select updates to apply", " \r");
  assert.equal(git(checkout, "rev-parse", "HEAD"), head);
  assert.ok(!existsSync(env.PI_LOG));

  await keys(["update", "--project", "--prompt", "demo"], "Select updates to apply", "\r");
  assert.equal(readFileSync(prompt, "utf8"), "new");
  assert.equal(readFileSync(skill, "utf8"), "old");
  assert.ok(!existsSync(env.PI_LOG));
});

function cachedFixture(t) {
  const ctx = fixture(t);
  const { git, upstream, env } = ctx;
  ctx.ok("--help");

  // Count connections at a local Git server, not commands or requested ref names.
  const root = dirname(upstream);
  git(root, "config", "--global", "--rename-section", "url." + upstream, "url.demo:repo");
  env.GIT_ALLOW_PROTOCOL = "file:ssh";
  env.GIT_SSH_COMMAND = "demo-ssh";
  env.GIT_SSH_VARIANT = "simple";
  env.DEMO_REMOTE = upstream;
  env.CONTACTS = join(root, "contacts");
  writeFileSync(join(root, "bin/demo-ssh"), `#!/bin/sh
printf . >> "$CONTACTS.$1"
case "$1:$DEMO_MODE" in
  demo:fail) echo "demo unavailable" >&2; exit 1 ;;
  demo:hang) exec sleep 8 ;;
esac
exec git upload-pack "$DEMO_REMOTE"
`, { mode: 0o755 });
  const contacts = (host = "demo") => statSync(env.CONTACTS + "." + host, { throwIfNoEntry: false })?.size ?? 0;
  return { ...ctx, contacts };
}

function scopeReport(report, scope) {
  return report.split(/(?=\b(?:Project|Global)\b)/).filter(s => s.startsWith(scope)).join("\n");
}

function checkBoth(ctx, selector, maxContacts, expected) {
  const installed = () => [snapshot(ctx.cwd), snapshot(ctx.global)];
  const before = installed();
  const start = ctx.contacts();
  const result = ctx.run("check", "--package", selector);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(installed(), before);
  for (const [scope, status] of Object.entries(expected)) {
    const section = scopeReport(result.stdout, scope);
    assert.ok(section.includes("packages/demo"), result.stdout);
    assert.deepEqual(section.match(/\b(?:update available|current)\b/g), [status], result.stdout);
  }
  const count = ctx.contacts() - start;
  assert.ok(count <= maxContacts, `Remote connections: ${count}, budget: ${maxContacts}`);
  return result;
}

test("different local HEADs share a remote tip without sharing the update verdict", t => {
  const ctx = cachedFixture(t);
  cpSync(join(ctx.cwd, ".pi"), ctx.global, { recursive: true });
  ctx.git(join(ctx.global, "git", repo), "pull", "--ff-only", "-q");
  checkBoth(ctx, "*", 1, { Project: "update available", Global: "current" });
});

test("offline catalog fallback still checks each scope's live tracking ref", t => {
  const ctx = cachedFixture(t);
  const { cwd, global, upstream, catalog, checkout, git } = ctx;
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  git(upstream, "branch", "feature/test");
  git(checkout, "fetch", "-q", "origin");
  git(checkout, "branch", "--set-upstream-to=origin/feature/test");
  // Both local tracking tips are stale, in opposite directions.
  git(upstream, "branch", "-f", "feature/test", "HEAD~1");
  rmSync(catalog, { recursive: true });
  const result = checkBoth(ctx, "demo", 2, { Project: "current", Global: "update available" });
  assert.match(result.stderr, /cached catalog/i);

  git(upstream, "branch", "-f", "feature/test", "main");
  checkBoth(ctx, "demo", 2, { Project: "update available", Global: "update available" });
});

test("unselected packages cost no remote calls; a failed check blocks the selected update", t => {
  const { env, contacts, ok, run } = cachedFixture(t);
  ok("check", "--help");
  ok("check", "-g");
  ok("check", "-p", "--prompt", "*");
  ok("--project", "--package", "demo", "-y");
  assert.equal(run("check", "-p", "-g").status, 1);
  assert.equal(run("update").status, 1);
  assert.equal(contacts(), 0);

  assert.ok(!existsSync(env.PI_LOG), "named reinstall skips an existing registration");
  env.DEMO_MODE = "fail";
  const result = run("update", "-p", "-y", "--package", "demo");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /demo unavailable/);
  assert.ok(contacts() <= 1);
  assert.ok(!existsSync(env.PI_LOG));
});

test("a refreshed source supersedes an unresponsive cached source", t => {
  const { env, git, settings, checkout, upstream, publish, ok, contacts } = cachedFixture(t);
  const other = "github.com/example/replacement";
  git(upstream, "config", "--global", "url.replacement:repo.insteadOf", "https://" + other);
  git(upstream, "clone", "-q", upstream, join(dirname(checkout), "replacement"));
  writeFileSync(settings, JSON.stringify({ packages: [source, "git:" + other] }));
  publish(`[submodule "demo"]\npath = packages/demo\nurl = https://${other}.git\n`);
  env.DEMO_MODE = "hang";
  assert.match(ok("check", "-p", "--package", "demo"), /packages\/demo.*current/);
  assert.ok(contacts() <= 1 && contacts("replacement") <= 1);
});

test("a removed extension's failed lookup cannot override the refreshed catalog", t => {
  const { env, publish, run, contacts } = cachedFixture(t);
  env.DEMO_MODE = "fail";
  publish("");
  const result = run("check", "--project");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /packages\/demo|demo unavailable/);
  assert.ok(contacts() <= 1);
});

function snapshot(root) {
  return readdirSync(root, { recursive: true }).sort().map(file => {
    const path = join(root, file);
    const stat = statSync(path);
    return [file, stat.mtimeMs, stat.isFile() && readFileSync(path)];
  });
}

test("check is read-only; selective then bulk updates are scoped and idempotent", t => {
  const { cwd, checkout, settings, skill, prompt, ok, global, env } = fixture(t);
  const config = readFileSync(settings, "utf8");
  function checkProject(...pending) {
    const before = snapshot(cwd);
    const report = ok("check", "--project");
    assert.deepEqual(snapshot(cwd), before);
    for (const kind of ["skills", "prompts", "packages"]) {
      const status = pending.includes(kind) ? "update available" : "current";
      assert.match(report, new RegExp(kind + "/demo.*" + status));
    }
    return before;
  }
  checkProject("skills", "prompts", "packages");
  assert.match(ok("check", "--global"), /No installed/);
  assert.ok(!existsSync(global));
  assert.match(ok("update", "--project", "--skill", "*", "-y"), /skills\/demo — updated/);
  assert.equal(readFileSync(skill, "utf8"), "new");
  assert.equal(readFileSync(prompt, "utf8"), "old");
  checkProject("prompts", "packages");
  const allResult = ok("update", "--project", "--all", "-y");
  assert.match(allResult, /prompts\/demo — skipped: no lockfile \(use update -p --prompt demo -y\)/);
  assert.match(allResult, /packages\/demo — Pi result/);
  assert.doesNotMatch(allResult, /skills\/demo/);
  assert.equal(readFileSync(prompt, "utf8"), "old");
  const result = ok("update", "--project", "--yes");
  assert.match(result, /prompts\/demo — skipped: no lockfile/);
  assert.doesNotMatch(result, /— updated/);
  assert.equal(readFileSync(prompt, "utf8"), "old");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(settings, "utf8"), config);
  assert.match(ok("update", "--project", "--prompt", "demo", "--yes"), /prompts\/demo — updated/);
  assert.equal(readFileSync(prompt, "utf8"), "new");
  const after = checkProject();
  rmSync(env.PI_LOG);
  env.FAKE_NPX_LOG = join(env.HOME, "npx.log");
  const current = ok("update", "--project", "--all", "-y");
  assert.match(current, /No updates to apply/);
  assert.doesNotMatch(current, /(?:packages|skills|prompts)\/demo/);
  assert.ok(!existsSync(env.PI_LOG));
  const calls = readFileSync(env.FAKE_NPX_LOG, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.map(args => args[args.indexOf("skills") + 1]), ["check"]);
  assert.deepEqual(snapshot(cwd), after);
});

test("a global update does not touch a project checkout of the same extension", t => {
  const { cwd, checkout, global, ok } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const before = snapshot(cwd);
  assert.match(ok("update", "-g", "--package", "*", "-y"), /packages\/demo — Pi result/);
  assert.equal(readFileSync(join(global, "git", repo, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "old");
  assert.match(ok("check", "-p", "--package", "demo"), /update available/);
  assert.deepEqual(snapshot(cwd), before);
});

test("check and update without scope cover both project and global scopes", t => {
  const { cwd, checkout, global, ok } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const report = ok("check");
  assert.match(scopeReport(report, "Project"), /skills\/demo.*update available/);
  assert.match(scopeReport(report, "Global"), /packages\/demo.*update available/);
  const result = ok("update", "-y");
  assert.match(result, /\[Project\] skills\/demo — updated/);
  assert.match(result, /prompts\/demo — skipped: no lockfile \(use update -p --prompt demo -y\)/);
  assert.match(result, /prompts\/demo — skipped: no lockfile \(use update -g --prompt demo -y\)/);
  assert.equal(result.match(/prompts\/demo — skipped: no lockfile/g)?.length, 2, result);
  assert.match(result, /\[Project\] packages\/demo — Pi result/);
  assert.match(result, /\[Global\] packages\/demo — Pi result/);
  assert.equal(readFileSync(join(cwd, ".pi/prompts/demo.md"), "utf8"), "old");
  assert.equal(readFileSync(join(global, "prompts/demo.md"), "utf8"), "old");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(join(global, "git", repo, "index.js"), "utf8"), "new");
});

test("project Pi update isolates matching global registration; only Pi writes the checkout", t => {
  const { cwd, checkout, global, settings, ok, env } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const before = snapshot(global);
  writeFileSync(settings, JSON.stringify({ packages: [source + "@feature/branch"] }));
  writeFileSync(join(checkout, "personal"), "local");
  assert.match(ok("check", "-p", "--package", "*"), /ref managed by Pi/);
  assert.ok(!existsSync(env.PI_LOG));
  assert.match(ok("update", "-p", "--package", "*", "-y"), /Pi result/);
  assert.equal(readFileSync(env.PI_LOG, "utf8"), `update --approve ${source}@feature/branch\n`);
  assert.deepEqual(snapshot(global), before);
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.ok(!existsSync(join(checkout, ".git/pibuff-update.json")));
});

test("a project autoload override belongs to Global; do not install another copy", t => {
  const { checkout, settings, global, ok, env } = fixture(t);
  rmSync(checkout, { recursive: true });
  mkdirSync(global);
  writeFileSync(join(global, "settings.json"), JSON.stringify({ packages: [source + "@v1"] }));
  writeFileSync(settings, JSON.stringify({ packages: [{ source, autoload: false, extensions: [] }] }));
  assert.match(ok("check", "-p", "--package", "*"), /managed by Global/);
  assert.match(ok("update", "-p", "--package", "*", "-y"), /skipped: managed by Global/);
  assert.ok(!existsSync(env.PI_LOG));
  assert.ok(!existsSync(checkout));
});

test("project updates retain global Pi settings but isolate registrations and clean up", t => {
  const { global, home, ok, env } = fixture(t);
  mkdirSync(global);
  const config = { npmCommand: ["pnpm"], httpProxy: "http://localhost:9000", packages: [source] };
  const dotfile = join(home, "pi-settings.json");
  writeFileSync(dotfile, JSON.stringify(config));
  symlinkSync(dotfile, join(global, "settings.json"));
  ok("update", "-p", "--package", "*", "-y");
  assert.deepEqual(JSON.parse(readFileSync(env.PI_LOG + ".settings")), { ...config, packages: [] });
  assert.deepEqual(JSON.parse(readFileSync(dotfile)), config);
  assert.ok(!existsSync(readFileSync(env.PI_LOG + ".dir", "utf8").trim()));
});

test("incomplete, detached and missing checkouts remain eligible for Pi repair", t => {
  const { checkout, git, ok, env } = fixture(t);
  const marker = join(checkout, "../.demo.pi-update-incomplete");
  git(checkout, "switch", "--detach", "-q");
  assert.match(ok("check", "-p", "--package", "*"), /unknown upstream/);
  writeFileSync(marker, "");
  assert.match(ok("check", "-p", "--package", "*"), /incomplete update/);
  rmSync(marker);
  rmSync(checkout, { recursive: true });
  assert.match(ok("check", "-p", "--package", "*"), /missing checkout/);
  assert.ok(!existsSync(env.PI_LOG));
  assert.match(ok("update", "-p", "--package", "*", "-y"), /Pi result/);
  assert.equal(readFileSync(env.PI_LOG, "utf8"), `update --approve ${source}\n`);
});

test("skills check and update surface upstream diagnostics, not parser errors", t => {
  const { env, run } = fixture(t);
  const npx = join(dirname(env.PI_LOG), "bin/npx");
  writeFileSync(npx, '#!/bin/sh\necho bad; echo "skills unavailable" >&2; exit 1\n');
  const check = run("check", "-p", "--skill", "demo");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /skills unavailable/);
  writeFileSync(npx, `#!/bin/sh
echo '[{"scope":"project","name":"demo","status":"failed","error":"upstream refused"}]'
exit 1
`);
  const result = run("update", "-p", "--skill", "demo", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /upstream refused/);
});

test("Pi failures propagate without a fallback writer or blocking other updates", t => {
  const { env, run, skill, checkout } = fixture(t);
  env.PI_FAIL = "1";
  const before = snapshot(checkout);
  const result = run("update", "--project", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /packages\/demo — failed/);
  assert.match(result.stderr, /Pi refused/);
  assert.ok(!existsSync(readFileSync(env.PI_LOG + ".dir", "utf8").trim()));
  assert.deepEqual(snapshot(checkout), before);
  assert.equal(readFileSync(skill, "utf8"), "new");
});

test("bad arguments fail without changes; selected prompts update directly without a lockfile", async t => {
  const { cwd, home, catalog, prompt, run } = fixture(t);
  const before = snapshot(cwd);
  for (const args of [["update"], ["update", "--project"], ["update", "--global"], ["check", "--project", "--skill", "missing"], ["check", "-p", "-g"]]) {
    assert.equal(run(...args).status, 1, args.join(" "));
  }
  assert.deepEqual(snapshot(cwd), before);
  const item = { kind: "prompts", name: "demo", source: join(catalog, "prompts/demo.md") };
  const [scope] = installationScopes(cwd, home);
  const plan = await checkUpdate(item, scope);
  assert.equal(await update(item, scope, plan), "updated");
  assert.equal(readFileSync(prompt, "utf8"), "new");
  assert.ok(!existsSync(join(cwd, ".pi/.pi-buff-lock.json")));
});

test("removed upstream skills are reported, skipped on update and shown in the picker", t => {
  const { cwd, home, catalog, publish, ok, skill, prompt } = fixture(t);
  // Remove both from the catalog so they are orphaned in the installation.
  rmSync(join(catalog, "skills/demo"), { recursive: true });
  rmSync(join(catalog, "prompts/demo.md"));
  publish();
  // Also add an unrelated prompt; without a prompt lockfile it is never tracked.
  const unrelated = join(cwd, ".pi/prompts/personal.md");
  writeFileSync(unrelated, "mine");
  // Remove package setting so only orphaned items exist.
  writeFileSync(join(cwd, ".pi/settings.json"), "{}");

  const report = ok("check", "--project");
  assert.doesNotMatch(report, /No installed resources/);
  assert.match(report, /skills\/demo — removed upstream/);
  assert.doesNotMatch(report, /prompts\/demo/);
  assert.doesNotMatch(report, /personal/);

  const upd = ok("update", "--project", "-y");
  assert.match(upd, /skills\/demo — skipped: removed upstream/);
  assert.ok(existsSync(skill));
  assert.ok(existsSync(prompt));
  assert.equal(readFileSync(unrelated, "utf8"), "mine");

  const scopes = installationScopes(cwd, home);
  const removed = removedResources([], scopes[0]);
  assert.deepEqual(removed.map(r => `${r.kind}/${r.name}`), ["skills/demo"]);
  const list = picker([], scopes, scopes[0]);
  assert.equal(list.initialValues.length, 1);

  assert.ok(existsSync(skill));
});

test("explicit prompt updates replace local edits without hard links", async t => {
  const { cwd, home, catalog, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(catalog, "prompts/demo.md") };
  const plan = await checkUpdate(item, scope);
  writeFileSync(prompt, "local draft");
  const hook = t.mock.method(fs, "linkSync", () => { throw new Error("links unsupported"); });
  syncBuiltinESMExports();
  try {
    assert.equal(await update(item, scope, plan), "updated");
    assert.equal(readFileSync(prompt, "utf8"), "new");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("skills resolves tracked refs, even when the default branch has different updates", t => {
  const { cwd, home, catalog, publish, skill, env, ok } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const lock = JSON.parse(readFileSync(scope.lock));
  const tracked = join(home, "tracked/skills/demo");
  mkdirSync(tracked, { recursive: true });
  env.FAKE_NPX_SOURCE = join(home, "tracked");
  writeFileSync(join(tracked, "SKILL.md"), "old");
  lock.skills.demo.ref = "v1";
  writeFileSync(scope.lock, JSON.stringify(lock));
  const before = snapshot(cwd);
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /current/);
  assert.deepEqual(snapshot(cwd), before);

  // The default branch matches the installed version; the selected ref moved.
  writeFileSync(join(catalog, "skills/demo/SKILL.md"), "old");
  publish();
  lock.skills.demo.ref = "feature/demo";
  writeFileSync(scope.lock, JSON.stringify(lock));
  writeFileSync(join(tracked, "SKILL.md"), "branch update");
  assert.match(ok("check", "-p", "--skill", "demo"), /update available/);
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /skills\/demo — updated/);
  assert.equal(readFileSync(skill, "utf8"), "branch update");
  assert.equal(JSON.parse(readFileSync(scope.lock)).skills.demo.ref, "feature/demo");
  assert.match(ok("check", "-p", "--skill", "demo"), /skills\/demo — current/);
});

test("the upstream lock still selects a skill whose files disappeared", t => {
  const { ok, skill } = fixture(t);
  rmSync(dirname(skill), { recursive: true });
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /skills\/demo — updated/);
  assert.equal(readFileSync(skill, "utf8"), "new");
});

test("an explicit skill update goes straight to skills, even with local edits", t => {
  const { env, skill, ok } = fixture(t);
  env.FAKE_NPX_LOG = join(env.HOME, "npx.log");
  writeFileSync(skill, "local change");
  ok("update", "-p", "--skill", "demo", "-y");
  const calls = readFileSync(env.FAKE_NPX_LOG, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.map(args => args[args.indexOf("skills") + 1]), ["update"]);
  assert.equal(readFileSync(skill, "utf8"), "new");
});

test("only a named update delegates an unlocked copy in the selected scope to skills", t => {
  const { cwd, env, skill, ok, run } = fixture(t);
  const other = join(env.HOME, ".agents/skills/demo/SKILL.md");
  mkdirSync(dirname(other), { recursive: true });
  writeFileSync(other, "global edit");
  writeFileSync(skill, "project edit");
  rmSync(join(cwd, "skills-lock.json"));
  env.FAKE_NPX_LOG = join(env.HOME, "npx.log");
  for (const args of [["check", "--skill", "demo"], ["update", "--all", "-y"], ["update", "--skill", "*", "-y"]]) {
    assert.match(ok(...args, "-p"), /externally managed/);
    assert.ok(!existsSync(env.FAKE_NPX_LOG));
  }
  const result = run("update", "-p", "--skill", "demo", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No upstream lock entry/);
  const args = JSON.parse(readFileSync(env.FAKE_NPX_LOG, "utf8"));
  assert.deepEqual(args.slice(args.indexOf("skills") + 1), ["update", "demo", "-p", "--json", "-y"]);
  assert.equal(readFileSync(skill, "utf8"), "project edit");
  assert.equal(readFileSync(other, "utf8"), "global edit");
});

test("skills owns the installed version when the catalog snapshot differs", t => {
  const { home, catalog, skill, env, ok } = fixture(t);
  const moved = join(home, "moved");
  cpSync(join(catalog, "skills"), join(moved, "skills"), { recursive: true });
  writeFileSync(join(moved, "skills/demo/SKILL.md"), "newer");
  env.FAKE_NPX_SOURCE = moved;
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /skills\/demo — updated$/m);
  assert.equal(readFileSync(skill, "utf8"), "newer");
  assert.match(ok("-g", "--skill", "demo", "-y"), /skills\/demo — installed$/m);
  assert.equal(readFileSync(join(home, ".agents/skills/demo/SKILL.md"), "utf8"), "newer");
});

test("a refresh during copying cannot publish bytes different from the confirmed prompt", async t => {
  const { cwd, home, catalog, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(catalog, "prompts/demo.md") };
  const plan = await checkUpdate(item, scope);
  const copy = fs.copyFileSync;
  const hook = t.mock.method(fs, "copyFileSync", (source, ...args) => {
    if (source === item.source) writeFileSync(source, "concurrent refresh");
    return copy(source, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await update(item, scope, plan), "skipped: changed since confirmation");
    assert.equal(readFileSync(prompt, "utf8"), "old");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("prompt updates skip a changed upstream source after confirmation", async t => {
  const { cwd, home, catalog, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const promptItem = { kind: "prompts", name: "demo", source: join(catalog, "prompts/demo.md") };
  const promptPlan = await checkUpdate(promptItem, scope);
  assert.match(promptPlan.targetHash, /^[a-f0-9]{64}$/);

  // Simulate shared cache refresh after confirmation.
  writeFileSync(promptItem.source, "unconfirmed prompt");
  assert.equal(await update(promptItem, scope, promptPlan), "skipped: changed since confirmation");
  assert.equal(readFileSync(prompt, "utf8"), "old");

  // Even direct updateFile with a stale targetHash refuses to swap in unconfirmed content.
  const freshState = await checkUpdate(promptItem, scope);
  assert.equal(updateFile(promptItem, { ...freshState, targetHash: "0".repeat(64) }, scope), false);
  assert.equal(readFileSync(prompt, "utf8"), "old");
});
