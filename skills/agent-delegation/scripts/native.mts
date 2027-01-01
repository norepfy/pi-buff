// The detached owner survives the submitter. Only the host adapter starts the
// interactive agent. Terminal text is never evidence of a reply or a session.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { cancelTimeoutMs, digest, guardSession, parentState } from './state.mts';
import { confirmGrant, foregroundMs, type Dispatch as Delivery } from './policy.mts';
import type { FocusWatcher, HostPane, NativeAgent, NativeHost, OpenedTab } from './host.mts';
import { nativeTargets, sessionBinding } from './parent.mts';
import { archiveDelivered, cancelled, running } from './pi-recovery.mts';
import { agy, bounded, claudeTurn, codex, opencode, openMessages, requireData, steerMark, turnSuffix, updates, type Cursor, type Turn } from './transcripts.mts';
import { question, trackWake, wakeIfPending, wakeSession, withdrawWake } from './wake.mts';
import { agyFailure, TurnFailure, type Failure } from './failures.mts';
import { preflight } from './preflight.mts';

const exec = promisify(execFile);
const safeFailures = new Set(['user_active', 'focus_unavailable', 'agent_blocked', 'agent_not_ready', 'native_timeout', 'session_changed',
  'caller_changed', 'thinking_unsupported', 'invalid_thinking', 'draft_unsafe', 'native_session_required', 'timeout',
  'reply_unverified', 'still_active', 'background_pending', 'session_in_use', 'pane_busy', 'receipt_unavailable',
  'not_resumable', 'model_changed', 'submission_unconfirmed', 'steer_unconfirmed', 'agent_stopped']);
export const nativeTimings = {
  observeMs: 5_000,
  cleanupWaitMs: 10_000,
  proofWaitMs: 15_000,
  wakeDelayMs: 5_000,
  startupMs: 30_000,
  idleVerifyMs: 5_000,
  settleMs: 3_000, // A queued message starts within this time of an interim answer.
  leaseMs: 60_000, // Owner heartbeat, not a work limit.
  stallMs: 30 * 60_000, // 3x Claude's 600s foreground Bash limit.
  backgroundPendingMs: 15 * 60_000, // Outlast Claude's default 600s background Bash limit.
  unacceptedMs: 300_000, // No session or transcript; shorter than the no-wake foreground wait.
};
export type Job = Delivery & { title?: string; keep?: boolean; prior?: string };
type Source = { session: string; path?: string };
type Proof = Source & { answerHash: string; end?: number };
type Phase = 'starting' | 'working' | 'answered' | 'background' | 'blocked' | 'stopped' | 'unverified';
type Pointer = {
  receipt: string; kind: string; model?: string; thinking?: string; task: { hash: string; length: number };
  target: { pane: string; terminal?: string }; deadline: number; cleanup: 'pending' | 'closed' | 'kept' | 'unconfirmed';
  workspace?: string; cancelled?: boolean; visited?: boolean;
  accepted?: boolean; ownerPid?: number; wake?: boolean; delivered?: boolean;
  proof?: Proof; failure?: Failure; error?: string;
  phase?: Phase; waiting?: string; // Needs the user: a dialog, or work they stopped.
  start?: Cursor; resume?: Cursor; cwd: string;
  live?: { tab: Tab; pid: number; session?: string };
};
type Dispatch = { job: Job; receipt: string; parentSession?: string; wake?: string };
type Tab = OpenedTab;
type Focus = FocusWatcher;
type Agent = NativeAgent;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function rollout(id: string, start: number) {
  const root = process.env.CODEX_HOME || join(homedir(), '.codex');
  // Only inspect date directories for this invocation (including midnight/timezone boundaries).
  const dates = new Set<string>();
  for (const time of [start, Date.now()]) {
    const d = new Date(time);
    dates.add(d.toISOString().slice(0, 10));
    dates.add(new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  }
  const files = [...dates].flatMap(day => {
    const dir = join(root, 'sessions', ...day.split('-'));
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter(f => f.startsWith('rollout-') && f.endsWith('-' + id + '.jsonl')).map(f => join(dir, f));
  });
  requireData(files.length === 1);
  return files[0];
}

function claudePath(session: string, cwd = process.cwd()) {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), session + '.jsonl');
}

function agySource(session: string) {
  const brain = realpathSync(join(homedir(), '.gemini/antigravity-cli/brain'));
  return { session, path: join(brain, session, '.system_generated/logs/transcript_full.jsonl') };
}

function source(kind: string, agent: Agent, assigned: string, start: number, prior?: ReturnType<typeof continuation>): Source {
  const binding = agent.agent_session && sessionBinding(agent);
  const { id, path } = binding ?? {};
  if (kind === 'claude') {
    const file = claudePath(assigned);
    if ((path && path !== file) || (id && id !== assigned)) throw Error('session_changed');
    return { session: assigned, path: file };
  }
  if (prior && (kind === 'agy' || kind === 'codex')) {
    if (id && id !== assigned) throw Error('session_changed');
    if (path && path !== prior.path) throw Error('session_changed');
    return { session: assigned, path: prior.path };
  }
  if (!id) throw Error('native_session_required');
  if (kind === 'agy') return agySource(id);
  if (kind === 'codex') {
    return { session: id, path: path ?? rollout(id, start) };
  }
  requireData(kind === 'opencode');
  return { session: id };
}

