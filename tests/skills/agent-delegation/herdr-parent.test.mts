import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parentKind, sessionBinding } from '../../../skills/agent-delegation/scripts/parent.mts';
import { hostIdentity } from '../../../skills/agent-delegation/scripts/host-identity.mts';
import { selectHost } from '../../../skills/agent-delegation/scripts/host.mts';

test('adapter and receipt namespace agree even with stale or nested host variables', () => {
  const tern = { TERN_PANE: '23', TERN_PANE_SOCKET: '/tern' };
  const mixed = { ...tern, HERDR_SOCKET_PATH: '/herdr' };
  for (const env of [tern, mixed]) {
    const identity = hostIdentity(env);
    assert.equal(identity.host, 'tern');
    assert.equal(identity.pane, '23');
    assert.equal(identity.socket, '/tern');
    const adapter = selectHost(env);
    assert.equal(adapter.name, 'tern');
    assert.equal(adapter.native, undefined);
    assert.deepEqual([...adapter.supportedTargets], ['pi']);
  }
  for (const env of [{ HERDR_PANE_ID: 'p1' }, { HERDR_ENV: '1' }]) {
    const merged = { ...mixed, ...env };
    const identity = hostIdentity(merged);
    assert.equal(identity.host, 'herdr');
    assert.equal(identity.socket, '/herdr');
    const adapter = selectHost(merged);
    assert.equal(adapter.name, 'herdr');
    assert.ok(adapter.native);
    assert.ok(adapter.supportedTargets.has('pi') && adapter.supportedTargets.has('claude'));
  }
});

test('Tern hooks require the correct pane, harness and absolute Pi session path', () => {
  const binding = (pane_id: string, source: string, value = '/file.jsonl', agent = 'pi') =>
    sessionBinding({ pane_id, agent_session: { agent, kind: 'path', source, value } });
  assert.throws(() => binding('p1', 'tern:pi'));
  assert.throws(() => binding('tern:1', 'herdr:pi'));
  assert.throws(() => binding('tern:1', 'tern:pi', 'relative.jsonl'));
  assert.throws(() => binding('tern:1', 'tern:pi', '/file'));
  assert.throws(() => binding('tern:1', 'herdr:claude', '/00000000-0000-4000-8000-000000000123.jsonl', 'claude'));
});

test('sessionBinding validates hook bindings and identifies parent harness', () => {
  const uuid = '00000000-0000-4000-8000-000000000123';
  assert.equal(parentKind({
    pane_id: 'p1', agent: 'claude',
    agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: uuid },
  }), 'claude');
  assert.equal(sessionBinding({
    pane_id: 'p1', agent: 'agy',
    agent_session: { agent: 'agy', kind: 'id', source: 'herdr:antigravity_cli', value: uuid },
  }).id, uuid);
  assert.equal(parentKind({
    pane_id: 'p1', agent: 'opencode',
    agent_session: { agent: 'opencode', kind: 'id', source: 'herdr:opencode', value: 'ses_abc123' },
  }), 'opencode');
  assert.equal(parentKind({
    pane_id: 'tern:1', agent: 'pi',
    agent_session: { agent: 'pi', kind: 'path', source: 'tern:pi', value: '/tmp/session.jsonl' },
  }), 'pi');
  assert.throws(() => sessionBinding({
    pane_id: 'p1', agent: 'claude',
    agent_session: { agent: 'claude', kind: 'id', source: 'unverified', value: uuid },
  }));
});
