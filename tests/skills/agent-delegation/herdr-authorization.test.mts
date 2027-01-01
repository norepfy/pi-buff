import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

let root = '';
let home = '';
let cwd = '';
let path = '';
let parent: { pane_id: string; terminal_id?: string; agent: string; tokens?: Record<string, string>;
  agent_session: { agent: string; kind: string; source: string; value: string } };
let authorize: typeof import('../../../skills/agent-delegation/scripts/policy.mts').authorize;
let confirmGrant: typeof import('../../../skills/agent-delegation/scripts/policy.mts').confirmGrant;
let sameGrant: typeof import('../../../skills/agent-delegation/scripts/policy.mts').sameGrant;
let validateThinking: typeof import('../../../skills/agent-delegation/scripts/policy.mts').validateThinking;
let resourceHelp: typeof import('../../../skills/agent-delegation/scripts/policy.mts').resourceHelp;
let piNeedsTrustFallback: typeof import('../../../skills/agent-delegation/scripts/policy.mts').piNeedsTrustFallback;
let markPiSession: typeof import('../../../skills/agent-delegation/scripts/state.mts').markPiSession;

before(async () => {
  root = join(tmpdir(), 'ad-auth-' + Math.random().toString(36).slice(2));
  home = join(root, 'home');
  cwd = join(root, 'repo');
  path = join(home, 'session.jsonl');
  mkdirSync(join(home, '.agents'), { recursive: true });
  mkdirSync(join(cwd, '.agents'), { recursive: true });
  mkdirSync(join(cwd, '.git'), { recursive: true });
  writeFileSync(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path, '');
  process.env.HOME = home;
  process.chdir(cwd);
  ({ authorize, confirmGrant, sameGrant, validateThinking, resourceHelp, piNeedsTrustFallback } =
    await import('../../../skills/agent-delegation/scripts/policy.mts'));
  ({ markPiSession } = await import('../../../skills/agent-delegation/scripts/state.mts'));
});

