// Read the native catalogue only on request or to prevent Pi's fuzzy model matching.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { codexRead } from './preflight.mts';

const exec = promisify(execFile);
const token = /^[a-zA-Z0-9][a-zA-Z0-9._:@+/-]{0,127}$/;
type Model = { id: string; thinkingSupported?: boolean; supportedReasoningEfforts?: string[] };

async function output(cmd: string, args: string[], cwd: string, help = false) {
  const { stdout, stderr } = await exec(cmd, args, {
    cwd, timeout: help ? 5000 : 10000, env: { ...process.env, NO_COLOR: '1' },
  });
  return help ? stdout + '\n' + stderr : stdout;
}

export async function piModels(cwd: string, provider?: string) {
  const list = await output('pi', ['--no-extensions', '--list-models'], cwd);
  const models: Model[] = [];
  for (const row of list.split('\n')) {
    const [name, model, context, , thinking] = row.trim().split(/\s+/);
    if (!model || !/^\d/.test(context) || (provider && name !== provider)) continue;
    const thinkingSupported = thinking === 'yes' ? true : thinking === 'no' ? false : undefined;
    models.push({ id: name + '/' + model, thinkingSupported });
  }
  return models;
}

async function listModels(kind: string, cwd: string, provider?: string): Promise<Model[]> {
  if (kind === 'pi') return piModels(cwd, provider);
  if (kind === 'claude') return []; // No native listing.
  if (kind === 'codex') {
    return await codexRead(cwd, async request => {
      const models: Model[] = [];
      let cursor: string | undefined;
      do {
        const page = await request('model/list', { includeHidden: false, modelProvider: provider, cursor });
        for (const item of page.data) {
          const id = item.model ?? item.id;
          if (typeof id !== 'string' || !id) continue;
          const supportedReasoningEfforts = item.supportedReasoningEfforts
            ?.map((e: { reasoningEffort: string }) => e.reasoningEffort)
            .filter((level: unknown) => typeof level === 'string');
          models.push({ id, supportedReasoningEfforts });
        }
        cursor = page.nextCursor;
      } while (cursor);
      return models;
    }) ?? [];
  }
  const args = kind === 'agy' ? ['models'] : ['models', ...(provider ? [provider] : []), '--pure'];
  const list = await output(kind, args, cwd);
  const models: Model[] = [];
  for (const raw of list.split('\n')) {
    const id = raw.trim().replace(/^[-*]\s+/, '');
    if (!token.test(id)) continue;
    if (kind === 'opencode') {
      if (!id.includes('/') || (provider && !id.startsWith(provider + '/'))) continue;
    } else if (!/[-_./]/.test(id)) continue;
    models.push({ id });
  }
  return models;
}

async function reasoning(kind: string, cwd: string) {
  if (kind === 'opencode') return { status: 'unsupported', flag: null };
  const pi = kind === 'pi';
  const args = pi ? ['--no-extensions', '--help'] : ['--help'];
  const help = await output(kind, args, cwd, true).catch(() => '');
  const pattern = pi ? /--thinking\s+<level>\s+Set thinking level:\s*([^\n]+)/i
    : /--effort\s+[^\n(]*\s*\(([^)]+)\)/i;
  const levels = help.match(pattern)?.[1].split(/[|,\s]+/).filter(s => /^[a-z][a-z0-9_-]*$/.test(s));
  return { flag: pi ? '--thinking' : '--effort', perModel: false, levels,
    status: levels?.length ? 'flag_declared' : 'unverifiable' };
}

export async function queryModels(kind: string, provider?: string, cwd = process.cwd()) {
  if (!['pi', 'agy', 'claude', 'opencode', 'codex'].includes(kind)) throw Error('interactive_adapter_required');
  if (provider !== undefined && !token.test(provider)) throw Error('invalid_provider');
  const filtered = kind !== 'agy' && kind !== 'claude';
  const [models, flags] = await Promise.all([
    listModels(kind, cwd, provider).catch(() => [] as Model[]),
    kind === 'codex' ? undefined : reasoning(kind, cwd),
  ]);
  return {
    kind, provider, providerFilter: filtered ? 'supported' : 'unsupported',
    status: models.length ? 'ok' : 'unverifiable', models,
    reasoning: flags ?? {
      status: models.some(m => m.supportedReasoningEfforts?.length) ? 'native_per_model' : 'unverifiable',
      perModel: true, flag: '-c model_reasoning_effort=<level>',
    },
  };
}
