import { piModels } from './models.mts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { digest, piHeader } from './state.mts';
import type { HostPane } from './host.mts';
import { nativeTargets, sessionBinding } from './parent.mts';

// How long a caller blocks before getting `submitted`; never a limit on the work.
export const foregroundMs = (wake: boolean) => wake ? 120_000 : 360_000;
const home = homedir();
const modelId = /^[\w][\w./:@+-]{0,255}$/;
const thinkingLevel = /^[a-z][a-z0-9_-]{0,31}$/;

// Validate the requested reasoning/thinking token safely without a hard-coded
// level inventory that can drift from native CLI queries. Interactive OpenCode
// has no --variant flag, so passing --thinking is explicitly unsupported.
export function validateThinking(kind: string, level: string) {
  if (kind === 'opencode') throw Error('thinking_unsupported');
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
  if (!thinkingLevel.test(level)) throw Error('invalid_thinking');
  return level;
}

// Let Pi enforce its own saved decision. If Pi would ask at startup, use
// the same non-interactive fallback as print mode, never an implicit approval.
export function piNeedsTrustFallback(cwd = process.cwd()) {
  const dir = process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  const load = (name: string) => {
    try { return JSON.parse(readFileSync(join(dir, name), 'utf8')); }
    catch { return undefined; }
  };
  const saved = load('trust.json');
  for (let path = cwd; ; path = dirname(path)) {
    if (typeof saved?.[path] === 'boolean') return false;
    if (path === dirname(path)) break;
  }
  const fallback = load('settings.json')?.defaultProjectTrust;
  return fallback !== 'always' && fallback !== 'never';
}

// Pi accepts fuzzy patterns. Check explicit IDs against the live catalogue once per launch or batch.
export async function checkPiModel(requested: string, cwd = process.cwd()) {
  const models = await piModels(cwd).catch(() => { throw Error('pi_model_list_unavailable'); });
  if (models.some(m => m.id === requested)) return;
  throw Error('exact_pi_model_required');
}

export type Grant = { pane: string; owner: string; cross?: boolean };
export type Dispatch = { kind: string; task: string; model?: string; thinking?: string; grant: Grant };

// Bind the dispatch to the verified caller session and validate the requested model/thinking.
// Permission decisions belong to the caller AI, not a separate grant store.
export function authorize(kind: string, requested: string | undefined, parent: HostPane,
  thinking?: string): { model?: string; thinking?: string; grant: Grant } {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
  const { agent: caller, id } = sessionBinding(parent);
  const cross = caller !== kind;
  const { source, value, kind: type } = parent.agent_session!;
  const header = caller === 'pi' ? piHeader(id) : undefined;
  const owner = digest(JSON.stringify([caller, source, type, value, id, header]));
  const grant: Grant = { pane: parent.pane_id, owner };
  if (cross) grant.cross = true;

  if (requested !== undefined && !modelId.test(requested)) throw Error('invalid_model');
  if (thinking !== undefined) validateThinking(kind, thinking);
  return { model: requested, thinking, grant };
}

export function sameGrant(a: Grant, b: Grant) {
  return a.pane === b.pane && a.owner === b.owner && a.cross === b.cross;
}

// Re-read the caller pane before submission so a replaced or closed caller cannot launch work.
export async function confirmGrant(job: Dispatch, readPane: (id: string) => Promise<HostPane>) {
  const { grant, kind, model: selected, thinking } = job;
  try {
    const pane = await readPane(grant.pane);
    const next = authorize(kind, selected, pane, thinking);
    if (!sameGrant(next.grant, grant)) throw Error();
  } catch { throw Error('caller_changed'); }
}

export function resourceHelp(native = true) {
  const lines = [
    `  delegate models [--kind NAME] [--provider PROVIDER]`,
    `  delegate run [--async] --task "Review changes"`,
    `  delegate batch [--async] "First task" "Second task"`,
    `  delegate ask [--async] RECEIPT --task "Follow up"  (latest finished receipt; collection is independent)`,
    'User chat: use --async. With wake:true yield for pi-wake. Otherwise run delegate wait RECEIPT... in the host background',
    '  if it resumes on completion; else explain how to resume. Never poll or sleep.',
    '  On a result, failure or unconfirmed event: delegate collect --async EVENT_ID... (or RECEIPT...). Use pending for recovery.',
    'Workers/scripts: omit --async for bounded waits. If submitted, wait again: delegate collect RECEIPT...',
    '  Never yield for pi-wake: replying can close your tab even with wake:true. Collect dependencies or report pending.',
    `ask: same parent, original worker directory, kept or closed ${native ? 'Pi/Claude/agy/Codex/OpenCode' : 'Pi'}.`,
    "Caller AI owns permission decisions, model and thinking choices within the current provider. Use separate runs for different harnesses or models.",
  ];
  if (native) {
    lines.push('Same harness by default. Targets: ' + ['pi', ...nativeTargets].join(', ') + '. Pass --kind NAME to choose another executor.');
    lines.push('One-shot Claude: no background Bash or subagents; shell commands stop at timeout.');
  }
  return lines.join('\n');
}
