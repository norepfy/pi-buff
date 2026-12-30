import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileStatus, inspect, installFile, readJson, removeFile } from "./files.mjs";
import { packageInfo, runPi } from "./packages.mjs";
import { runSkills, skillsRemove } from "./skills.mjs";

export function installationScopes(project = process.cwd(), home = homedir()) {
  const agentDir = process.env.PI_CODING_AGENT_DIR || "~/.pi/agent";
  const globalDir = resolve(agentDir.replace(/^~(?=\/|$)/, home));
  const state = process.env.XDG_STATE_HOME;
  return [
    {
      label: "Project", home, dir: join(project, ".pi"), globalDir,
      agents: resolve(project) === resolve(home) ? null : join(project, ".agents"),
      lock: join(project, "skills-lock.json"),
    },
    {
      label: "Global", home, dir: globalDir, globalDir, projectDir: join(project, ".pi"), agents: join(home, ".agents"),
      lock: join(state ? join(state, "skills") : join(home, ".agents"), ".skill-lock.json"),
    },
  ];
}

// A broken or unsafe entry must not block browsing the rest of the catalog.
// Recheck at install time, not just when the picker was rendered.
export function installation(item, scope) {
  const path = join(scope.dir, "settings.json");
  try {
    if (item.conflict) throw new Error(item.conflict);
    inspect(scope.dir);
    const settings = readJson(path);
    if (item.kind === "packages") return { path, ...packageInfo(item, settings.packages ?? [], scope) };
    if (!["skills", "prompts"].includes(item.kind) || !/^[\w-][\w.-]*$/.test(item.name)) {
      throw new Error(`Invalid resource: ${item.kind}/${item.name}`);
    }
    return fileStatus(item, scope, settings);
  } catch (error) {
    return { status: "unknown", error };
  }
}

export async function uninstall(item, scope) {
  const state = installation(item, scope);
  const { status, path, error, registeredSource, managed } = state;
  if (error) throw error;
  if (status === "new") return "unchanged";
  if (status === "registered") {
    if (!state.managed) throw new Error(`Externally managed: local package ${registeredSource} in ${path}`);
    await runPi("remove", scope, registeredSource);
  } else if (status === "installed" || status === "removed upstream") {
    if (!managed) throw new Error(`Externally managed: ${path}`);
    await skillsRemove(item, scope);
  } else if (status === "current") {
    removeFile(item, state);
  } else {
    throw new Error(`Conflict (${status}): refusing to remove ${path}`);
  }
  const after = installation(item, scope);
  if (after.error) throw after.error;
  if (!["new", "different source"].includes(after.status)) {
    throw new Error(`${item.name} still present at ${after.path}`);
  }
  return "uninstalled";
}

export async function install(item, scope) {
  const { status, path, error } = installation(item, scope);
  if (error) throw error;
  if (item.kind === "skills") return runSkills("add", item, scope);
  switch (status) {
    case "current": return "unchanged";
    case "registered": return "skipped: already registered";
    case "managed by Global": return "skipped: managed by Global";
    case "update available": return "skipped: update available";
    case "disabled": throw new Error(`Extensions disabled in ${path}; manage ${item.name} with Pi.`);
    case "new": break;
    default: throw new Error(`Conflict (${status}): refusing to overwrite ${path}`);
  }

  if (item.kind === "packages") {
    // Pi deduplicates Git URLs across scopes, but npm and local paths have separate identities.
    const other = scope.projectDir ?? scope.globalDir;
    if (other) {
      const settings = join(other, "settings.json");
      const { packages = [] } = readJson(settings);
      const peer = packageInfo(item, packages, { dir: other, home: scope.home });
      if (peer.managed === false)
        throw new Error(`Local checkout registered in ${settings}. Pi loads it separately from Git.`);
      if (peer.status === "different source")
        throw new Error(`Conflict (different source) in ${settings}. Choose one source across both scopes.`);
    }
    await runPi("install", scope, item.source);
    if (installation(item, scope).status !== "registered") {
      throw new Error(`Pi did not register ${item.name} in ${path}`);
    }
  } else {
    installFile(item, path);
  }
  return "installed";
}
