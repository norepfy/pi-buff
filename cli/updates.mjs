import { fingerprint, updateFile } from "./files.mjs";
import { installation } from "./install.mjs";
import { packageStatusForUpdate, runPi } from "./packages.mjs";
import { runSkills } from "./skills.mjs";

function updateTarget(item, scope, directSkill) {
  const state = installation(item, scope);
  if (state.error) throw state.error;
  if (state.managed === false && state.status !== "managed by Global" &&
      !(directSkill && item.kind === "skills" && state.status === "installed")) {
    return { ...state, status: "externally managed" };
  }
  if (item.kind === "prompts" && state.status === "update available") {
    return { ...state, targetHash: fingerprint(item.source) };
  }
  return state;
}

export async function checkUpdate(item, scope, lookup, direct = false, named = direct) {
  const directSkill = Boolean(direct && named && item.kind === "skills");
  const state = updateTarget(item, scope, directSkill);
  if (directSkill) state.directSkill = true;
  // Keep the installation identity for the post-confirmation recheck.
  if (state.status === "registered") state.updateStatus = await packageStatusForUpdate(scope, state.registeredSource, lookup);
  if (state.status === "installed" && !direct) state.updateStatus = await runSkills("check", item, scope);
  return state;
}

export async function update(item, scope, plan) {
  const state = updateTarget(item, scope, plan.directSkill);
  if (state.status !== plan.status || state.path !== plan.path || state.managed !== plan.managed ||
      state.registeredSource !== plan.registeredSource || state.targetHash !== plan.targetHash) {
    return "skipped: changed since confirmation";
  }
  if (state.status === "installed") return runSkills("update", item, scope);
  if (state.status === "registered") return await runPi("update", scope, state.registeredSource) || "Pi update completed";
  if (state.status === "update available" && updateFile(item, state)) return "updated";
  return "skipped: changed since confirmation";
}
