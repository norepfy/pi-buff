import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

let root = '';
let home = '';
let cwd = '';
let global = '';
let local = '';
let path = '';
let parent: { pane_id: string; terminal_id?: string; agent: string; tokens?: Record<string, string>;
  agent_session: { agent: string; kind: string; source: string; value: string } };
let authorize: typeof import('../../../skills/agent-delegation/scripts/policy.mts').authorize;
let confirmGrant: typeof import('../../../skills/agent-delegation/scripts/policy.mts').confirmGrant;
let setSessionGrant: typeof import('../../../skills/agent-delegation/scripts/policy.mts').setSessionGrant;
const revokeGrant = (kind: string, pane: typeof parent) => setSessionGrant(kind, pane, false);
let resourceHelp: typeof import('../../../skills/agent-delegation/scripts/policy.mts').resourceHelp;
let piNeedsTrustFallback: typeof import('../../../skills/agent-delegation/scripts/policy.mts').piNeedsTrustFallback;
let sessionMarker: typeof import('../../../skills/agent-delegation/scripts/state.mts').sessionMarker;

const withSession = (kind: string, model?: string, pane = parent) =>
  authorize(kind, model, pane, 'session');

before(async () => {
  root = join(tmpdir(), 'ad-auth-' + Math.random().toString(36).slice(2));
  home = join(root, 'home');
  cwd = join(root, 'repo');
  global = join(home, '.agents', 'agent-delegation.json');
  local = join(cwd, '.agents', 'agent-delegation.json');
  path = join(home, 'session.jsonl');
  mkdirSync(join(home, '.agents'), { recursive: true });
  mkdirSync(join(cwd, '.agents'), { recursive: true });
  mkdirSync(join(cwd, '.git'), { recursive: true });
  writeFileSync(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path, '');
  process.env.HOME = home;
  process.chdir(cwd);
  ({ authorize, confirmGrant, setSessionGrant, resourceHelp, piNeedsTrustFallback } =
    await import('../../../skills/agent-delegation/scripts/policy.mts'));
  ({ sessionMarker } = await import('../../../skills/agent-delegation/scripts/state.mts'));
});

