// A live breaker, not a second source of account state. A reset, a top-up
// or a changed login takes effect at the next dispatch, even in another parent.
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { future, type Failure } from './failures.mts';

// Bound the process group and the whole exchange, not each notification.
// Wrappers can exit first, leaving a child holding stdout open.
export async function codexRead<T>(cwd: string, read: (request: (method: string, params?: object) => Promise<any>,
  codexHome: string) => Promise<T>) {
  const child = spawn('codex', ['app-server', '--stdio'], { cwd, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  let stopped = false, bytes = 0;
  function stop() {
    if (stopped) return;
    stopped = true;
    lines.close();
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
    }
  }
  const timer = setTimeout(stop, 7000);
  child.on('error', stop);
  child.stdin.on('error', stop);
  child.stdout.on('data', chunk => { if ((bytes += chunk.length) > 1024 * 1024) stop(); });
  try {
    let sequence = 0;
    const replies = lines[Symbol.asyncIterator]();
    async function request(method: string, params = {}) {
      const id = ++sequence;
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      for (;;) {
        const { done, value } = await replies.next();
        if (done) throw Error('no_reply');
        const row = JSON.parse(value);
        if (row.id !== id) continue;
        if (!row.result || row.error) throw Error('no_result');
        return row.result;
      }
    }
    const init = await request('initialize', { clientInfo: { name: 'agent-delegation', version: '1' } });
    child.stdin.write('{"method":"initialized"}\n');
    const result = await read(request, init.codexHome);
    if (!stopped) return result;
  } finally {
    clearTimeout(timer);
    stop();
  }
}

async function codex(model?: string): Promise<Failure | undefined> {
  return codexRead<Failure | undefined>(process.cwd(), async (request, home) => {
    if (home !== join(homedir(), '.codex')) return;
    const { config } = await request('config/read', { cwd: process.cwd() });
    if (!config || config.profile || (config.model_provider ?? 'openai') !== 'openai' ||
        (model && model !== config.model)) return;
    if ((await request('account/read')).account?.type !== 'chatgpt') return;
    const { accountId, ordinaryUsageAllowed, rateLimits: limit, rateLimitsByLimitId: pools } =
      await request('account/rateLimits/read');
    // 100% can be rounded. Both views of the sole pool must rule out credits.
    if (!accountId || ordinaryUsageAllowed !== false || Object.keys(pools ?? {}).length !== 1 ||
        [limit, pools.codex].some(p => p?.limitId !== 'codex' ||
          p.credits?.hasCredits !== false || p.credits.unlimited !== false)) return;
    const reason = limit.rateLimitReachedType?.endsWith('_credits_depleted') ? 'insufficient_balance' : 'quota_exhausted';
    const resets = [limit.primary, limit.secondary].filter(w => w?.usedPercent >= 100).map(w => w.resetsAt * 1000);
    return { reason, quota: 'codex', resetAt: future(Math.max(...resets)) };
  });
}

export async function preflight(kind: string, model?: string, usesDefaultHostConfig = false): Promise<Failure | undefined> {
  // Only the local default account/configuration. A helper with a different
  // HOME or an alternate host socket may not represent the new child shell.
  const env = process.env;
  if (!usesDefaultHostConfig) return;
  try {
    // agy's usage reports pools, not which pool will serve the selected model.
    // Let the native turn report a linked refusal rather than guessing from its name.
    if (kind === 'codex' && !env.OPENAI_API_KEY && !env.CODEX_API_KEY && !env.OPENAI_BASE_URL &&
        (!env.CODEX_HOME || env.CODEX_HOME === join(homedir(), '.codex'))) return await codex(model);
  } catch { /* Inconclusive is not a refusal. Preserve normal interactive delivery. */ }
}