type ReadOptions = {
  requireTurnDuration?: boolean; maxBytes?: number; refusal?: () => Failure | undefined; timeout?: number;
};

async function openExport(session: string, timeout = 15_000, cwd = process.cwd()) {
  requireData(/^ses_[\w-]+$/.test(session));
  const { stdout } = await exec('opencode', ['export', session, '--pure'], { cwd, timeout, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

async function readTurn({ kind, task, model, thinking, start, cwd }: Pointer, { session, path }: Source,
  { requireTurnDuration, maxBytes, refusal, timeout = 15_000 }: ReadOptions = {}):
  Promise<Turn & { end: number; cursor?: Cursor }> {
  if (kind === 'opencode') {
    return opencode(await openExport(session, timeout, cwd), session, task, model, maxBytes, start, cwd);
  }
  requireData(path && uuid.test(session));
  const raw = bounded(path, 64 * 1024 * 1024, maxBytes);
  const end = Buffer.byteLength(raw, 'utf8');
  if (kind === 'agy' || kind === 'claude') {
    const suffix = start ? turnSuffix(raw, start) : raw;
    requireData(!start || typeof start.after === (kind === 'agy' ? 'number' : 'string'));
    const turn = kind === 'agy'
      ? agy(suffix, task, model, session, start?.after as number | undefined, refusal)
      : claudeTurn(suffix, session, task, { cwd, previous: start?.after as string | undefined, allowBackgroundPending: true });
    if ('backgroundPending' in turn && 'hasTurnDuration' in turn) {
      if (turn.backgroundPending) throw Error('background_pending');
      if (requireTurnDuration && !turn.hasTurnDuration) throw Error('unanswered');
    }
    if (start && turn.model !== start.model) throw Error('model_changed');
    // Transcripts for Claude and agy do not always record CLI --effort; carry
    // forward the requested or previously persisted effort across resume.
    const effort = thinking ?? start?.effort;
    const cursor = turn.after != null && turn.model
      ? { bytes: end, hash: digest(raw), after: turn.after, model: turn.model, ...(effort && { effort }) } : undefined;
    return { text: turn.text, added: turn.added, end, cursor };
  }
  requireData(kind === 'codex');
  return { ...codex(raw, session, task, model, start, cwd), end };
}

type Store = ReturnType<typeof parentState>;

// Both caller and detached supervisor resolve the old receipt independently.
// Only the supervisor may spend it, under the native session lock.
export function continuation(state: Store, receipt: string, kind: string) {
  if (!nativeTargets.has(kind) || !receipt.startsWith('native.' + kind + '.')) throw Error('not_resumable');
  const key = digest(receipt);
  const p: Pointer | undefined = state.previous(key);
  if (!p || p.receipt !== receipt || p.kind !== kind || (p.cleanup === 'kept' && !p.resume)) throw Error('receipt_unavailable');
  if (!(p.cleanup === 'closed' || p.cleanup === 'kept' && p.live) || (p.error && p.error !== 'user_active') ||
      !p.proof || !p.resume || !p.cwd) throw Error('not_resumable');
  // Pin the observed model, even if the original run used a default or alias.
  const { session, path } = p.proof;
  if (kind === 'opencode') {
    if (path || !/^ses_[\w-]+$/.test(session)) throw Error('session_changed');
  } else {
    if (!path || !uuid.test(session)) throw Error('session_changed');
    if (kind === 'codex') {
      const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
      if (resolve(path) !== path || !path.startsWith(root + '/') || !path.endsWith('-' + session + '.jsonl')) throw Error('session_changed');
    } else if (path !== (kind === 'claude' ? claudePath(session, p.cwd) : agySource(session).path)) throw Error('session_changed');
  }
  return { session, path, cursor: p.resume, model: p.resume.model, cwd: p.cwd,
    live: p.cleanup === 'kept' ? p.live : undefined };
}

async function checkIdle(adapter: NativeHost, kind: string, prior: ReturnType<typeof continuation>, ownPane = prior.live?.tab.pane) {
  const agents = await adapter.listAgents(5000);
  for (const agent of agents) {
    if (agent.agent !== kind || agent.pane_id === ownPane) continue;
    if (agent.agent_session) {
      if (sessionBinding(agent).id === prior.session) throw Error('session_in_use');
    } else {
      // Some versions of agy omit SessionStart on resume. Check explicit
      // native arguments too; an unbound --continue is ambiguous.
      const info = await adapter.processInfo(agent.pane_id, 5000);
      const args = info.foreground_processes.find(p => p.name === kind)?.argv;
      if (!args || args.some((s, i) => s === prior.session || s.endsWith('=' + prior.session) ||
          s === '--continue' || s === '-c' ||
          (['--resume', '-r', '--conversation'].includes(s) && !uuid.test(args[i + 1] ?? ''))))
        throw Error('session_in_use');
    }
  }
  await checkTranscript(prior);
}

async function checkTranscript(prior: ReturnType<typeof continuation>) {
  // Reject edits, a new turn or a replaced transcript, not just changed length.
  try {
    if (!prior.path) {
      const { messages } = openMessages(await openExport(prior.session), prior.session, prior.cursor);
      if (messages.length) throw Error();
      return;
    }
    const raw = bounded(prior.path);
    if (turnSuffix(raw, prior.cursor)) throw Error();
  } catch { throw Error('session_changed'); }
}

async function readProof(pointer: Pointer, proof: Proof) {
  const { text: result } = await readTurn(pointer, proof, { maxBytes: proof.end });
  requireData(digest(result) === proof.answerHash);
  return result;
}

function fileSize(path?: string) {
  if (!path) return -1;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() ? stat.size : -1;
}

// Launch through a private single-use script so prompts stay out of shell
// history and multiline argv is preserved. Respect each executor's own
// permission, sandbox, and workspace-trust safeguards.
async function launchNative(adapter: NativeHost, tab: Tab, job: Job, assigned: string, log: string | undefined, cursor: Cursor | undefined, beforeSend: () => Promise<void>) {
  const { kind, model, thinking, task } = job;
  const args = model ? ['--model', model] : [];
  switch (kind) {
    case 'claude': {
      const effort = thinking ?? cursor?.effort;
      if (effort) args.push('--effort', effort);
      args.push(job.prior ? '--resume' : '--session-id', assigned, '--');
      break;
    }
    case 'codex': {
      args.push('--no-daemon');
      const effort = thinking ?? cursor?.effort;
      if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
      if (job.prior) args.push('resume', assigned);
      args.push('--');
      break;
    }
    case 'opencode':
      if (thinking) throw Error('thinking_unsupported');
      if (job.prior) args.push('--session', assigned);
      if (cursor?.agent) args.push('--agent', cursor.agent);
      // --prompt is ignored on an existing OpenCode TUI session.
      if (job.prior) return adapter.launchProcess(tab.pane, [kind, ...args], beforeSend);
      args.push('--prompt');
      break;
    case 'agy': {
      const effort = thinking ?? cursor?.effort;
      if (effort) args.push('--effort', effort);
      args.push('--no-server', '--log-file', log!);
      if (job.prior) args.push('--conversation', assigned);
      args.push('--prompt-interactive');
      break;
    }
    default: throw Error('interactive_adapter_required');
  }
  const policy = kind === 'claude' && !job.keep ? 'export CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1\n' : '';
  return adapter.launchProcess(tab.pane, [kind, ...args, task], beforeSend, policy);
}

// Pin the shell, then the exact process group started by the one-shot script.
function owner(adapter: NativeHost, { pane, tab, shell, terminal }: Tab, focus: Focus | undefined, kind: string, workspace?: string, resumeId?: string, cwd = process.cwd()) {
  let session: string | undefined;
  return async (pid?: number, mode: 'observe' | 'cleanup' | 'cancel' = 'observe', timeoutMs?: number) => {
    const current = await adapter.getPane(pane, timeoutMs);
    const info = await adapter.processInfo(pane, timeoutMs);
    if (current.tab_id !== tab || (workspace && current.workspace_id !== workspace) ||
        !terminal || current.terminal_id !== terminal ||
        current.cwd !== cwd || shell <= 0 || info.shell_pid !== shell) throw Error('session_changed');
    // Before dispatch a visit may leave shell input. Once Claude or agy owns
    // the pane, its transcript distinguishes a submitted prompt from browsing.
    if (current.focused) focus?.visit(pane); // Snapshot can precede the focus event.
    if (!pid || mode === 'cancel') {
      focus!.check(pane);
      if (current.focused !== false) throw Error('user_active');
    }
    const cleanup = mode === 'cleanup';
    if (cleanup && current.focused && (!current.agent || (kind !== 'claude' && kind !== 'agy')))
      throw Error('user_active');
    // exec replaces the shell in place. Its PID alone is never proof of an empty tab.
    if (!pid && !current.agent && info.foreground_process_group_id === shell) return;
    if (!pid || info.foreground_process_group_id !== pid) throw Error('session_changed');
    if (!current.agent) {
      if (cleanup) throw Error('session_changed');
      return;
    }
    const agent = await adapter.getAgent(pane, timeoutMs);
    if (agent.pane_id !== pane || agent.agent !== kind || agent.cwd !== cwd) throw Error('session_changed');
    if (agent.agent_session) {
      const binding = sessionBinding(agent);
      if (resumeId && binding.id !== resumeId) throw Error('session_changed');
    }
    // The host can report the agent before exec or SessionStart is visible.
    // Wait for evidence on observation only; a conflicting identity is final.
    const resumingAgy = kind === 'agy' && resumeId;
    const client = info.foreground_processes.find(p => p.name === kind);
    if (resumingAgy && !client && mode === 'observe') return;
    if (!client) throw Error('session_changed');
    if (resumingAgy && !agent.agent_session) {
      const argv = info.foreground_processes.find(p => p.name === kind && p.pid === pid)?.argv;
      if (!argv?.length && mode === 'observe') return;
      if (!argv || argv.at(-4) !== '--conversation' || argv.at(-3) !== resumeId ||
          argv.at(-2) !== '--prompt-interactive') throw Error('session_changed');
    }
    if (!resumingAgy) {
      if (session && agent.agent_session?.value !== session) throw Error('session_changed');
      session ??= agent.agent_session?.value;
    }
    return agent;
  };
}

// Serialize steering with acceptance of the final reply, across directories.
const turnLock = (receipt: string) => '/turn-' + receipt;

// Probe before authorizing a write. Only an unavailable command permits
// fallback: after submission even a timeout can mean the queue accepted it.
async function codexQueue(kind: string, session: string, cwd: string) {
  if (kind !== 'codex' || !uuid.test(session)) return;
  const help = await exec('codex', ['queue', '--help'], { cwd, timeout: 2000 }).catch(() => undefined);
  if (help?.stdout.includes('--thread') && help.stdout.includes('--message')) return { session, cwd };
}

async function prompt(adapter: NativeHost, pane: string, task: string, undo: () => void, uncertain: string,
  queue?: { session: string; cwd: string }) {
  if (queue) {
    try {
      await exec('codex', ['queue', '--thread', queue.session, '--message=' + task], { cwd: queue.cwd, timeout: 10_000 });
      return;
    } catch { throw Error(uncertain); }
  }
  try { await adapter.promptAgent(pane, task, 10_000); }
  catch (error) {
    // Only a blocked dialog guarantees that the host sent nothing.
    if (!(error instanceof Error && error.message === 'agent_blocked')) throw Error(uncertain);
    undo();
    throw error;
  }
}

export async function steerNative(adapter: NativeHost, parent: HostPane, receipt: string, job: Delivery) {
  const state = parentState(parent.pane_id, parent.agent_session?.value);
  const deadline = Date.now() + cancelTimeoutMs;
  for (;;) {
    const unlock = await guardSession(turnLock(receipt)).catch(() => undefined);
    try {
      const { cancelled, phase, live, kind, workspace, cwd, target, visited }: Pointer = running(receipt, parent.workspace_id);
      if (cancelled || phase === 'stopped') throw Error('not_running');
      if (unlock && live?.session && phase && phase !== 'starting') {
        if (kind !== job.kind || live.tab.pane !== target.pane) throw Error('session_changed');
        const queue = await codexQueue(kind, live.session, cwd);
        const agent = await owner(adapter, live.tab, undefined, kind, workspace, live.session, cwd)(live.pid);
        if (!agent || (!agent.agent_session && kind !== 'agy')) throw Error('session_changed');
        if (agent.agent_status === 'blocked') throw Error('agent_blocked');
        if (!queue) {
          // Terminal prompt submission types into the editor and cannot detect unsent drafts.
          // Refuse once the pane is focused or has been visited by the user.
          if (visited) throw Error('draft_unsafe');
          const latest = await adapter.getPane(target.pane, nativeTimings.observeMs);
          if (latest.focused !== false) throw Error('draft_unsafe');
        }
        await confirmGrant(job, adapter.readPane);
        await prompt(adapter, target.pane, job.task, state.markSteer(digest(receipt), steerMark(job.task)), 'steer_unconfirmed', queue);
        return {
          status: 'queued', receipt, pane: target.pane,
          channel: queue ? 'codex_queue' : 'terminal_prompt',
          draftSafe: !!queue,
          verified: false,
        };
      }
    } finally { await unlock?.(); }
    if (Date.now() >= deadline) throw Error('not_ready');
    await sleep(200);
  }
}

async function paneGone(adapter: NativeHost, pane: string, timeout: number) {
  const panes = await adapter.listPanes(timeout).catch(() => undefined);
  return panes && !panes.some(p => p.pane_id === pane);
}

// Lost close acknowledgement: retry only observation, never the close.
// Keep the observation budget inside the caller's cancellation window.
async function closeForCancel(adapter: NativeHost, pane: string) {
  try {
    await adapter.closePane(pane, nativeTimings.observeMs);
  } catch {
    const deadline = Date.now() + nativeTimings.observeMs;
    for (const delay of [0, 200, 800]) {
      if (delay) await sleep(delay);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      if (await paneGone(adapter, pane, remaining)) return;
    }
    throw Error('cancel_unconfirmed');
  }
}

export async function supervise(adapter: NativeHost, parent: HostPane) {
  const parentSession = parent.agent_session?.value;
  let raw = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) raw += chunk;
  const request: Dispatch = JSON.parse(raw);
  const { job, receipt } = request;
  const { kind, model, thinking, task } = job;
  requireData(parentSession === request.parentSession && nativeTargets.has(kind) &&
    job.grant?.pane === parent.pane_id && receipt.startsWith('native.' + kind + '.'));
  const state = parentState(parent.pane_id, parentSession);
  const key = digest(receipt);
  requireData(!state.read(key));
  // A TUI launched with an initial prompt may report unknown until the first
  // reply. Cover tab creation and startup here; acceptance switches to the lease.
  const start = Date.now(), deadline = start + nativeTimings.unacceptedMs;
  const activeWake = request.wake && wakeSession(process.env, parent.agent_session?.agent === 'pi') === request.wake
    ? request.wake : undefined;
  const pointer: Pointer = { receipt, kind, model, ...(thinking && { thinking }), cwd: process.cwd(), deadline, ownerPid: process.pid, cleanup: 'pending',
    workspace: parent.workspace_id, target: { pane: '' }, task: { hash: digest(task), length: task.length }, wake: !!activeWake };
  state.write(key, pointer);
  let focus: Focus | undefined, pid: number | undefined;
  let assigned: string = randomUUID();
  let release: Awaited<ReturnType<typeof guardSession>> | undefined;
  let verify: ReturnType<typeof owner> | undefined;
  let inputs = 0;
  const saveProof = (ref: Source, { text, added, end, cursor }: Awaited<ReturnType<typeof readTurn>>) => {
    if (updates(added, state.steers(key))) pointer.error = 'user_active';
    delete pointer.cancelled;
    inputs = added.length;
    pointer.resume = cursor;
    pointer.proof = { ...ref, answerHash: digest(text), end };
    state.write(key, pointer);
  };
  let opening = false;
  let logDir: string | undefined, log: string | undefined;
  let failedTurn: Source | undefined;
  const refusal = () => log ? agyFailure(bounded(log, 8 * 1024 * 1024), start) : undefined;
  try {
    await confirmGrant(job, adapter.readPane);
    const prior = job.prior ? continuation(state, job.prior, kind) : undefined;
    if (prior) {
      release = await guardSession(prior.path ?? join(homedir(), '.local/share/opencode', prior.session));
      assigned = prior.session;
      pointer.start = prior.cursor;
      pointer.cwd = prior.cwd;
      // Only this detached owner changes cwd. Its inbox stays bound to the
      // directory where the parent dispatched this turn.
      try { process.chdir(prior.cwd); } catch { throw Error('session_changed'); }
      if (process.cwd() !== prior.cwd) throw Error('session_changed');
      if (!prior.live) await checkIdle(adapter, kind, prior);
    }
    // After authorization and resume checks, but before opening or spending.
    const denied = await preflight(kind, model, adapter.usesDefaultLocalConfig());
    if (denied) {
      pointer.failure = denied;
      return;
    }
    focus = await adapter.watchFocus(visitedPane => {
      if (pointer.target.pane && visitedPane === pointer.target.pane && !pointer.visited) {
        pointer.visited = true;
        state.write(key, pointer);
      }
    });
    const retained = prior?.live;
    if (!retained && kind === 'agy') {
      logDir = mkdtempSync('/tmp/hd-agy-');
      log = join(logDir, 'cli.log');
      writeFileSync(log, '', { mode: 0o600, flag: 'wx' });
    }
    opening = true;
    const tab = retained ? retained.tab : await adapter.openTab(parent, job.title ?? kind + ' task ' + key.slice(0, 8), focus);
    const { pane } = tab;
    pointer.target = { pane, terminal: tab.terminal };
    verify = owner(adapter, tab, focus, kind, parent.workspace_id, prior ? assigned : undefined);
    const reopen = !!prior && !retained && kind === 'opencode';
    const admit = async (readyPane?: string) => {
      if (prior) {
        const saved = continuation(state, job.prior!, kind);
        if (saved.model !== model || saved.path !== prior.path || saved.cursor.hash !== prior.cursor.hash)
          throw Error('not_resumable');
        await checkIdle(adapter, kind, saved, readyPane);
      }
      await confirmGrant(job, adapter.readPane);
      if (!retained) focus!.check(pane);
    };
    if (retained) {
      job.keep = true;
      pid = retained.pid;
      const queue = await codexQueue(kind, assigned, pointer.cwd);
      await admit(pane);
      const current = await verify(pid);
      if (current?.agent_status === 'blocked') throw Error('agent_blocked');
      if (!current || !['idle', 'done'].includes(current.agent_status)) throw Error('still_active');
      if (!current.agent_session && kind !== 'agy') throw Error('session_changed');
      // OpenCode was exported in admit; never leave a slow export between the
      // final ownership/authorization checks and writing to the live tab.
      if (prior!.path) await checkTranscript(prior!);
      await prompt(adapter, pane, task, state.spend(digest(job.prior!)), 'submission_unconfirmed', queue);
    } else {
      state.write(key, pointer);
      await adapter.reportAgent(pane, kind);
      await verify();
      pid = await launchNative(adapter, tab, job, assigned, log, prior?.cursor, async () => {
        await admit();
        if (prior) {
          await verify!();
          if (!reopen) state.spend(digest(job.prior!));
        }
        // Even a missing PID file can mean a live exec after write admission.
        pid = tab.shell;
      });
    }
    pointer.live = { tab, pid, session: prior?.session };
    // Keep watching: without a draft API we can only cancel a native
    // pane that has never been visited since dispatch.
    const launchedAt = Date.now();
    let accepted = false;
    let failures = 0, steers = 0;
    let lastObserve = 0;
    let lastSize = -1;
    // What the worker is doing, and for how long without new output.
    let phase: Phase = 'starting', since = start;
    for (;;) {
      let current;
      try {
        current = await verify(pid);
        failures = 0;
      } catch (error) {
        // Retry observation, never submission. A transient lookup failure
        // isn't evidence that an active turn failed.
        if (!adapter.isTransientError(error) || ++failures > 3) throw error;
        await sleep(Math.min(400 * failures, 2000));
        continue;
      }
      if (!current) {
        if (accepted || Date.now() > launchedAt + nativeTimings.startupMs) throw Error('agent_not_ready');
        await sleep(100);
        continue;
      }
      // The host may bind the native session only after the first observation.
      if (!pointer.live.session && current.agent_session) {
        pointer.live.session = sessionBinding(current).id;
        if (accepted) state.write(key, pointer);
      }
      if (!accepted && reopen) {
        if (current.agent_status === 'blocked') throw Error('agent_blocked');
        if (!current.agent_session || !['idle', 'done'].includes(current.agent_status)) {
          if (Date.now() > launchedAt + nativeTimings.startupMs) throw Error('agent_not_ready');
          await sleep(100);
          continue;
        }
        await admit(pane);
        const ready = await verify(pid);
        focus.check(pane);
        if (!ready?.agent_session || !['idle', 'done'].includes(ready.agent_status)) throw Error('still_active');
        await prompt(adapter, pane, task, state.spend(digest(job.prior!)), 'submission_unconfirmed');
      }
      if (!pointer.visited) {
        try { focus.check(pane); }
        catch {
          pointer.visited = true;
          state.write(key, pointer);
        }
      }
      if (!accepted) {
        accepted = true;
        pointer.accepted = true;
        if (activeWake) trackWake(receipt, job.title ?? kind, activeWake);
        pointer.deadline = Date.now() + nativeTimings.leaseMs;
        state.write(key, pointer);
      }
      const now = Date.now();
      let ref: Source | undefined;
      try { ref = source(kind, current, assigned, start, prior); }
      catch (error) { if (error instanceof Error && error.message === 'session_changed') throw error; }
      const size = fileSize(ref?.path);
      if (size > lastSize) {
        lastSize = size;
        since = now;
      }
      // The synchronous wait budget is not a license to kill active work,
      // but stagnant working/unknown states must eventually converge.
      if (!current.agent_session && current.agent_status !== 'working' && lastSize < 0 &&
          now - start >= nativeTimings.unacceptedMs) throw Error('native_timeout');
      // Renew at half-life so slow lookups or cleanup never look like a dead owner.
      if (pointer.deadline - now < nativeTimings.leaseMs / 2) {
        pointer.deadline = now + nativeTimings.leaseMs;
        state.write(key, pointer);
      }
      // Finish the slow host ownership checks *before* the last transcript
      // read. A valid Claude turn wins even if the host still reports working.
      let cancelling = state.cancelRequests(key);
      if (cancelling) {
        try {
          const live = await verify(pid, 'cancel', nativeTimings.observeMs);
          if (!live) throw Error('session_changed');
          current = live;
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          cancelling.refuse(['user_active', 'focus_unavailable', 'session_changed'].includes(code)
            ? code : 'cancel_unconfirmed');
          cancelling = undefined;
        }
      }
      const idle = ['idle', 'done'].includes(current.agent_status);
      const blocked = current.agent_status === 'blocked';
      // Without a fresh read, keep what only the log can tell.
      let next: Phase = blocked ? 'blocked' : phase === 'starting' || phase === 'background' ||
        (phase === 'answered' && kind === 'claude') ? phase : 'working';
      // Claude can prove completion even with stale host status. Other
      // clients need an idle signal as well as a verified native answer.
      if (idle || blocked || phase === 'starting' ||
          (kind === 'claude' && (cancelling || now - lastObserve >= nativeTimings.observeMs))) {
        lastObserve = now;
        try {
          if (!ref) throw Error('native_session_required');
          const turn = await readTurn(pointer, ref, { requireTurnDuration: !idle, refusal });
          if (!idle && kind !== 'claude') throw Error('unanswered');
          next = 'answered';
          // A message typed or steered into this tab can start more work just
          // after an answer. Accept only an answer the worker has rested on.
          if (cancelling || (phase === 'answered' && now - since >= nativeTimings.settleMs)) {
            const unlock = await guardSession(turnLock(receipt)).catch(() => undefined);
            try {
              if (unlock && state.steerSize(key) === steers) {
                saveProof(ref, turn);
                break;
              }
            } finally { await unlock?.(); }
          }
        } catch (error) {
          if (ref && error instanceof TurnFailure) {
            failedTurn = ref;
            pointer.failure = error.failure;
            state.write(key, pointer);
            break;
          }
          const code = error instanceof Error ? error.message : '';
          if (code === 'session_changed' || code === 'model_changed' || code === 'steer_unconfirmed') throw error;
          if (code === 'background_pending') next = 'background';
          else if (code === 'unanswered') next = blocked ? 'blocked' : !idle ? 'working' :
            phase === 'starting' && now - launchedAt <= nativeTimings.startupMs ? phase : 'stopped';
          // A dialog before the task is logged (login, trust) needs a fresh dispatch.
          else if (blocked && phase === 'starting') throw Error('agent_blocked');
          // Old bytes aren't evidence that a resumed client has started its turn.
          else if (idle && (lastSize > (pointer.start?.bytes ?? 0) || now - launchedAt > nativeTimings.startupMs)) next = 'unverified';
        }
      }
      const pending = state.steerSize(key);
      if (pending !== steers) {
        steers = pending;
        since = now;
      }
      if (next !== phase) {
        phase = pointer.phase = next;
        since = now;
        state.write(key, pointer);
      }
      // These are inactivity windows, not deadlines for all future work.
      // When one runs out, leave the live client intact.
      const quiet = now - since;
      if (phase === 'unverified' && quiet >= nativeTimings.idleVerifyMs)
        throw Error(ref ? 'reply_unverified' : 'native_session_required');
      if (phase === 'background' && quiet >= nativeTimings.backgroundPendingMs) throw Error('background_pending');
      if ((phase === 'starting' || phase === 'working') && quiet >= nativeTimings.stallMs) throw Error('native_timeout');
      // Only the user can answer a dialog or resume what they stopped. Say so
      // once and keep tracking; the task can still finish.
      const waiting = quiet < nativeTimings.startupMs ? undefined :
        phase === 'blocked' ? 'agent_blocked' : phase === 'stopped' ? 'agent_stopped' : undefined;
      if (waiting && quiet >= nativeTimings.stallMs) throw Error(waiting);
      if (waiting !== pointer.waiting) {
        pointer.waiting = waiting;
        state.write(key, pointer);
        if (waiting && activeWake) wakeIfPending(question(receipt), 'waiting', activeWake, () => state.read(key));
      }
      if (cancelling && !idle && cancelling.active()) {
        try {
          focus.check(pane);
          await closeForCancel(adapter, pane);
          pointer.cancelled = true;
          break;
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          cancelling.refuse(['user_active', 'focus_unavailable'].includes(code) ? code : 'cancel_unconfirmed');
        }
      }
      await sleep(400);
    }
  } catch (error) {
    pointer.error = error instanceof Error && safeFailures.has(error.message) ? error.message : 'native_turn_unconfirmed';
  } finally {
    delete pointer.waiting;
    withdrawWake(question(receipt));
    pointer.cleanup = opening && !pointer.cancelled ? 'unconfirmed' : 'closed';
    const cleanupDeadline = Date.now() + nativeTimings.cleanupWaitMs;
    const remaining = () => Math.max(0, cleanupDeadline - Date.now());
    // Retry transient host/exit races, rechecking ownership before every
    // attempt. An unrelated or still-live unverified client must never be closed.
    for (const delay of [0, 200, 800, 2000]) {
      if (!verify || pointer.cleanup !== 'unconfirmed') break;
      const waitMs = Math.min(delay, remaining());
      if (waitMs > 0) await sleep(waitMs);
      if (remaining() === 0) {
        pointer.cleanup = pid ? 'kept' : 'unconfirmed';
        pointer.error ??= 'still_active';
        break;
      }
      try {
        let current = await verify(pid, 'cleanup', remaining());
        // A rejection is terminal only for its own turn. Unlike a successful
        // reply, preserve even an unsent draft after a visit to a failed tab.
        if (current && ((!pointer.proof && !failedTurn) || pointer.error || job.keep)) {
          pointer.cleanup = 'kept';
          break;
        }
        // The user may have typed into the same client during final flush.
        while (current && ['working', 'unknown'].includes(current.agent_status)) {
          if (remaining() === 0) {
            pointer.cleanup = 'kept';
            pointer.error ??= 'still_active';
            break;
          }
          await sleep(Math.min(400, remaining()));
          current = await verify(pid, 'cleanup', remaining());
        }
        if (pointer.cleanup === 'kept') break;
        if (!current || ['idle', 'done'].includes(current.agent_status)) {
          if (current && failedTurn) {
            focus!.check(pointer.target.pane);
            const latest = await readTurn(pointer, failedTurn, { refusal, timeout: Math.max(1, remaining()) })
              .catch(error => error instanceof TurnFailure ? error.failure : undefined);
            if (!latest || !('reason' in latest) || latest.reason !== pointer.failure?.reason || remaining() <= 0) {
              pointer.cleanup = 'kept';
              pointer.error = 'reply_unverified';
              break;
            }
            // OpenCode export can take seconds. Re-check owner and focus.
            if (kind === 'opencode') {
              current = await verify(pid, 'cleanup', remaining());
              if (!current || !['idle', 'done'].includes(current.agent_status) || remaining() <= 0) throw Error('user_active');
            }
            focus!.check(pointer.target.pane);
          }
          // A new prompt or a resumed task during final flush is not ours to close.
          const proof = pointer.proof;
          if (current && proof && (!proof.path || fileSize(proof.path) !== proof.end)) {
            const latest = await readTurn(pointer, proof, { timeout: Math.max(1, remaining()) });
            if (latest.added.length !== inputs || digest(latest.text) !== proof.answerHash) throw Error('user_active');
          }
          await adapter.closePane(pointer.target.pane, remaining());
          pointer.cleanup = 'closed';
        } else {
          pointer.cleanup = 'kept';
          pointer.error ??= 'still_active';
        }
      } catch (error) {
        if (error instanceof Error && ['user_active', 'focus_unavailable', 'unanswered'].includes(error.message)) {
          pointer.cleanup = 'kept';
          pointer.error ??= error.message === 'unanswered' ? 'user_active' : error.message;
          break;
        }
        if (remaining() > 0 && await paneGone(adapter, pointer.target.pane, remaining())) pointer.cleanup = 'closed';
      }
    }
    // Claude can flush its completion record during pane.close itself.
    // Only a verified final answer (not an intermediate one) beats cancellation.
    if (pointer.cancelled && kind === 'claude') {
      const ref = { session: assigned, path: claudePath(assigned) };
      const turn = await readTurn(pointer, ref, { requireTurnDuration: true }).catch(() => undefined);
      if (turn) {
        try { saveProof(ref, turn); }
        catch { pointer.error = 'steer_unconfirmed'; }
      }
    }
    if (logDir) {
      try { rmSync(logDir, { recursive: true, force: true }); } catch { /* never lose the receipt */ }
    }
    // Clients can flush trailing metadata on exit. Never adopt a later
    // request, even if its answer is byte-for-byte identical.
    if (pointer.resume && pointer.proof && fileSize(pointer.proof.path) !== pointer.proof.end) {
      delete pointer.resume;
      try {
        const turn = await readTurn(pointer, pointer.proof);
        if (turn.added.length === inputs && digest(turn.text) === pointer.proof.answerHash) pointer.resume = turn.cursor;
      } catch { /* The original result remains collectible. */ }
    }
    await release?.();
    focus?.stop();
    state.write(key, pointer);
    if (pointer.cancelled) {
      if (activeWake) withdrawWake(receipt);
      state.archive(key);
      return;
    }
    archiveDelivered(key);
    if (activeWake) {
      await sleep(nativeTimings.wakeDelayMs);
      wakeIfPending(receipt, pointer.proof ? 'result' : pointer.failure ? 'failed' : 'unconfirmed', activeWake, () => state.read(key));
    }
  }
}

function announceReceipt(receipt: string, pane: string) {
  try {
    process.stderr.write(`receipt=${receipt} pane=${pane}\n`);
  } catch { /* Never fail delivery if stderr pipe is closed. */ }
}

export async function nativeResult(receipt: string, parent: HostPane, submit?: Job, background = false, parentIsPi = true) {
  const parentSession = parent.agent_session?.value;
  const state = parentState(parent.pane_id, parentSession);
  const key = digest(receipt);
  const wake = wakeSession(process.env, parentIsPi);
  let exited = false;
  let announced = false;
  let proofSeenAt = 0;
  if (submit) {
    const child = spawn(join(import.meta.dirname, 'delegate'), ['internal-native'], {
      detached: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.on('error', () => { exited = true; });
    child.on('exit', () => { exited = true; });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ job: submit, receipt, parentSession, wake } satisfies Dispatch));
    child.unref();
  }
  const start = Date.now();
  for (;;) {
    const saved: Pointer | undefined = state.read(key);
    if (!saved) {
      if (!submit && state.archived(key)?.delivered) throw Error('already_collected');
      if (!submit || exited || Date.now() > start + 10000) throw Error('native_receipt_unavailable');
    } else {
      requireData(saved.receipt === receipt && nativeTargets.has(saved.kind));
      if (saved.cancelled) return cancelled(saved);
      const common = { receipt, pane: saved.target.pane, kind: saved.kind };
      if (submit && common.pane && !announced) {
        announced = true;
        announceReceipt(receipt, common.pane);
      }
      if (submit && background && saved.accepted && !saved.error) {
        return { ...common, status: 'submitted' as const, wake: !!saved.wake };
      }
      if (saved.failure && (saved.cleanup !== 'pending' || exited || Date.now() > saved.deadline + 15000)) {
        return { ...common, status: 'failed' as const, ...saved.failure, cleanup: saved.cleanup,
          phase: common.pane ? 'turn' : 'preflight', cleanupReason: saved.error };
      }
      if (saved.cleanup !== 'pending') {
        if (!saved.proof) return { ...common, status: 'unconfirmed' as const,
          reason: saved.error || 'native_turn_unconfirmed', cleanup: saved.cleanup };
        if (saved.cleanup === 'unconfirmed') {
          const candidate = await readProof(saved, saved.proof);
          return { ...common, status: 'unconfirmed' as const,
            reason: 'close_unconfirmed', cleanup: saved.cleanup, session: saved.proof.session,
            candidate };
        }
        return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
          reason: saved.error, cleanup: saved.cleanup, result: await readProof(saved, saved.proof) };
      }
      // A persisted proof must always be recoverable even after deadline/exit.
      if (saved.proof) {
        proofSeenAt ||= Date.now();
        if (background || exited || Date.now() - proofSeenAt >= nativeTimings.proofWaitMs) {
          const result = await readProof(saved, saved.proof);
          return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
            reason: saved.error, cleanup: 'pending' as const, result };
        }
        await sleep(100);
        continue;
      }
      if (exited || Date.now() > saved.deadline + 15000) throw Error('native_timeout');
      if (saved.waiting) return { ...common, status: 'unconfirmed' as const, reason: saved.waiting, cleanup: saved.cleanup };
      if (saved.accepted && Date.now() - start >= foregroundMs(!!saved.wake && !!wake)) {
        return { ...common, status: 'submitted' as const, wake: !!saved.wake && !!wake };
      }
    }
    await sleep(100);
  }
}