beforeEach(() => {
  rmSync(global, { force: true });
  rmSync(local, { force: true });
  rmSync(join(home, '.agent-delegation'), { recursive: true, force: true });
  delete process.env.PI_CODING_AGENT_DIR;
  parent = { pane_id: 'p1', agent: 'pi', agent_session: { agent: 'pi', kind: 'path', source: 'herdr:pi', value: path } };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

test('explicit cross-harness scope applies to every other supported target and not to self', async () => {
  const { nativeTargets } = await import('../../../skills/agent-delegation/scripts/parent.mts');
  const all = ['pi', ...nativeTargets];
  for (const agent of all) {
    const caller = agent === 'pi' ? parent : { pane_id: 'p2', agent, agent_session: {
      agent, kind: 'id', source: 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent),
      value: agent === 'opencode' ? 'ses_test' : '12345678-1234-4234-8234-123456789abc',
    } };
    for (const target of all) if (target !== agent) assert.equal(withSession(target, undefined, caller).grant.cross, true);
    assert.throws(() => withSession(agent, undefined, caller), /invalid_authorization/);
  }
});

test('same-harness defaults freely; session authorization persists until revoked', async () => {
  const read = <T,>() => Promise.resolve({ pane: parent } as T);
  assert.equal(authorize('pi', 'provider/fast', parent).model, 'provider/fast');
  assert.equal(authorize('pi', undefined, parent).grant.cross, undefined);
  assert.match(resourceHelp(parent), /revoke --kind NAME/);

  assert.throws(() => authorize('claude', undefined, parent), /authorization_required/);
  const first = withSession('claude', 'claude-sonnet-4-6');
  assert.equal(first.grant.cross, true);
  assert.equal(first.grant.issue, 'session');
  assert.equal(first.model, 'claude-sonnet-4-6');

  // Persist on submit.
  await confirmGrant({ ...first, kind: 'claude', task: 'review' }, read, true);

  // Subsequent calls reuse the session grant without --authorized and allow model switching.
  assert.equal(authorize('claude', undefined, parent).grant.issue, undefined);
  assert.equal(authorize('claude', 'other', parent).model, 'other');
  assert.equal(withSession('claude', 'other').grant.issue, undefined);

  // Revoking removes the grant immediately; re-authorizing with --authorized works on first try.
  assert.deepEqual(await revokeGrant('claude', parent), { status: 'revoked', kind: 'claude' });
  assert.deepEqual(await revokeGrant('claude', parent), { status: 'none', kind: 'claude' });
  assert.throws(() => authorize('claude', undefined, parent), /authorization_required/);
  assert.equal(withSession('claude', undefined).grant.issue, 'session');
});

test('a replacement Pi session at the same path cannot reuse the previous grant', async () => {
  const replace = (id: string) => writeFileSync(path, JSON.stringify({ type: 'session', timestamp: 'start', id }) + '\n');
  try {
    replace('original');
    await setSessionGrant('agy', parent, true);
    assert.ok(authorize('agy', undefined, parent));
    replace('replacement');
    assert.throws(() => authorize('agy', undefined, parent), /authorization_required/);
  } finally { writeFileSync(path, ''); }
});

test('one dispatch never creates, broadens, cancels or revives a session grant', async () => {
  const read = <T,>() => Promise.resolve({ pane: parent } as T);
  const job = () => ({ ...authorize('agy', 'm', parent, 'once'), kind: 'agy', task: 'review' });
  const submit = () => confirmGrant(job(), read, true);
  await submit();
  assert.throws(() => authorize('agy', 'm', parent), /authorization_required/);
  const child = { ...parent, pane_id: 'p2', agent_session: { ...parent.agent_session, value: join(home, 'worker.jsonl') } };
  writeFileSync(child.agent_session.value, '');
  sessionMarker('delegated', child.agent_session.value).claim(job().grant.root);
  assert.throws(() => authorize('agy', 'm', child, 'once'), /root_grant_required/);
  await setSessionGrant('agy', parent, true);
  await submit();
  assert.equal(authorize('agy', 'm', child).model, 'm');
  await revokeGrant('agy', parent);
  const stale = job();
  await revokeGrant('agy', parent);
  await assert.rejects(confirmGrant(stale, read, true), /authorization_changed/);
  await submit();
  assert.throws(() => authorize('agy', 'm', child), /root_grant_revoked/);
  assert.throws(() => authorize('agy', 'm', parent), /authorization_required/);
});

test('changing one session grant leaves others usable and regranting cannot revive a stale dispatch', async () => {
  const read = <T,>() => Promise.resolve({ pane: parent } as T);
  const job = (kind: string) => ({ ...authorize(kind, undefined, parent), kind, task: 'review' });
  await setSessionGrant('claude', parent, true);
  const kept = job('claude');
  await setSessionGrant('agy', parent, true);
  const stale = job('agy');
  await revokeGrant('agy', parent);
  assert.throws(() => job('agy'), /authorization_required/);
  await confirmGrant(kept, read, true);
  await setSessionGrant('agy', parent, true);
  await assert.rejects(confirmGrant(stale, read, true), /authorization_changed/);
  await confirmGrant(job('agy'), read, true);
});

test('revoke during an in-flight first authorization prevents launch and grant persistence', async () => {
  const read = <T,>() => Promise.resolve({ pane: parent } as T);
  const first = withSession('claude', 'm1');
  assert.equal(first.grant.issue, 'session');
  assert.deepEqual(await revokeGrant('claude', parent), { status: 'none', kind: 'claude' });
  await assert.rejects(confirmGrant({ ...first, kind: 'claude', task: 'review' }, read, true), /authorization_changed/);
  assert.throws(() => authorize('claude', undefined, parent), /authorization_required/);
});

test('concurrent first submissions never revive a revoked generation', async () => {
  const jobs = Array.from({ length: 4 }, () => ({ ...withSession('claude'), kind: 'claude', task: 'review' }));
  const read = <T,>() => Promise.resolve({ pane: parent } as T);
  const submissions = jobs.map(job => confirmGrant(job, read, true).catch(error => {
    assert.match(error.message, /authorization_changed/);
  }));
  await Promise.all([...submissions, revokeGrant('claude', parent)]);
  assert.throws(() => authorize('claude', undefined, parent), /authorization_required/);
  assert.equal(withSession('claude').grant.gen, 1);
});

test('root grants follow the live delegation tree, not a pane, turn, directory or sibling root', async () => {
  const makePi = (name: string) => {
    const value = join(home, name + '.jsonl');
    writeFileSync(value, '');
    return { ...parent, pane_id: name, agent_session: { ...parent.agent_session, value } };
  };
  const child = makePi('child'), grandchild = makePi('grandchild'), unrelated = makePi('other');
  const first = authorize('pi', undefined, parent);
  sessionMarker('delegated', child.agent_session.value).claim(first.grant.root);
  const second = authorize('pi', undefined, child);
  sessionMarker('delegated', grandchild.agent_session.value).claim(second.grant.root);
  assert.throws(() => withSession('claude', undefined, child), /root_grant_required/);
  for (const active of [true, false]) {
    await assert.rejects(setSessionGrant('claude', grandchild, active), /root_session_required/);
  }
  assert.deepEqual(await setSessionGrant('claude', parent, true), { status: 'granted', kind: 'claude' });
  assert.throws(() => authorize('claude', undefined, unrelated), /authorization_required/);
  assert.throws(() => authorize('agy', undefined, child), /root_grant_required/);
  const resumed = { ...grandchild, pane_id: 'after-wake', tokens: { hd_parent: 'new-pane' } };
  const read = <T,>() => Promise.resolve({ pane: resumed } as T);
  const dispatch = () => ({ ...authorize('claude', 'sonnet', resumed), kind: 'claude', task: 'review' });
  const job = dispatch();
  await confirmGrant(job, read, true);
  await revokeGrant('pi', parent);
  for (const caller of [parent, child, resumed])
    assert.throws(() => authorize('pi', undefined, caller), /root_grant_revoked/);
  assert.ok(authorize('pi', undefined, unrelated));
  await setSessionGrant('pi', parent, true);
  assert.ok(authorize('pi', undefined, resumed));
  assert.equal(withSession('claude', undefined, child).grant.issue, undefined);
  assert.equal(job.grant.root?.id, path);

  const other = join(home, 'other-project');
  mkdirSync(join(other, '.agents'), { recursive: true });
  writeFileSync(join(other, '.agents', 'agent-delegation.json'), '{"harnesses":{"claude":{"models":["opus"]}}}');
  process.chdir(other);
  try {
    assert.equal(dispatch().model, 'sonnet');
    assert.equal(authorize('claude', undefined, child).model, undefined);
    await revokeGrant('claude', parent);
    assert.throws(() => withSession('claude', 'opus', resumed), /root_grant_revoked/);
  } finally { process.chdir(cwd); }
  assert.throws(dispatch, /root_grant_revoked/);
  await setSessionGrant('claude', parent, true);
  await assert.rejects(confirmGrant(job, read, true), /authorization_changed/);
  await confirmGrant(dispatch(), read, true);
});

test('a native descendant uses the same grant record even for its own harness', async () => {
  const id = '00000000-0000-4000-8000-000000000123';
  const child = { pane_id: 'c', agent: 'claude',
    agent_session: { agent: 'claude', source: 'herdr:claude', kind: 'path', value: join(home, id + '.jsonl') } };
  const first = withSession('claude');
  await confirmGrant({ ...first, kind: 'claude', task: 'review' }, <T,>() => Promise.resolve({ pane: parent } as T), true);
  sessionMarker('delegated', id).claim(first.grant.root);
  assert.equal(authorize('claude', undefined, child).grant.cross, undefined);
  await setSessionGrant('agy', parent, true);
  assert.equal(authorize('agy', undefined, child).grant.issue, undefined);
  await revokeGrant('agy', parent);
  assert.throws(() => authorize('agy', undefined, child), /root_grant_revoked/);
  await revokeGrant('claude', parent);
  assert.throws(() => authorize('claude', undefined, child), /root_grant_revoked/);
});

test('token-only and old empty markers never become independent roots', () => {
  const childWithToken = { ...parent, tokens: { hd_parent: 'outer' } };
  assert.equal(authorize('pi', undefined, childWithToken).grant.cross, undefined);
  assert.throws(() => withSession('agy', undefined, childWithToken), /delegation_root_unknown/);
  assert.throws(() => authorize('agy', undefined, childWithToken), /delegation_root_unknown/);
  assert.doesNotMatch(resourceHelp(childWithToken), /--authorized/);

  const markerSession = join(home, 'worker.jsonl');
  writeFileSync(markerSession, '');
  const childWithMarker = { ...parent, agent_session: { ...parent.agent_session, value: markerSession } };
  sessionMarker('delegated', markerSession).claim();
  assert.equal(authorize('pi', undefined, childWithMarker).grant.cross, undefined);
  assert.throws(() => withSession('agy', undefined, childWithMarker), /delegation_root_unknown/);
});

test('a retained worker cannot claim a fresh root; a later login in its terminal needs its own grant', async () => {
  const { remember, bindParent } = await import('../../../skills/agent-delegation/scripts/pi-recovery.mts');
  const { spawnSync } = await import('node:child_process');
  // Use an exited child, not an assumed unused PID.
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  const first = authorize('pi', undefined, parent).grant.root;
  const file = join(home, 'delegated.jsonl');
  const worker = { ...parent, pane_id: 'worker', terminal_id: 'original', tokens: { hd_parent: parent.pane_id },
    agent_session: { ...parent.agent_session, value: file } };
  const next = { ...worker, agent_session: { ...parent.agent_session, value: join(home, 'fresh.jsonl') } };
  const prior = process.env.HERDR_PANE_ID;
  try {
    process.env.HERDR_PANE_ID = parent.pane_id;
    bindParent(path);
    const retain = (pid: number) => remember({
      receipt: 'old.pi.anchor.proof', path: file, target: { name: 'task', anchor: 'anchor', pane: worker.pane_id },
      pi: { pane: worker.pane_id, terminal: worker.terminal_id, shell: 1, tab: 'tab', id: 'old', name: 'task', socket: 'socket', pid },
      cleanup: 'unconfirmed', end: 0, reason: 'pi_turn_aborted',
    });
    retain(process.pid);
    await assert.rejects(setSessionGrant('agy', next, true), /root_session_required/);
    assert.throws(() => withSession('agy', undefined, next), /delegation_root_unknown/);
    retain(exited.pid);
    // Even a lost marker is not proof that the same worker became a new session.
    assert.throws(() => withSession('agy', undefined, worker), /delegation_root_unknown/);
    sessionMarker('delegated', file).claim(first);
  } finally {
    if (prior === undefined) delete process.env.HERDR_PANE_ID;
    else process.env.HERDR_PANE_ID = prior;
  }
  // The original session stays a worker even after its process exits or moves.
  await setSessionGrant('agy', parent, true);
  assert.equal(authorize('agy', undefined, worker).grant.root?.id, path);
  await assert.rejects(setSessionGrant('agy', worker, true), /root_session_required/);
  assert.throws(() => withSession('agy', undefined, { ...next, terminal_id:'other' }), /delegation_root_unknown/);
  assert.throws(() => withSession('agy', undefined, { ...next, tokens:{hd_parent:'elsewhere'} }), /delegation_root_unknown/);
  assert.throws(() => authorize('agy', undefined, next), /authorization_required/);
  const dispatch = { ...withSession('agy', undefined, next), kind:'agy', task:'review' };
  assert.equal(dispatch.grant.root?.id, next.agent_session.value);
  assert.equal(dispatch.grant.issue, 'session');
  await confirmGrant(dispatch, <T,>() => Promise.resolve({ pane: next } as T), true);
  assert.equal(authorize('agy', undefined, next).grant.issue, undefined);
  await revokeGrant('agy', parent);
  assert.throws(() => authorize('agy', undefined, worker), /root_grant_revoked/);
  assert.equal(authorize('agy', undefined, next).grant.root?.id, next.agent_session.value);
});

test('legacy project and global settings cannot grant access, set defaults or constrain selection', async () => {
  writeFileSync(global, '{"harnesses":{"agy":{},"pi":{"models":["global/only"]}}}');
  writeFileSync(local, '{"harnesses":{"claude":{},"pi":{"models":["project/only"]}}}');
  for (const kind of ['agy', 'claude']) {
    assert.throws(() => authorize(kind, undefined, parent), /authorization_required/);
    assert.equal((await revokeGrant(kind, parent)).status, 'none');
  }
  assert.equal(authorize('pi', undefined, parent).model, undefined);
  assert.equal(authorize('pi', 'other/valid', parent).model, 'other/valid');
  assert.throws(() => withSession('agy', '--other-option'), /invalid_model/);
  writeFileSync(global, '{');
  writeFileSync(local, '{');
  await setSessionGrant('agy', parent, true);
  assert.equal(authorize('agy', 'm', parent).model, 'm');
  assert.equal((await revokeGrant('agy', parent)).status, 'revoked');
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
