// node --test tests/skills/agent-delegation/herdr-robustness.test.mts
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { digest, parentState } from '../../../skills/agent-delegation/scripts/state.mts';
import { bounded, claude, claudeTurn } from '../../../skills/agent-delegation/scripts/transcripts.mts';
import { publishWake, wakeIfPending, wakeSession, withdrawWake } from '../../../skills/agent-delegation/scripts/wake.mts';

const exec = promisify(execFile);
const delegateBin = join(import.meta.dirname, '../../../skills/agent-delegation/scripts/delegate');

function jsonl(rows: object[]) {
  return rows.map(r => JSON.stringify(r) + '\n').join('');
}

test('wake helper enforces session match and writes metadata-only pi-wake inbox events', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-wake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envBase = { XDG_CACHE_HOME: join(dir, 'project'), PI_WAKE_ROOT: join(dir, 'pi-wake') };

  assert.equal(wakeSession({ ...envBase }), undefined);
  assert.equal(wakeSession({ ...envBase, PI_SESSION_ID: 'sess-1' }), undefined);
  assert.equal(wakeSession({ PI_SESSION_ID: 'sess-1', PI_WAKE_ACTIVE_SESSION: 'sess-1' }), undefined);
  assert.equal(wakeSession({ ...envBase, PI_SESSION_ID: 'sess-1', PI_WAKE_ACTIVE_SESSION: 'sess-2' }), undefined);
  assert.equal(wakeSession({ ...envBase, PI_SESSION_ID: 'bad/id', PI_WAKE_ACTIVE_SESSION: 'bad/id' }), undefined);
  assert.equal(wakeSession({ ...envBase, PI_SESSION_ID: 'sess-1', PI_WAKE_ACTIVE_SESSION: 'sess-1' }), 'sess-1');

  const env = { ...envBase, PI_SESSION_ID: 'sess-1', PI_WAKE_ACTIVE_SESSION: 'sess-1' };
  const receipt = 'native.claude.0123456789abcdef0123456789abcdef';
  assert.equal(publishWake(receipt, 'result', undefined, env), true);
  assert.equal(publishWake(receipt, 'unconfirmed', undefined, env), true); // idempotent overwrite per receipt

  const inbox = join(dir, 'pi-wake', 'inbox', 'sess-1');
  const files = readdirSync(inbox);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{32}\.json$/);
  const payload = JSON.parse(readFileSync(join(inbox, files[0]), 'utf8'));
  assert.equal(payload.state, 'unknown');
  assert.deepEqual(Object.keys(payload).sort(), ['count', 'kind', 'source', 'state', 'time']);
  assert.equal(payload.source, 'agent-delegation');
  assert.equal(payload.kind, 'unconfirmed');
  assert.equal(payload.count, 1);
  assert.ok(Number.isSafeInteger(payload.time) && payload.time > 0);
});

test('withdrawal is session scoped and collection racing publication cannot recreate a wake', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-wake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PI_WAKE_ROOT: join(dir, 'pi-wake'), XDG_CACHE_HOME: join(dir, 'project'), PI_SESSION_ID: 'parent', PI_WAKE_ACTIVE_SESSION: 'parent' };
  const inbox = join(dir, 'pi-wake', 'inbox', 'parent');
  const receipt = 'native.claude.' + '0'.repeat(32);
  const publish = (read: () => { delivered?: boolean } | undefined) =>
    wakeIfPending(receipt, 'unconfirmed', 'parent', read, env);
  publish(() => ({ delivered: true }));
  publish(() => undefined);
  assert.ok(!existsSync(inbox));
  publish(() => ({}));
  withdrawWake(receipt, { ...env, PI_WAKE_ACTIVE_SESSION: 'other' });
  assert.equal(readdirSync(inbox).length, 1);
  withdrawWake(receipt, env);
  for (const collected of [undefined, { delivered: true }]) {
    let reads = 0;
    publish(() => ++reads === 1 ? {} : collected);
    assert.deepEqual(readdirSync(inbox), []);
  }
});

