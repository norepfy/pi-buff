import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { digest, lockGrant, piHeader, sessionGrants, sessionMarker, workerExited, type RootSession } from './state.mts';
import { nativeTargets, sessionBinding, type RequestPane } from './parent.mts';

// How long a caller blocks before getting `submitted`; never a limit on the work.
export const foregroundMs = (wake: boolean) => wake ? 120_000 : 360_000;
const home = homedir();
const modelId = /^[\w][\w./:@+-]{0,255}$/;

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
  const { stdout } = await promisify(execFile)('pi', ['--no-extensions', '--list-models'],
    { cwd, encoding: 'utf8', timeout: 15000, env: { ...process.env, NO_COLOR: '1' } })
    .catch(() => { throw Error('pi_model_list_unavailable'); });
  for (const row of stdout.split('\n')) {
    const [provider, id, context] = row.trim().split(/\s+/);
    if (id && context && /^\d/.test(context) && provider + '/' + id === requested) return;
  }
  throw Error('exact_pi_model_required');
}

export type Grant = { pane: string; owner: string; root: RootSession | null; cross?: boolean; issue?: 'once' | 'session'; gen?: number };
export type Dispatch = { kind: string; task: string; model?: string; grant: Grant };

function authority(parent: RequestPane) {
  const { agent, id } = sessionBinding(parent);
  const value = parent.agent_session!.value;
  let binding = sessionMarker('delegated', id).binding();
  if (binding === undefined && id !== value) binding = sessionMarker('delegated', value).binding();
  const owner = parent.tokens?.hd_parent;
  const delegated = binding !== undefined || (owner !== undefined &&
    !workerExited(owner, parent.pane_id, parent.terminal_id, id));
  // Replacing a Pi session file is not a resumption of its grants.
  const header = !delegated && agent === 'pi' && piHeader(id);
  const root = delegated ? binding ?? null : { agent, id: header ? digest(JSON.stringify([id, header])) : id };
  return { caller: agent, delegated, root };
}

function grantKey({ agent, id }: RootSession, kind: string) {
  return digest(JSON.stringify([agent, id, kind]));
}

function checkTarget(kind: string) {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
}

function readGrant(key: string) {
  const saved = sessionGrants.read(key);
  const gen = typeof saved?.gen === 'number' && Number.isSafeInteger(saved.gen) ? saved.gen : 0;
  return { active: saved?.active === true, gen };
}

export async function setSessionGrant(kind: string, parent: RequestPane, active: boolean, expectedGen?: number) {
  checkTarget(kind);
  const { delegated, root } = authority(parent);
  if (delegated || !root) throw Error('root_session_required');
  const key = grantKey(root, kind);
  const release = await lockGrant(key);
  try {
    const current = readGrant(key);
    if (expectedGen !== undefined && current.gen !== expectedGen) throw Error('authorization_changed');
    sessionGrants.write(key, { active, gen: active ? current.gen : current.gen + 1 });
    return { status: active ? 'granted' : current.active ? 'revoked' : 'none', kind };
  } finally { await release(); }
}

export function authorize(kind: string, requested: string | undefined, parent: RequestPane,
  scope?: Grant['issue']): { model?: string; grant: Grant } {
  checkTarget(kind);
  const { caller, delegated, root } = authority(parent);
  const cross = caller !== kind;
  if (scope !== undefined && (!cross || (scope !== 'once' && scope !== 'session'))) throw Error('invalid_authorization');

  const { source, value, kind: type } = parent.agent_session!;
  const owner = digest(JSON.stringify([caller, source, type, value]));
  const grant: Grant = { pane: parent.pane_id, owner, root };
  if (cross) grant.cross = true;
  // A revoke also covers same-harness defaults and stale launches.
  if (cross && !root) throw Error('delegation_root_unknown');
  if (root) {
    const saved = readGrant(grantKey(root, kind));
    grant.gen = saved.gen;
    if (!saved.active && !cross && root.agent === kind) {
      if (saved.gen) throw Error('root_grant_revoked');
    } else if (!saved.active) {
      if (delegated) throw Error(saved.gen ? 'root_grant_revoked' : 'root_grant_required');
      if (!scope) throw Error('authorization_required');
      grant.issue = scope;
    }
  }

  if (requested !== undefined && !modelId.test(requested)) throw Error('invalid_model');
  return { model: requested, grant };
}

export function sameGrant(a: Grant, b: Grant) {
  return a.pane === b.pane && a.owner === b.owner && a.cross === b.cross && a.gen === b.gen &&
    a.root?.agent === b.root?.agent && a.root?.id === b.root?.id;
}

// Re-read the caller before submission, then persist session-scoped cross-harness authorization.
export async function confirmGrant(job: Dispatch, herdr: <T>(...args: string[]) => Promise<T>, submit = false) {
  const { grant, kind, model: selected } = job;
  let pane: RequestPane;
  try {
    ({ pane } = await herdr<{ pane: RequestPane }>('pane', 'get', grant.pane));
    const next = authorize(kind, selected, pane, grant.issue);
    if (!sameGrant(next.grant, grant)) throw Error();
    if (next.grant.issue === 'session' && submit) {
      await setSessionGrant(kind, pane, true, next.grant.gen);
    }
  } catch { throw Error('authorization_changed'); }
}

export function resourceHelp(parent?: RequestPane, tern = false) {
  const context = !tern && parent?.agent_session ? authority(parent) : undefined;
  const mode = context?.delegated ? '' : ' --async';
  const lines = [
    context?.delegated ? 'Worker:' : 'User chat:',
    `  delegate run${mode} --task "Review changes"`,
    `  delegate batch${mode} "First task" "Second task"`,
    `  delegate ask${mode} RECEIPT --task "Follow up"  (latest finished receipt; collection is independent)`,
  ];
  if (!context?.delegated) lines.push(
    '  wake:true → yield for pi-wake. Otherwise run delegate wait RECEIPT... in the host background',
    '  if it resumes on completion; else explain how to resume. Never poll or sleep.',
    '  On return: delegate pending, then delegate collect --async RECEIPT...');
  lines.push(
    'Workers/scripts: omit --async for bounded waits. If submitted, wait again: delegate collect RECEIPT...',
    '  Never yield for pi-wake: replying can close your tab even with wake:true. Collect dependencies or report pending.',
    `ask: same parent, original worker directory, kept or closed ${tern ? 'Pi' : 'Pi/Claude/agy'}.`);
  lines.push("Use separate runs for different harnesses or models. Pass the user's limits to workers and respect them on follow-ups.");
  if (tern) lines.push('Tern: Pi → Pi. For other workflows: tern COMMAND --help.');
  else {
    lines.push('Herdr: same harness by default. One-shot Claude: no background Bash or subagents; shell commands stop at timeout.');
    if (context?.delegated) lines.push('Use --kind NAME with existing grants. Report missing grants to your parent.');
    else lines.push(
      'For each other harness authorized by applicable user instructions (including standing instructions), choose NAME from ' + ['pi', ...nativeTargets].filter(kind => kind !== context?.caller).join(', ') + ':',
      '  delegate run --async --authorized session --kind NAME --task "Review changes"',
      'For task-only permission use --authorized once on each covered run or ask. It never grants session access.',
      'Or pre-authorize: delegate grant --kind NAME. Omit --authorized with an existing grant.',
      'Session changes: revoke removed harnesses with delegate revoke --kind NAME; grant additions only. Respect current model limits; old instructions do not reverse revocations.');
  }
  return lines.join('\n');
}
