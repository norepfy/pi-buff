import { isAbsolute, basename, resolve } from 'node:path';
import type { HostPane } from './host.mts';
import { hookSource, sourceFor } from './host-identity.mts';
import { piPath } from './pi-reply.mts';
import { requireData } from './transcripts.mts';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const nativeTargets = new Set(['claude', 'codex', 'opencode', 'agy']);

// Validate the hook binding independently of transcript availability. A pane
// label, model or process name alone never identifies the initiating harness.
export function sessionBinding(p: HostPane): { agent: string; id: string; path?: string } {
  const s = p.agent_session;
  requireData(typeof p.pane_id === 'string' && p.pane_id.trim() && s && typeof s.agent === 'string' &&
    typeof s.value === 'string' && s.value && (p.agent === undefined || p.agent === s.agent));
  const { agent, kind, value } = s;
  const expected = (p[sourceFor] ?? hookSource)(agent, p.pane_id);
  if (agent === 'pi') return { agent, id: piPath(s, expected) };
  requireData(expected && s.source === expected);
  if (agent === 'opencode') {
    requireData(kind === 'id' && /^ses_[\w-]+$/.test(value));
    return { agent, id: value };
  }
  requireData(nativeTargets.has(agent));
  if (kind === 'id') {
    requireData(uuid.test(value));
    return { agent, id: value };
  }
  requireData(kind === 'path' && isAbsolute(value) && resolve(value) === value);
  const id = agent === 'agy'
    ? value.match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/)?.[1]
    : agent === 'codex' ? basename(value).match(/^rollout-.*-([\da-f-]{36})\.jsonl$/i)?.[1]
    : basename(value, '.jsonl');
  requireData(value.endsWith('.jsonl') && id && uuid.test(id));
  return { agent, id, path: value };
}

export function parentKind(p: HostPane): string {
  return sessionBinding(p).agent;
}