test('claudeTurn handles compaction, isMeta, turn_duration and background task resumption', () => {
  const cwd = process.cwd();
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const base = { sessionId, cwd };

  // Compaction with matching logicalParentUuid and real isCompactSummary (no isMeta)
  const compacted = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'u1' },
    { ...base, type: 'user', uuid: 'm1', parentUuid: 'c1', isCompactSummary: true, message: { content: 'summary' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'm1', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
    { ...base, type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a1' },
  ]);
  assert.equal(claude(compacted, sessionId, 'go'), 'done');
  assert.equal(claudeTurn(compacted, sessionId, 'go', { requireTurnDuration: true }).hasTurnDuration, true);

  // Claude 2.1.337+ can restore context between the boundary and its summary.
  const restored = (summary: object) => jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'u1' },
    { ...base, type: 'attachment', uuid: 'f1', parentUuid: 'c1', attachment: { type: 'compact_file_reference' } },
    { ...base, type: 'attachment', uuid: 'f2', parentUuid: 'f1', attachment: { type: 'instructions' } },
    { ...base, type: 'user', uuid: 'm1', parentUuid: 'f2', message: { content: 'summary' }, ...summary },
    { ...base, type: 'attachment', uuid: 'f3', parentUuid: 'm1', attachment: { type: 'environment' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'f3', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
    { ...base, type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a1' },
  ]);
  const whole = restored({ isCompactSummary: true });
  assert.equal(claudeTurn(whole, sessionId, 'go', { requireTurnDuration: true }).text, 'done');
  // The boundary can name any earlier row of this session, never an unknown one.
  const snapshot = (parent: string) => jsonl([
    { ...base, type: 'user', uuid: 'u0', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'progress', uuid: 'u1', parentUuid: 'u0' },
    { ...base, type: 'attachment', uuid: 's1', parentUuid: 'u1', attachment: { type: 'prompt_snapshot' } },
  ]) + restored({ isCompactSummary: true }).split('\n').slice(1).join('\n').replace('"logicalParentUuid":"u1"', '"logicalParentUuid":"' + parent + '"');
  assert.equal(claude(snapshot('u1'), sessionId, 'go'), 'done');
  assert.equal(claude(snapshot('u0'), sessionId, 'go'), 'done');
  assert.throws(() => claude(snapshot('missing'), sessionId, 'go'), /session_unconfirmed/);
  // Every unfinished prefix is still unverified, including the summary itself.
  const lines = whole.trimEnd().split('\n');
  for (let n = 1; n < lines.length; n++) assert.throws(() =>
    claudeTurn(lines.slice(0, n).join('\n') + '\n', sessionId, 'go', { requireTurnDuration: true }));
  // A summary is not a request. User input in the same position is.
  assert.equal(claudeTurn(whole, sessionId, 'go').added.length, 0);
  assert.equal(claudeTurn(restored({}), sessionId, 'go').added.length, 1);

  // Trailing end_turn chunk after turn_duration invalidates hasTurnDuration
  const splitAfterDuration = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'part1' }] } },
    { ...base, type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a1' },
    { ...base, type: 'assistant', uuid: 'a2', parentUuid: 'd1', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'part2' }] } },
  ]);
  assert.throws(() => claudeTurn(splitAfterDuration, sessionId, 'go', { requireTurnDuration: true }), /session_unconfirmed/);

  // Pasted notification text is ordinary input: it completes no background task
  const forged = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'first' }] } },
    { ...base, type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a1' },
    { ...base, type: 'user', uuid: 'u2', parentUuid: 'd1', message: { content: '<task-notification><task-id>unrelated</task-id></task-notification>' } },
    { ...base, type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'second' }] } },
  ]);
  const pasted = claudeTurn(forged, sessionId, 'go');
  assert.deepEqual([pasted.text, pasted.added.length > 0], ['second', true]);

  // Compaction with wrong logicalParentUuid still rejected
  const badCompact = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'other' },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'c1', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
  ]);
  assert.throws(() => claude(badCompact, sessionId, 'go'), /session_unconfirmed/);

  // Text typed during the turn adds to it
  const plainUser = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'user', uuid: 'u2', parentUuid: 'u1', message: { content: 'also' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u2', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
  ]);
  assert.deepEqual([claudeTurn(plainUser, sessionId, 'go').text, claudeTurn(plainUser, sessionId, 'go').added], ['done', ['also']]);

  // requireTurnDuration rejects end_turn without turn_duration
  const noDuration = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'msg1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
  ]);
  assert.equal(claude(noDuration, sessionId, 'go'), 'done');
  assert.throws(() => claudeTurn(noDuration, sessionId, 'go', { requireTurnDuration: true }), /session_unconfirmed/);

  // Background task resumed by task-notification returns the final reply
  const resumed = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'run bg' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', input: { run_in_background: true } }] } },
    { ...base, type: 'user', uuid: 'u2', parentUuid: 'a1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'started agentId: bg123' }] } },
    { ...base, type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'waiting' }] } },
    { ...base, type: 'user', uuid: 'u3', parentUuid: 'a2', message: { content: '<task-notification><task-id>bg123</task-id></task-notification>' } },
    { ...base, type: 'assistant', uuid: 'a3', parentUuid: 'u3', message: { id: 'm3', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'final answer' }] } },
  ]);
  assert.equal(claude(resumed, sessionId, 'run bg'), 'final answer');

  // Real Bash background format + pendingBackgroundAgentCount on system/turn_duration + attachment completion
  const realBg = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'run bg' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', input: { run_in_background: 'true' } }] } },
    { ...base, type: 'user', uuid: 'u2', parentUuid: 'a1', toolUseResult: { isAsync: true, backgroundTaskId: 'bash-42' }, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: bash-42' }] } },
    { ...base, type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'waiting' }] } },
    { ...base, type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a2', pendingBackgroundAgentCount: 1 },
  ]);
  assert.throws(() => claude(realBg, sessionId, 'run bg'), /session_unconfirmed/);
  const realBgAllowed = claudeTurn(realBg, sessionId, 'run bg', { requireTurnDuration: true, allowBackgroundPending: true });
  assert.equal(realBgAllowed.text, 'waiting');
  assert.equal(realBgAllowed.backgroundPending, true);

  // Attachment queued_command notification (real prompt field) completes pending task and allows final reply
  const attResumed = realBg + jsonl([
    { ...base, type: 'attachment', uuid: 'att1', parentUuid: 'd1', attachment: { type: 'queued_command', prompt: '<task-notification><task-id>bash-42</task-id></task-notification>' } },
    { ...base, type: 'assistant', uuid: 'a3', parentUuid: 'att1', message: { id: 'm3', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'all done' }] } },
    { ...base, type: 'system', subtype: 'turn_duration', uuid: 'd2', parentUuid: 'a3' },
  ]);
  assert.equal(claude(attResumed, sessionId, 'run bg'), 'all done');

  // TaskStop clears pending background task without requiring a notification
  const stoppedBg = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'run bg' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', input: { run_in_background: true } }] } },
    { ...base, type: 'user', uuid: 'u2', parentUuid: 'a1', toolUseResult: { isAsync: true, backgroundTaskId: 'bash-99' }, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: bash-99' }] } },
    { ...base, type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { id: 'm2', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'TaskStop', input: { task_id: 'bash-99' } }] } },
    { ...base, type: 'user', uuid: 'u3', parentUuid: 'a2', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'stopped' }] } },
    { ...base, type: 'assistant', uuid: 'a3', parentUuid: 'u3', message: { id: 'm3', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'stopped cleanly' }] } },
  ]);
  assert.equal(claude(stoppedBg, sessionId, 'run bg'), 'stopped cleanly');

  // Unfinished background task blocks default completion, allowed with allowBackgroundPending
  const pendingBg = jsonl([
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'run bg' } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', input: { run_in_background: true } }] } },
    { ...base, type: 'user', uuid: 'u2', parentUuid: 'a1', pendingBackgroundAgentCount: 1, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'started agentId: bg123' }] } },
    { ...base, type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'partial' }] } },
  ]);
  assert.throws(() => claude(pendingBg, sessionId, 'run bg'), /session_unconfirmed/);
  const allowed = claudeTurn(pendingBg, sessionId, 'run bg', { allowBackgroundPending: true });
  assert.equal(allowed.text, 'partial');
  assert.equal(allowed.backgroundPending, true);
});

