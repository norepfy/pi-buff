// Optional metadata-only wake notification via pi-wake's session inbox.
// Never store prompts, answers or instructions; never inject into a terminal.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { digest } from './state.mts';

const outcomes = ['result', 'failed', 'unconfirmed', 'waiting'] as const;
type Outcome = typeof outcomes[number];
const sessionPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function wakeSession(env: NodeJS.ProcessEnv = process.env, parentIsPi = true): string | undefined {
  if (!parentIsPi) return undefined;
  const session = env.PI_SESSION_ID;
  if (!session || !sessionPattern.test(session)) return undefined;
  if (env.PI_WAKE_ACTIVE_SESSION !== session || !env.PI_WAKE_ROOT) return undefined;
  return session;
}

// pi-wake delivers each event name once. A question must not use up the result's.
export const question = (receipt: string) => receipt + ':waiting';

export const wakeId = (receipt: string) => digest(receipt).slice(0, 32);

function eventPath(receipt: string, session: string, env: NodeJS.ProcessEnv) {
  return join(env.PI_WAKE_ROOT!, 'inbox', session, wakeId(receipt) + '.json');
}

function registration(receipt: string, session: string, env: NodeJS.ProcessEnv) {
  return join(env.PI_WAKE_ROOT!, 'running', session, wakeId(receipt));
}

export function wakeMuted(receipt: string) {
  const session = wakeSession();
  return !!session && existsSync(registration(receipt, session, process.env) + '.muted');
}

function remove(path: string) {
  try { unlinkSync(path); } catch { /* Optional notification bookkeeping. */ }
}

// The public ID correlates with delegate status; the receipt stays in the parent store.
export function trackWake(receipt: string, label: string, session: string, env = process.env) {
  if (session !== wakeSession(env)) return;
  const path = registration(receipt, session, env) + '.json';
  const started = Date.now();
  writeRecord(path, { source: label, kind: 'watch_lost', count: 1, time: Math.floor(started / 1000),
    launch: env.PI_WAKE_LAUNCH && basename(env.PI_WAKE_LAUNCH),
    started, pid: process.pid, manager: 'agent-delegation' });
}

export function withdrawWake(receipt: string, env: NodeJS.ProcessEnv = process.env) {
  const session = wakeSession(env);
  if (!session) return;
  const path = registration(receipt, session, env);
  remove(path + '.json');
  remove(eventPath(receipt, session, env));
  remove(path + '.muted');
}

export function publishWake(
  receipt: string,
  outcome: Outcome,
  session?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const active = wakeSession(env);
  if (!active || (session !== undefined && session !== active)) return false;
  if (!outcomes.includes(outcome)) return false;
  return writeRecord(eventPath(receipt, active, env), {
    source: 'agent-delegation',
    kind: outcome,
    launch: env.PI_WAKE_LAUNCH && basename(env.PI_WAKE_LAUNCH),
    state: ({ result: 'result', failed: 'failure', unconfirmed: 'unknown', waiting: 'progress' })[outcome],
    count: 1,
    time: Math.floor(Date.now() / 1000),
  });
}

function writeRecord(path: string, event: object) {
  const dir = dirname(path);
  const tmp = join(dir, '.' + randomUUID());
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(event), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* Best-effort temp cleanup. */ }
    return false;
  }
}

// A collector can retire the receipt between the first read and atomic rename.
// Whichever side finishes last must remove the now-stale inbox entry.
export function wakeIfPending(receipt: string, outcome: Outcome, session: string,
  read: () => { delivered?: boolean } | undefined, env: NodeJS.ProcessEnv = process.env) {
  const pending = () => {
    try {
      const latest = read();
      return latest && !latest.delivered;
    } catch { return false; } // Pi throws for a forgotten receipt.
  };
  if (session !== wakeSession(env)) return;
  const path = registration(receipt, session, env);
  const muted = path + '.muted';
  if (pending() && !existsSync(muted)) publishWake(receipt, outcome, session, env);
  remove(path + '.json');
  if (existsSync(muted) || !pending()) withdrawWake(receipt, env);
}
