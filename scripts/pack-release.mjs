import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stagePackage } from "./publish.mjs";

export const targets = [
  "pibuff", "pi-browse", "pi-codex", "pi-compact", "pi-footer", "pi-lark", "pi-peer", "pi-search", "pi-wake",
];

export function releaseManifest(target, pkg, tag) {
  if (!targets.includes(target)) throw Error("Unknown release target");
  const name = target === "pibuff" ? target : target.replace("pi-", "pi-buff-");
  if (pkg.name !== name || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version))
    throw Error("Expected " + name + " with a stable version");
  if (tag && tag !== target + "-v" + pkg.version)
    throw Error("Expected release tag " + target + "-v" + pkg.version);
  if (target === "pibuff") return pkg;
  // npm verifies the provenance repository against the OIDC workflow.
  return {
    ...pkg,
    homepage: "https://github.com/norepfy/" + target + "#readme",
    repository: {
      type: "git",
      url: "git+https://github.com/norepfy/pi-buff.git",
      directory: "packages/" + target,
    },
  };
}

function pack(target, tag) {
  const source = target === "pibuff" ? "." : join("packages", target);
  const { stage, manifest, cleanup } = stagePackage(source);
  try {
    const pkg = releaseManifest(target, manifest, tag);
    writeFileSync(join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    const [packed] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json"], {
      cwd: stage, encoding: "utf8",
    }));
    copyFileSync(join(stage, packed.filename), join("release", target + ".tgz"));
    console.log(packed.id, packed.integrity);
  } finally {
    cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const tag = process.argv[2];
  const selected = tag ? targets.filter(target => tag.startsWith(target + "-v")) : targets;
  if (!selected.length) throw Error("Unknown release tag");
  mkdirSync("release");
  for (const target of selected) pack(target, tag);
  if (tag && process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, "target=" + selected[0] + "\n");
}
