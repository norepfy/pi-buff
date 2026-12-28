import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stagePackage } from "./publish.mjs";

export function releaseManifest(pkg, tag) {
  if (pkg.name !== "pi-buff-search" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version))
    throw Error("Expected pi-buff-search with a stable version");
  if (tag && tag !== "pi-search-v" + pkg.version)
    throw Error("Expected release tag pi-search-v" + pkg.version);
  // npm verifies the provenance repository against the OIDC workflow. The
  // superproject pins the extension revision and owns its tests and release.
  return {
    ...pkg,
    homepage: "https://github.com/norepfy/pi-search#readme",
    repository: {
      type: "git",
      url: "git+https://github.com/norepfy/pi-buff.git",
      directory: "packages/pi-search",
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { stage, manifest, cleanup } = stagePackage("packages/pi-search");
  try {
    const pkg = releaseManifest(manifest, process.argv[2]);
    writeFileSync(join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    const [packed] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json"], {
      cwd: stage, encoding: "utf8",
    }));
    copyFileSync(join(stage, packed.filename), "search.tgz");
    console.log(packed.id, packed.integrity);
  } finally {
    cleanup();
  }
}