test('bounded reads files larger than 8 MiB and respects maxBytes cutoff', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-bound-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'big.jsonl');
  const content = 'a'.repeat(9 * 1024 * 1024);
  writeFileSync(path, content);
  assert.equal(bounded(path).length, content.length);
  assert.equal(bounded(path, 64 * 1024 * 1024, 128).length, 128);
});

async function createFakeEnv(t: test.TestContext, options: {
  initialStatus?: string;
  closeFault?: 'fail-once' | 'lost-ack' | 'late-reply';
  transcriptMode?: 'turn_duration' | 'end_turn_only' | 'unparseable' | 'idle_ok' | 'takeover' | 'background' | 'resuming' | 'quota';
  keepWake?: boolean;
  noHook?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'hd-native-sim-'));
  const binDir = join(dir, 'bin');
  const home = join(dir, 'home');
  const cache = join(dir, 'cache');
  const cwd = join(dir, 'project');
  const claudeDir = join(home, '.claude');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(cache, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });

  const sock = join(dir, 'herdr.sock');
  let visit = () => {};
  const server = createServer(socket => {
    socket.on('data', chunk => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const msg = JSON.parse(line);
        if (msg.method === 'events.subscribe') {
          visit = () => { socket.write(JSON.stringify({ event: 'pane_focused', data: { pane_id: 'w1:p2' } }) + '\n'); };
          socket.write(JSON.stringify({ id: msg.id, result: { type: 'subscription_started' } }) + '\n');
        }
      }
    });
  });
  await new Promise<void>(resolve => server.listen(sock, resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const closedLog = join(dir, 'closed.log');
  const parentSession = join(dir, 'parent.jsonl');
  writeFileSync(parentSession, JSON.stringify({ type: 'message', id: 'p1', message: { role: 'user', content: 'start' } }) + '\n');

  const fakeState = {
    childPane: 'w1:p2',
    childTab: 'w1:t2',
    shellPid: 11111,
    fgPid: 11111,
    agentStarted: false,
    agentStatus: options.initialStatus ?? 'working',
    sessionId: '',
    closed: false,
  };
  const statePath = join(dir, 'fake-state.json');
  writeFileSync(statePath, JSON.stringify(fakeState));

  const fakeHerdr = join(binDir, 'herdr');
  writeFileSync(fakeHerdr, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const statePath = ${JSON.stringify(statePath)};
const closedLog = ${JSON.stringify(closedLog)};
const cwd = ${JSON.stringify(cwd)};
const parentSession = ${JSON.stringify(parentSession)};
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const ok = result => { console.log(JSON.stringify({ result })); };
const cmd = args.slice(0, 2).join(' ');
if (cmd === 'pane current') {
  ok({ pane: { pane_id: process.env.HERDR_PANE_ID, tab_id: 'w1:t1', workspace_id: 'w1', terminal_id: 'term1', agent_session: { agent: 'pi', kind: 'path', source: 'herdr:pi', value: parentSession } } });
} else if (cmd === 'tab create') {
  ok({ tab: { tab_id: state.childTab, workspace_id: 'w1', pane_count: 1, focused: false }, root_pane: { pane_id: state.childPane, tab_id: state.childTab, workspace_id: 'w1', terminal_id: 'term2', focused: false, cwd } });
} else if (cmd === 'pane get') {
  if (args[2] === 'w1:p1') {
    ok({ pane: { pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', terminal_id: 'term1', cwd, agent_session: { agent: 'pi', kind: 'path', source: 'herdr:pi', value: parentSession } } });
  } else {
    ok({ pane: { pane_id: state.childPane, tab_id: state.childTab, workspace_id: 'w1', terminal_id: 'term2', cwd, focused: false, ...(state.agentStarted ? { agent: 'claude' } : {}) } });
  }
} else if (cmd === 'pane process-info') {
  ok({ process_info: { pane_id: state.childPane, shell_pid: state.shellPid, foreground_process_group_id: state.fgPid, foreground_processes: state.agentStarted ? [{ pid: state.fgPid, name: 'claude' }] : [] } });
} else if (cmd === 'pane report-metadata') {
  process.exit(0);
} else if (cmd === 'pane run') {
  const script = fs.readFileSync(args[3].split(' ').at(-1), 'utf8');
  const sid = script.match(/--(?:session-id|resume)' '([^']+)'/)?.[1] || '';
  const task = script.match(/--' '([^']+)'/)?.[1] || '';
  state.agentStarted = true;
  state.fgPid = 22222;
  state.sessionId = sid;
  fs.writeFileSync(statePath, JSON.stringify(state));
  const pidMatch = script.match(/echo \\$\\$ > (\\S+)/);
  if (pidMatch) fs.writeFileSync(pidMatch[1], '22222');
  const projDir = ${JSON.stringify(join(claudeDir, 'projects'))} + '/' + cwd.replace(/[^a-zA-Z0-9]/g, '-');
  fs.mkdirSync(projDir, { recursive: true });
  const tpath = projDir + '/' + sid + '.jsonl';
  state.transcript = tpath;
  fs.writeFileSync(statePath, JSON.stringify(state));
  const mode = ${JSON.stringify(options.transcriptMode ?? 'turn_duration')};
  if (script.includes("--resume'")) {
    state.append = tpath;
    state.delay = 3;
    state.task = task;
    fs.writeFileSync(statePath, JSON.stringify(state));
  } else if (mode === 'unparseable') {
    fs.writeFileSync(tpath, 'not-json\\n');
  } else {
    const rows = [
      { sessionId: sid, cwd, type: 'user', uuid: 'u1', parentUuid: null, message: { content: task } },
      { sessionId: sid, cwd, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', model: 'test', stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude-done' }] } },
    ];
    if (mode === 'quota') Object.assign(rows[1], { isApiErrorMessage: true, apiErrorStatus: 429,
      apiErrorType: 'insufficient_quota', message: { role: 'assistant', content: [{ type: 'text', text: 'private-error' }] } });
    if (mode === 'takeover') {
      state.followUp = tpath;
      fs.writeFileSync(statePath, JSON.stringify(state));
    }
    if (mode === 'resuming') {
      rows.splice(1, 1,
        { sessionId: sid, cwd, type: 'assistant', uuid: 'b1', parentUuid: 'u1', message: { role: 'assistant',
          stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', id: 't1', input: {} }] } },
        { sessionId: sid, cwd, type: 'user', uuid: 'r1', parentUuid: 'b1', toolUseResult: { backgroundTaskId: 'task1' },
          message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } },
        { sessionId: sid, cwd, type: 'assistant', uuid: 'a1', parentUuid: 'r1', message: { role: 'assistant',
          stop_reason: 'end_turn', content: [{ type: 'text', text: 'waiting' }] } });
      state.log = tpath;
      state.poll = 0;
      fs.writeFileSync(statePath, JSON.stringify(state));
    }
    if (mode === 'background') rows.push({ sessionId: sid, cwd, type: 'system', subtype: 'turn_duration',
      uuid: 'd1', parentUuid: 'a1', pendingBackgroundAgentCount: 1 });
    if (mode === 'turn_duration') rows.push({ sessionId: sid, cwd, type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a1' });
    fs.writeFileSync(tpath, rows.map(r => JSON.stringify(r) + '\\n').join(''));
  }
  process.exit(0);
} else if (cmd === 'agent list') {
  ok({ agents: [] });
} else if (cmd === 'agent prompt') {
  if (!state.agentStarted || args[2] !== state.childPane || state.agentStatus === 'blocked') process.exit(1);
  const rows = fs.readFileSync(state.transcript, 'utf8').trim().split('\\n').map(JSON.parse);
  const id = 'p' + rows.length;
  const append = row => fs.appendFileSync(state.transcript, JSON.stringify({ sessionId: state.sessionId, cwd, ...row }) + '\\n');
  append({ type: 'user', uuid: id, parentUuid: rows.at(-1).uuid,
    message: { content: args[3].replaceAll('\\t', '    ').split('\\n').map(line => line.trimEnd()).join('\\n') } });
  append({ type: 'assistant', uuid: id + 'a', parentUuid: id, message: { model: 'test', role: 'assistant',
    stop_reason: 'end_turn', content: [{ type: 'text', text: args[3] + '-done' }] } });
  fs.writeFileSync(statePath, JSON.stringify({ ...state, agentStatus: 'idle' }));
  ok({});
} else if (cmd === 'agent get') {
  // The user writes again after the reply was accepted, before the tab closes.
  const receipts = ${JSON.stringify(join(home, '.agent-delegation'))};
  if (state.followUp && fs.readdirSync(receipts, { recursive: true, withFileTypes: true }).some(f => f.isFile() &&
      fs.readFileSync(f.parentPath + '/' + f.name, 'utf8').includes('"proof"'))) {
    fs.appendFileSync(state.followUp, JSON.stringify({ sessionId: state.sessionId, cwd, type: 'user', uuid: 'u2',
      parentUuid: 'a1', message: { content: 'my own follow-up' } }) + '\\n');
    delete state.followUp;
    fs.writeFileSync(statePath, JSON.stringify(state));
  }
  if (state.append) {
    if (--state.delay === 0) {
      const sessionId = state.sessionId;
      const rows = [
        { sessionId, cwd, type: 'user', uuid: 'u2', parentUuid: 'a1', message: { content: state.task } },
        { sessionId, cwd, type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { model: 'test',
          role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'new answer' }] } },
      ];
      fs.appendFileSync(state.append, rows.map(r => JSON.stringify(r) + '\\n').join(''));
    }
    fs.writeFileSync(statePath, JSON.stringify(state));
  }
  if (state.log) {
    const n = state.poll++;
    const steps = [
      { type: 'user', message: { content: '<task-notification><task-id>task1</task-id><status>completed</status></task-notification>' } },
      { type: 'progress' },
      { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'resumed' }] } },
    ];
    if (n && n <= steps.length) {
      // A transient blocked classification amid real transcript growth is not
      // an invitation to press a key or to abandon the rest of the turn.
      state.agentStatus = n === steps.length ? 'idle' : n === 2 ? 'blocked' : 'working';
      fs.appendFileSync(state.log, JSON.stringify({ sessionId: state.sessionId, cwd, parentUuid: 'a' + n,
        uuid: 'a' + (n + 1), ...steps[n - 1] }) + '\\n');
    }
    fs.writeFileSync(statePath, JSON.stringify(state));
  }
  ok({ agent: { pane_id: state.childPane, agent: 'claude', agent_status: state.agentStatus, cwd, agent_session: ${!!options.noHook} ? undefined : { agent: 'claude', kind: 'id', source: 'herdr:claude', value: state.sessionId } } });
} else if (cmd === 'pane close') {
  const fault = ${JSON.stringify(options.closeFault ?? '')};
  if (fault === 'fail-once' && !state.failed) {
    fs.writeFileSync(statePath, JSON.stringify({ ...state, failed: true }));
    process.exit(1);
  }
  if (fault === 'late-reply') {
    fs.appendFileSync(state.transcript, JSON.stringify({ sessionId: state.sessionId, cwd,
      type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a1' }) + '\\n');
  }
  state.closed = true;
  state.agentStarted = false;
  state.fgPid = state.shellPid;
  fs.writeFileSync(statePath, JSON.stringify(state));
  fs.appendFileSync(closedLog, args[2] + '\\n');
  process.exit(fault === 'lost-ack' ? 1 : 0);
} else if (cmd === 'pane list') {
  ok({ panes: state.closed ? [{ pane_id: 'w1:p1' }] : [{ pane_id: 'w1:p1' },
    { pane_id: state.childPane, terminal_id: 'term2', agent: 'claude', agent_status: 'idle' }] });
} else {
  process.exit(1);
}
`, { mode: 0o700 });

  const env: NodeJS.ProcessEnv = {
    PATH: `${binDir}:${process.env.PATH}`,
    HOME: home,
    XDG_CACHE_HOME: cache,
    CLAUDE_CONFIG_DIR: claudeDir,
    HERDR_ENV: '1',
    HERDR_SOCKET_PATH: sock,
    HERDR_PANE_ID: 'w1:p1',
    HERDR_TAB_ID: 'w1:t1',
    HERDR_WORKSPACE_ID: 'w1',
    ...(options.keepWake ? { PI_SESSION_ID: 'pi-sess-1', PI_WAKE_ACTIVE_SESSION: 'pi-sess-1', PI_WAKE_ROOT: join(cache, 'pi-wake') } : {}),
  };
  return { dir, cwd, cache, closedLog, statePath, env, parentSession, visit: () => visit() };
}

test('async run reports wake status, prints receipt on stderr, and delivers wake event once unconsumed', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'idle_ok', keepWake: true });
  const header = { type: 'session', id: 'pi-sess-1', timestamp: new Date().toISOString() };
  writeFileSync(sim.parentSession, JSON.stringify(header) + '\n');
  sim.env.PI_WAKE_LAUNCH = join(sim.dir, 'launch');
  mkdirSync(sim.env.PI_WAKE_LAUNCH);
  const { stdout, stderr } = await exec(delegateBin, ['run', '--async', '--kind', 'claude', '--task', 'ping'], {
    cwd: sim.cwd, env: sim.env, timeout: 20000,
  });
  const submitted = JSON.parse(stdout);
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.wake, true);
  assert.match(stderr, new RegExp(`receipt=${submitted.receipt.replaceAll('.', '\\.')}`));

  // Wait for supervisor completion + 5s wake delay
  const inbox = join(sim.cache, 'pi-wake', 'inbox', 'pi-sess-1');
  let found = false;
  for (let i = 0; i < 40; i++) {
    if (existsSync(inbox) && readdirSync(inbox).some(f => f.endsWith('.json'))) { found = true; break; }
    await new Promise(r => setTimeout(r, 250));
  }
  assert.equal(found, true, 'expected pi-wake inbox event');
  const [eventFile] = readdirSync(inbox);
  assert.equal(submitted.wakeId + '.json', eventFile);
  assert.deepEqual(readdirSync(sim.env.PI_WAKE_LAUNCH), [submitted.wakeId]);
  const event = JSON.parse(readFileSync(join(inbox, eventFile), 'utf8'));
  assert.equal(event.source, 'agent-delegation');
  assert.equal(event.kind, 'result');
  assert.equal(event.launch, 'launch');
  assert.equal(event.count, 1);

  const other = 'native.claude.' + '1'.repeat(32);
  assert.equal(publishWake(other, 'result', undefined, sim.env), true);
  const otherFile = digest(other).slice(0, 32) + '.json';
  const otherSession = { ...sim.env, PI_SESSION_ID: 'another', PI_WAKE_ACTIVE_SESSION: 'another' };
  assert.equal(publishWake(submitted.receipt, 'result', undefined, otherSession), true);
  const cli = (...args: string[]) => exec(delegateBin, args, { cwd: sim.cwd, env: sim.env, timeout: 10000 });
  await assert.rejects(cli('collect', other)); // No receipt in this parent.
  assert.equal(readdirSync(inbox).length, 2);
  // The original session resumes in another pane after its listener was offline.
  sim.env.HERDR_PANE_ID = 'w1:p7';
  writeFileSync(sim.parentSession, JSON.stringify({ ...header, id: 'replacement' }) + '\n');
  await assert.rejects(cli('collect', '--async', submitted.receipt));
  writeFileSync(sim.parentSession, JSON.stringify(header) + '\n');
  assert.equal(JSON.parse((await cli('pending')).stdout)[0].receipt, submitted.receipt);
  await assert.rejects(cli('collect', '--async', otherFile.slice(0, -5)));
  const { stdout: collected } = await cli('collect', '--async', submitted.wakeId);
  const result = JSON.parse(collected);
  assert.equal(result.result, 'claude-done');
  assert.equal(result.cleanup, 'closed');
  assert.deepEqual(JSON.parse((await cli('pending')).stdout), []);
  for (const command of [['wait'], ['collect'], ['collect', '--async']])
    await assert.rejects(cli(...command, submitted.receipt), (e: any) => JSON.parse(e.stdout).reason === 'already_collected');
  assert.deepEqual(readdirSync(inbox), [otherFile]);
  assert.deepEqual(readdirSync(join(sim.cache, 'pi-wake', 'inbox', 'another')), [eventFile]);
});

test('async run without pi-wake reports wake: false and writes no inbox file', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'idle_ok', keepWake: false });
  const { stdout } = await exec(delegateBin, ['run', '--async', '--kind', 'claude', '--task', 'ping'], {
    cwd: sim.cwd, env: sim.env, timeout: 20000,
  });
  const submitted = JSON.parse(stdout);
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.wake, false);
  assert.equal(existsSync(join(sim.cache, 'pi-wake')), false);
  const { stdout: collected } = await exec(delegateBin, ['collect', submitted.receipt], {
    cwd: sim.cwd, env: sim.env, timeout: 10000,
  });
  assert.equal(JSON.parse(collected).result, 'claude-done');
});

for (const keep of [true, false]) test('retained native conversation: direct ask, independent collection, keep=' + keep, async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'working', transcriptMode: 'idle_ok' });
  const cli = (cwd: string, ...args: string[]) => exec(delegateBin, args, { cwd, env: sim.env, timeout: 15000 })
    .then(r => JSON.parse(r.stdout));
  const call = (...args: string[]) => cli(sim.cwd, ...args);
  const state = () => JSON.parse(readFileSync(sim.statePath, 'utf8'));
  const set = (patch: object) => writeFileSync(sim.statePath, JSON.stringify({ ...state(), ...patch }));
  const first = await call('run', '--async', '--kind', 'claude', '--task', 'start', ...(keep ? ['--keep'] : []));
  const { sessionId, transcript } = state();
  const extra = 'extra  \r\n\tline';
  const steer = () => call('steer', first.receipt, '--task', extra);
  const reason = (expected: string) => (e: any) => JSON.parse(e.stdout).reason === expected;
  set({ agentStatus: 'blocked' });
  await assert.rejects(steer, reason('agent_blocked'));
  if (!keep) {
    sim.visit();
    writeFileSync(transcript, jsonl([{ sessionId, cwd: sim.cwd, type: 'user', uuid: 'u2',
      parentUuid: 'a1', message: { content: 'condition' } }]), { flag: 'a' });
  }
  set({ agentStatus: 'working' });
  if (!keep) {
    // Claude lacks a draft-safe steering channel; refuse once the pane is focused/visited.
    await assert.rejects(steer, reason('draft_unsafe'));
    // Still verify user direct input keeps the tab open and returns the reply following it.
    writeFileSync(transcript, jsonl([{ sessionId, cwd: sim.cwd, type: 'assistant', uuid: 'a2',
      parentUuid: 'u2', message: { role: 'assistant', id: 'm2', model: 'claude-test', stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'condition-done' }] } }]), { flag: 'a' });
    set({ agentStatus: 'idle' });
    assert.equal((await call('wait', first.receipt)).status, 'ready');
    const old = await call('collect', first.receipt);
    assert.deepEqual([old.result, old.cleanup, old.reason], ['condition-done', 'kept', 'user_active']);
    await assert.rejects(call('collect', first.receipt), reason('already_collected'));
    return;
  }
  const steered = await steer();
  assert.equal(steered.status, 'queued');
  assert.equal(steered.verified, false);
  assert.equal(steered.channel, 'terminal_prompt');
  assert.equal(steered.draftSafe, false);
  assert.equal((await call('wait', first.receipt)).status, 'ready');
  assert.deepEqual(await cli(sim.dir, 'pending'), []);
  await assert.rejects(cli(sim.dir, 'collect', first.receipt), reason('wrong_directory'));
  const ask = (receipt: string) => cli(sim.dir, 'ask', receipt, '--task', 'again');
  const next = await ask(first.receipt);
  assert.deepEqual([next.session, next.pane, next.result, next.cleanup], [sessionId, first.pane, 'again-done', 'kept']);
  await assert.rejects(ask(first.receipt), reason('receipt_unavailable'));
  const old = await call('collect', first.receipt);
  assert.deepEqual([old.result, old.cleanup, old.reason], [extra + '-done', 'kept', keep ? undefined : 'user_active']);
  await assert.rejects(call('collect', first.receipt), reason('already_collected'));
  const before = readFileSync(transcript, 'utf8');
  set({ sessionId: 'e34b9db2-c77e-433e-aac8-14816259f256' });
  await assert.rejects(ask(next.receipt), reason('session_changed'));
  assert.equal(readFileSync(transcript, 'utf8'), before);
  assert.ok(!existsSync(sim.closedLog));
});

test('without a Claude hook the assigned session and transcript prove both the reply and closed-tab continuation', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'idle_ok', noHook: true });
  const call = async (...args: string[]) => JSON.parse((await exec(delegateBin, args, {
    cwd: sim.cwd, env: sim.env, timeout: 15000,
  })).stdout);
  const first = await call('run', '--kind', 'claude', '--task', 'first');
  assert.deepEqual([first.result, first.cleanup], ['claude-done', 'closed']);
  const next = await call('ask', first.receipt, '--task', 'next');
  assert.deepEqual([next.result, next.session, next.cleanup], ['new answer', first.session, 'closed']);
});

test('a submitted follow-up keeps the pane and prevents ask even after focus returns to the parent', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'takeover' });
  const cli = (...args: string[]) => exec(delegateBin, args, { cwd: sim.cwd, env: sim.env, timeout: 10000 });
  const result = JSON.parse((await cli('run', '--kind', 'claude', '--task', 'review')).stdout);
  assert.equal(result.result, 'claude-done');
  assert.equal(result.reason, 'user_active');
  assert.equal(result.cleanup, 'kept');
  const [saved] = JSON.parse((await cli('status')).stdout);
  assert.deepEqual([saved.receipt, saved.status, saved.reason, saved.resource],
    [result.receipt, 'done', 'user_active', 'idle']);
  assert.deepEqual(JSON.parse((await cli('pending')).stdout), []);
  assert.ok(!existsSync(sim.closedLog));
  await assert.rejects(cli('ask', result.receipt, '--task', 'again'), (err: any) =>
    JSON.parse(err.stdout).reason === 'receipt_unavailable');
});

test('reply_unverified keeps tab open instead of calling pane close', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'unparseable', keepWake: true });
  const res = await exec(delegateBin, ['run', '--kind', 'claude', '--task', 'bad'], {
    cwd: sim.cwd, env: sim.env, timeout: 20000,
  }).catch(err => err);
  const output = JSON.parse(res.stdout);
  assert.equal(output.status, 'unconfirmed');
  assert.equal(output.reason, 'reply_unverified');
  assert.equal(output.cleanup, 'kept');
  assert.equal(existsSync(sim.closedLog), false);
});

test('a slow transcript flush delays the reply without losing it', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'end_turn_only' });
  const running = exec(delegateBin, ['run', '--kind', 'claude', '--task', 'original'],
    { cwd: sim.cwd, env: sim.env, timeout: 20000 });
  let transcript = '', whole = '';
  while (!whole.endsWith('\n')) {
    await new Promise(r => setTimeout(r, 5));
    try { whole = readFileSync(transcript ||= JSON.parse(readFileSync(sim.statePath, 'utf8')).transcript, 'utf8'); }
    catch { transcript = ''; /* The fake client is still starting. */ }
  }
  writeFileSync(transcript, whole.slice(0, -20));
  await new Promise(r => setTimeout(r, 3000));
  writeFileSync(transcript, whole);
  const answer = JSON.parse((await running).stdout);
  assert.deepEqual([answer.result, answer.cleanup], ['claude-done', 'closed']);
});

function shortBackgroundBudget(sim: Awaited<ReturnType<typeof createFakeEnv>>, idleMs = 5000) {
  const copy = join(sim.dir, 'scripts');
  cpSync(join(delegateBin, '..'), copy, { recursive: true });
  const path = join(copy, 'native.mts');
  writeFileSync(path, readFileSync(path, 'utf8').replace('backgroundPendingMs: 15 * 60_000', 'backgroundPendingMs: 300')
    .replace('idleVerifyMs: 5_000', 'idleVerifyMs: ' + idleMs)
    .replace('wakeDelayMs: 5_000', 'wakeDelayMs: 50'));
  return (...args: string[]) => exec(join(copy, 'delegate'), args, { cwd: sim.cwd, env: sim.env, timeout: 15000 });
}

const wakeBin = join(import.meta.dirname, '../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake');

test('muting a delegated completion leaves the result collectible', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'idle_ok', keepWake: true });
  const cli = shortBackgroundBudget(sim);
  const wake = async (...args: string[]) => JSON.parse((await exec(wakeBin, args, { env: sim.env })).stdout);
  const job = JSON.parse((await cli('run', '--async', '--kind', 'claude', '--label', 'Review', '--task', 'private')).stdout);
  const [task] = (await wake('list')).tasks;
  assert.equal(task.id, job.wakeId);
  assert.equal(task.manager, 'agent-delegation');
  assert.equal(task.label, 'Review');
  assert.ok(!JSON.stringify(task).includes('private'));
  await wake('cancel', task.id);
  assert.equal((await wake('list')).tasks[0].reminder, false);
  assert.equal(JSON.parse((await cli('collect', '--async', job.receipt)).stdout).wake, false);
  assert.equal(JSON.parse((await cli('wait', job.receipt)).stdout).status, 'ready');
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(await wake('list'), {ok:true, jobs:[], tasks:[], events:[]});
  assert.equal(JSON.parse((await cli('collect', job.receipt)).stdout).result, 'claude-done');
});

test('cancel retires one live native receipt, releases waiters and suppresses wake', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'working', transcriptMode: 'end_turn_only', keepWake: true });
  const cli = shortBackgroundBudget(sim);
  const { receipt, pane } = JSON.parse((await cli('run', '--async', '--kind', 'claude', '--task', 'slow')).stdout);
  const wake = async (...args: string[]) => JSON.parse((await exec(wakeBin, args, { env: sim.env })).stdout);
  const [task] = (await wake('list')).tasks;
  await assert.rejects(wake('stop', task.id));
  const [row] = JSON.parse((await cli('status')).stdout);
  assert.equal(row.wakeId, task.id);
  assert.equal(row.receipt, receipt);
  const waiting = cli('wait', receipt);
  const result = JSON.parse((await cli('cancel', row.receipt)).stdout);
  assert.deepEqual(result, { status: 'cancelled', pane, receipt, cleanup: 'closed' });
  assert.deepEqual(JSON.parse((await waiting).stdout), result);
  assert.deepEqual(JSON.parse((await cli('pending')).stdout), []);
  for (const args of [['collect', '--async'], ['collect'], ['cancel']]) {
    assert.deepEqual(JSON.parse((await cli(...args, receipt)).stdout), result);
  }
  assert.equal(readFileSync(sim.closedLog, 'utf8'), pane + '\n');
  assert.deepEqual(await wake('list'), {ok:true, jobs:[], tasks:[], events:[]});
});

for (const closeFault of ['fail-once', 'lost-ack', 'late-reply'] as const) {
  test('native cancel: ' + closeFault, async t => {
    const sim = await createFakeEnv(t, { closeFault, transcriptMode: 'end_turn_only' });
    const cli = shortBackgroundBudget(sim);
    const { receipt, pane } = JSON.parse((await cli('run', '--async', '--kind', 'claude', '--task', 'slow')).stdout);
    const cancel = () => cli('cancel', receipt).then(r => JSON.parse(r.stdout));
    if (closeFault === 'fail-once') {
      await assert.rejects(cancel(), (err: any) => JSON.parse(err.stdout).reason === 'cancel_unconfirmed');
      assert.equal(JSON.parse((await cli('collect', '--async', receipt)).stdout).status, 'submitted');
      const [a, b] = await Promise.all([cancel(), cancel()]);
      assert.equal(a.status, 'cancelled');
      assert.deepEqual(a, b);
    } else if (closeFault === 'lost-ack') {
      assert.equal((await cancel()).status, 'cancelled');
    } else {
      await assert.rejects(cancel(), (err: any) => JSON.parse(err.stdout).reason === 'not_running');
      assert.equal(JSON.parse((await cli('collect', receipt)).stdout).result, 'claude-done');
    }
    assert.equal(readFileSync(sim.closedLog, 'utf8'), pane + '\n');
    assert.deepEqual(JSON.parse((await cli('pending')).stdout), []);
  });
}

test('a native pane visited between observations cannot be cancelled; the reply stays collectible', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'working', transcriptMode: 'end_turn_only' });
  const cli = shortBackgroundBudget(sim);
  const { receipt } = JSON.parse((await cli('run', '--async', '--kind', 'claude', '--task', 'slow')).stdout);
  sim.visit();
  await assert.rejects(cli('cancel', receipt), (err: any) => JSON.parse(err.stdout).reason === 'user_active');
  assert.equal(existsSync(sim.closedLog), false);
  assert.equal(JSON.parse((await cli('collect', '--async', receipt)).stdout).status, 'submitted');
  const state = JSON.parse(readFileSync(sim.statePath, 'utf8'));
  writeFileSync(sim.statePath, JSON.stringify({ ...state, agentStatus: 'idle' }));
  await cli('wait', receipt);
  await assert.rejects(cli('cancel', receipt), (err: any) => JSON.parse(err.stdout).reason === 'not_running');
  assert.equal(JSON.parse((await cli('collect', receipt)).stdout).result, 'claude-done');
});

test('background wait outlives the foreground budget; snapshots do not lose a result or require a notification', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'resuming', keepWake: true });
  const cli = shortBackgroundBudget(sim);
  const config = join(sim.dir, 'scripts/policy.mts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('wake ? 120_000 : 360_000', '100'));
  // An unwritable inbox simulates a lost wake even though the listener was advertised.
  writeFileSync(join(sim.cache, 'pi-wake'), 'not a directory');
  const { receipt } = JSON.parse((await cli('run', '--async', '--kind', 'claude', '--task', 'slow')).stdout);
  const waiting = cli('wait', receipt);
  const pending = JSON.parse((await cli('collect', '--async', receipt)).stdout);
  assert.equal(pending.status, 'submitted');
  assert.equal(pending.wake, true);
  delete sim.env.PI_WAKE_ACTIVE_SESSION; // restarted without the original listener
  const offline = JSON.parse((await cli('collect', '--async', receipt)).stdout);
  assert.equal(offline.status, 'submitted');
  assert.equal(offline.wake, false);
  assert.equal(offline.wakeId, undefined);
  assert.equal(JSON.parse((await cli('collect', receipt)).stdout).status, 'submitted');
  assert.deepEqual(JSON.parse((await waiting).stdout), { status: 'ready', receipt });
  assert.equal(JSON.parse((await cli('pending')).stdout)[0].receipt, receipt);
  const result = JSON.parse((await cli('collect', '--async', receipt)).stdout);
  assert.equal(result.result, 'resumed');
  assert.equal(result.cleanup, 'closed');
  assert.deepEqual(JSON.parse((await cli('pending')).stdout), []);
  await assert.rejects(cli('wait', receipt));
});

test('slow resume: an idle client with only the old transcript still gets the startup grace period', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'idle_ok' });
  const cli = shortBackgroundBudget(sim, 200);
  const first = JSON.parse((await cli('run', '--kind', 'claude', '--task', 'review')).stdout);
  const next = JSON.parse((await cli('ask', first.receipt, '--task', 'review')).stdout);
  assert.equal(next.session, first.session);
  assert.equal(next.result, 'new answer');
  assert.equal(next.cleanup, 'closed');
  assert.notEqual(next.receipt, first.receipt);
});

test('a completed background job cannot time out the ongoing work that follows it', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'resuming' });
  const cli = shortBackgroundBudget(sim);
  const { stdout } = await cli('run', '--kind', 'claude', '--task', 'resume');
  const answer = JSON.parse(stdout);
  assert.equal(answer.result, 'resumed');
  assert.equal(answer.cleanup, 'closed');
  assert.ok(existsSync(sim.closedLog));
});

test('background deadline keeps the live client; no partial proof or result wake', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'idle', transcriptMode: 'background', keepWake: true });
  const cli = shortBackgroundBudget(sim);
  const { receipt } = JSON.parse((await cli('run', '--async', '--kind', 'claude', '--task', 'pending')).stdout);
  const event = join(sim.cache, 'pi-wake', 'inbox', 'pi-sess-1', digest(receipt).slice(0, 32) + '.json');
  for (let i = 0; i < 50 && !existsSync(event); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(JSON.parse(readFileSync(event, 'utf8')).kind, 'unconfirmed');
  await assert.rejects(cli('collect', receipt), (error: any) => {
    const answer = JSON.parse(error.stdout);
    assert.equal(answer.status, 'unconfirmed');
    assert.equal(answer.reason, 'background_pending');
    assert.equal(answer.cleanup, 'kept');
    assert.ok(!answer.result && !answer.candidate);
    return true;
  });
  assert.ok(!existsSync(sim.closedLog));
});

test('a question during a turn is reported while tracking continues, then expires without closing', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'blocked', transcriptMode: 'end_turn_only' });
  const copy = join(sim.dir, 'scripts');
  cpSync(join(delegateBin, '..'), copy, { recursive: true });
  const path = join(copy, 'native.mts');
  writeFileSync(path, readFileSync(path, 'utf8').replace('startupMs: 30_000', 'startupMs: 300')
    .replace('stallMs: 30 * 60_000', 'stallMs: 4_000'));
  const result = await exec(join(copy, 'delegate'), ['run', '--kind', 'claude', '--task', 'blocked'],
    { cwd: sim.cwd, env: sim.env, timeout: 10000 }).catch(error => error);
  const answer = JSON.parse(result.stdout);
  assert.deepEqual([answer.reason, answer.cleanup, answer.result], ['agent_blocked', 'pending', undefined]);
  const collect = async () => JSON.parse((await exec(join(copy, 'delegate'), ['collect', answer.receipt],
    { cwd: sim.cwd, env: sim.env, timeout: 10000 }).catch(error => error)).stdout);
  let last = await collect();
  for (let i = 0; i < 40 && last.cleanup === 'pending'; i++) {
    await new Promise(r => setTimeout(r, 200));
    last = await collect();
  }
  assert.deepEqual([last.reason, last.cleanup, last.result], ['agent_blocked', 'kept', undefined]);
  assert.ok(!existsSync(sim.closedLog));
});

test('stuck unknown status completes via turn_duration and keeps tab safely', async t => {
  const sim = await createFakeEnv(t, { initialStatus: 'unknown', transcriptMode: 'turn_duration', keepWake: false });
  const { stdout } = await exec(delegateBin, ['run', '--kind', 'claude', '--task', 'stuck'], {
    cwd: sim.cwd, env: sim.env, timeout: 20000,
  });
  const output = JSON.parse(stdout);
  assert.equal(output.status, 'result_candidate');
  assert.equal(output.result, 'claude-done');
  assert.equal(output.cleanup, 'kept');
  assert.equal(output.reason, 'still_active');
  assert.equal(existsSync(sim.closedLog), false);
});

for (const visit of [false, true]) test('quota failure: wake, status and collection; visited=' + visit, async t => {
  const sim = await createFakeEnv(t, { initialStatus: visit ? 'working' : 'idle', transcriptMode: 'quota', keepWake: true });
  const cli = shortBackgroundBudget(sim);
  const { receipt, status } = JSON.parse((await cli('run', '--async', '--kind', 'claude',
    '--task', 'review')).stdout);
  assert.equal(status, 'submitted');
  if (visit) {
    sim.visit();
    const saved = JSON.parse(readFileSync(sim.statePath, 'utf8'));
    writeFileSync(sim.statePath, JSON.stringify({ ...saved, agentStatus: 'idle' }));
  }
  await cli('wait', receipt);
  const [row] = JSON.parse((await cli('status')).stdout);
  assert.equal(row.status, 'failed');
  assert.equal(row.reason, 'quota_exhausted');
  const inbox = join(sim.cache, 'pi-wake', 'inbox', 'pi-sess-1');
  // wait reports the receipt, not completion of the delayed wake publication.
  await t.waitFor(() => assert.ok(existsSync(inbox) && readdirSync(inbox).some(f => f.endsWith('.json'))));
  const files = readdirSync(inbox);
  assert.equal(files.length, 1);
  const event = JSON.parse(readFileSync(join(inbox, files[0]), 'utf8'));
  assert.equal(event.kind, 'failed');
  assert.equal(event.state, 'failure');
  assert.deepEqual(Object.keys(event).sort(), ['count', 'kind', 'source', 'state', 'time']);
  const failure = await cli('collect', '--async', receipt).catch(err => err);
  assert.equal(failure.code, 1);
  const result = JSON.parse(failure.stdout);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'quota_exhausted');
  assert.equal(result.cleanup, visit ? 'kept' : 'closed');
  assert.equal(existsSync(sim.closedLog), !visit);
  assert.doesNotMatch(failure.stdout, /private-error/);
  assert.deepEqual(JSON.parse((await cli('pending')).stdout), []);
  assert.deepEqual(readdirSync(inbox), []);
});