beforeEach(() => {
  rmSync(join(home, '.agent-delegation'), { recursive: true, force: true });
  delete process.env.PI_CODING_AGENT_DIR;
  parent = { pane_id: 'p1', agent: 'pi', agent_session: { agent: 'pi', kind: 'path', source: 'herdr:pi', value: path } };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

test('caller binding supports every target without a separate grant manager', async () => {
  const { nativeTargets } = await import('../../../skills/agent-delegation/scripts/parent.mts');
  const all = ['pi', ...nativeTargets];
  for (const agent of all) {
    const caller = agent === 'pi' ? parent : { pane_id: 'p2', agent, agent_session: {
      agent, kind: 'id', source: 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent),
      value: agent === 'opencode' ? 'ses_test' : '12345678-1234-4234-8234-123456789abc',
    } };
    for (const target of all) {
      const bound = authorize(target, undefined, caller);
      assert.equal(bound.grant.cross, target !== agent ? true : undefined);
      assert.equal(bound.grant.pane, caller.pane_id);
    }
  }
  assert.throws(() => authorize('unknown', undefined, parent), /interactive_adapter_required/);
  assert.throws(() => authorize('agy', '--other-option', parent), /invalid_model/);
});

test('confirmGrant rejects a replaced or moved caller session before submission', async () => {
  const first = authorize('claude', 'claude-sonnet-4-6', parent, 'high');
  assert.equal(first.model, 'claude-sonnet-4-6');
  assert.equal(first.thinking, 'high');
  await confirmGrant({ ...first, kind: 'claude', task: 'review' }, async () => parent);

  const otherPath = join(home, 'other.jsonl');
  writeFileSync(otherPath, '');
  const replaced = { ...parent, agent_session: { ...parent.agent_session, value: otherPath } };
  await assert.rejects(confirmGrant({ ...first, kind: 'claude', task: 'review' }, async () => replaced), /caller_changed/);

  const replaceHeader = (id: string) => writeFileSync(path, JSON.stringify({ type: 'session', timestamp: 'start', id }) + '\n');
  replaceHeader('orig');
  const beforeHeader = authorize('pi', undefined, parent);
  replaceHeader('next');
  const afterHeader = authorize('pi', undefined, parent);
  assert.equal(sameGrant(beforeHeader.grant, afterHeader.grant), false);
  await assert.rejects(confirmGrant({ ...beforeHeader, kind: 'pi', task: 'review' }, async () => parent), /caller_changed/);
  writeFileSync(path, '');
});

test('validateThinking validates safe tokens without hard-coded level drift and rejects unsupported OpenCode', () => {
  assert.equal(validateThinking('pi', 'xhigh'), 'xhigh');
  assert.equal(validateThinking('pi', 'ultra'), 'ultra');
  assert.throws(() => validateThinking('pi', '--bad'), /invalid_thinking/);
  assert.throws(() => validateThinking('pi', ''), /invalid_thinking/);
  assert.equal(validateThinking('claude', 'high'), 'high');
  assert.equal(validateThinking('claude', 'persistent'), 'persistent');
  assert.throws(() => validateThinking('claude', 'HIGH'), /invalid_thinking/);
  assert.equal(validateThinking('agy', 'none'), 'none');
  assert.equal(validateThinking('agy', 'max'), 'max');
  assert.throws(() => validateThinking('agy', 'has space'), /invalid_thinking/);
  assert.equal(validateThinking('codex', 'xhigh'), 'xhigh');
  assert.throws(() => validateThinking('codex', '--bad'), /invalid_thinking/);
  assert.throws(() => validateThinking('opencode', 'high'), /thinking_unsupported/);
});

test('help advertises models query and does not advertise grant/revoke/--authorized', () => {
  const help = resourceHelp();
  assert.match(help, /delegate models/);
  assert.doesNotMatch(help, /--authorized|grant --kind|revoke --kind/);
});

test('delegation markers remain preserved without blocking caller-owned dispatch', () => {
  const workerPath = join(home, 'worker.jsonl');
  writeFileSync(workerPath, '');
  const rootAuth = authorize('pi', undefined, parent);
  markPiSession(workerPath);
  const child = { ...parent, pane_id: 'child', agent_session: { ...parent.agent_session, value: workerPath } };
  const childAuth = authorize('claude', undefined, child);
  assert.notEqual(childAuth.grant.owner, rootAuth.grant.owner);
  assert.equal(childAuth.grant.cross, true);
});

test('legacy project and global settings are ignored', () => {
  const global = join(home, '.agents', 'agent-delegation.json');
  const local = join(cwd, '.agents', 'agent-delegation.json');
  writeFileSync(global, '{"harnesses":{"agy":{},"pi":{"models":["global/only"]}}}');
  writeFileSync(local, '{"harnesses":{"claude":{},"pi":{"models":["project/only"]}}}');
  assert.equal(authorize('pi', undefined, parent).model, undefined);
  assert.equal(authorize('pi', 'other/valid', parent).model, 'other/valid');
  assert.equal(authorize('claude', 'sonnet', parent).model, 'sonnet');
  rmSync(global, { force: true });
  rmSync(local, { force: true });
});

test('unresolved Pi trust is noninteractive without overriding saved decisions', () => {
  const dir = join(root, 'pi-agent');
  mkdirSync(dir, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = dir;
  assert.equal(piNeedsTrustFallback(), true);
  writeFileSync(join(dir, 'settings.json'), '{"defaultProjectTrust":"never"}');
  assert.equal(piNeedsTrustFallback(), false);
  writeFileSync(join(dir, 'settings.json'), '{"defaultProjectTrust":"always"}');
  assert.equal(piNeedsTrustFallback(), false);
  writeFileSync(join(dir, 'settings.json'), '{}');
  writeFileSync(join(dir, 'trust.json'), JSON.stringify({ [cwd]: true }));
  assert.equal(piNeedsTrustFallback(), false);
});
