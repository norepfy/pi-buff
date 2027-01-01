// Isolated offline tests for host adapter modularity across different host capabilities.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { NativeHost } from '../../../skills/agent-delegation/scripts/host.mts';

const exec = promisify(execFile);
const delegateBin = join(import.meta.dirname, '../../../skills/agent-delegation/scripts/delegate');

function ternFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ad-tern-host-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const cwd = join(root, 'project');
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const parentSessionId = '11111111-1111-4111-8111-111111111111';
  const parentSession = join(home, 'parent.jsonl');
  writeFileSync(parentSession, JSON.stringify({
    type: 'session', id: parentSessionId, timestamp: '2026-12-31T00:00:00.000Z',
  }) + '\n');

  const stateFile = join(root, 'tern-state.json');
  const herdrSentinel = join(root, 'herdr-called');
  const piArgsFile = join(root, 'pi-args.json');
  writeFileSync(stateFile, JSON.stringify({
    nextBlock: 20,
    nextTab: 2,
    blocks: [{ session: 1, tab: 1, id: 10, command: 'pi', exited: null, pid: process.pid }],
  }));

  // Sentinel herdr binary: Tern invocations must never silently fall back to Herdr.
  writeFileSync(join(bin, 'herdr'), `#!/bin/sh
echo "$*" >> ${JSON.stringify(herdrSentinel)}
exit 99
`, { mode: 0o700 });

  // Fake pi binary speaking the bridge protocol using PI_DELEGATION_PANE_ENV (TERN_PANE).
  writeFileSync(join(bin, 'pi'), `#!/usr/bin/env node
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('--list-models')) {
  console.log('provider model context max-out thinking images');
  console.log('openai gpt-5 128K 16K yes yes');
  process.exit(0);
}
if (args.includes('--help')) {
  console.log('  --thinking <level>  Set thinking level: off, low, medium, high');
  process.exit(0);
}
const socket = args[args.indexOf('--delegation-socket') + 1];
const sessionIdx = args.indexOf('--session');
const idIdx = args.indexOf('--session-id');
const sessionId = idIdx >= 0 ? args[idIdx + 1] : 'resumed-id';
const sessionPath = sessionIdx >= 0 ? args[sessionIdx + 1] : path.join(${JSON.stringify(home)}, 'child-' + sessionId + '.jsonl');
const paneEnv = process.env.PI_DELEGATION_PANE_ENV;
const pane = paneEnv && process.env[paneEnv];
fs.writeFileSync(${JSON.stringify(piArgsFile)}, JSON.stringify({ args, paneEnv, pane, entry: process.env.PI_SESSION_ENTRY }));
if (!fs.existsSync(sessionPath)) fs.writeFileSync(sessionPath, '');
const stateFile = ${JSON.stringify(stateFile)};
let busy = false;
const server = net.createServer(client => {
  client.write(JSON.stringify({ id: sessionId, pane, pid: process.pid, path: sessionPath, model: 'openai/gpt-5', thinking: 'off' }) + '\\n');
  readline.createInterface({ input: client }).on('line', line => {
    const req = JSON.parse(line);
    if (req.close) {
      client.end('closing\\n');
      if (req.close === 'exit') {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        const blk = st.blocks.find(b => String(b.id) === String(pane));
        if (blk) blk.exiting = true;
        fs.writeFileSync(stateFile, JSON.stringify(st));
        server.close(() => process.exit(0));
      }
      return;
    }
    if (req.steer) {
      const existing = fs.readFileSync(sessionPath, 'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse);
      const prev = existing.at(-1)?.id ?? '-1';
      const u = { type: 'message', id: 'u-' + existing.length, parentId: prev, message: { role: 'user', content: req.task } };
      const a = { type: 'message', id: 'a-' + existing.length, parentId: u.id, message: { role: 'assistant', provider: 'openai', model: 'gpt-5', stopReason: 'stop', content: [{ type: 'text', text: 'steered:' + req.task }] } };
      fs.appendFileSync(sessionPath, JSON.stringify(u) + '\\n' + JSON.stringify(a) + '\\n');
      client.end('queued\\n');
      return;
    }
    const existing = fs.readFileSync(sessionPath, 'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse);
    const prev = existing.at(-1)?.id ?? '-1';
    const u = { type: 'message', id: 'u-' + existing.length, parentId: prev, message: { role: 'user', content: req.task } };
    const a = { type: 'message', id: 'a-' + existing.length, parentId: u.id, message: { role: 'assistant', provider: 'openai', model: 'gpt-5', stopReason: 'stop', content: [{ type: 'text', text: 'reply:' + req.task }] } };
    fs.appendFileSync(sessionPath, JSON.stringify(u) + '\\n' + JSON.stringify(a) + '\\n');
    client.write('started\\nsettled\\n');
  });
});
server.listen(socket);
setTimeout(() => process.exit(0), 20000).unref();
`, { mode: 0o700 });

  // Fake tern CLI supporting ls, whoami, process, new, rename, close.
  writeFileSync(join(bin, 'tern'), `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const cmd = args[0];
const rest = args.filter(a => a !== '--json').slice(1);
const stateFile = ${JSON.stringify(stateFile)};
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));

if (cmd === 'whoami') {
  console.log(JSON.stringify({ hops: [{ method: 'local' }] }));
} else if (cmd === 'ls') {
  const byTab = new Map();
  for (const b of state.blocks) {
    if (!byTab.has(b.tab)) byTab.set(b.tab, []);
    byTab.get(b.tab).push({ id: b.id, command: b.command, exited: b.exited });
  }
  console.log(JSON.stringify({ sessions: [{ id: 1, tabs: [...byTab.entries()].map(([id, blocks]) => ({ id, blocks })) }] }));
} else if (cmd === 'process') {
  const b = state.blocks.find(x => String(x.id) === rest[0]);
  if (!b) process.exit(1);
  if (b.exiting && b.exited === null) {
    b.exited = 0;
    save();
    console.log(JSON.stringify({ foreground: null }));
  } else {
    console.log(JSON.stringify({ foreground: { name: 'pi', pid: b.pid } }));
  }
} else if (cmd === 'new') {
  const sep = rest.indexOf('--');
  const execCmd = rest.slice(sep + 1);
  const envIdx = execCmd.indexOf('env');
  const envAndCmd = execCmd.slice(envIdx + 1);
  const childEnv = { ...process.env };
  let i = 0;
  while (i < envAndCmd.length && envAndCmd[i].includes('=')) {
    const eq = envAndCmd[i].indexOf('=');
    childEnv[envAndCmd[i].slice(0, eq)] = envAndCmd[i].slice(eq + 1);
    i++;
  }
  const block = state.nextBlock++;
  const tab = state.nextTab++;
  childEnv.TERN_PANE = String(block);
  const child = spawn(envAndCmd[i], envAndCmd.slice(i + 1), {
    cwd: rest[rest.indexOf('--cwd') + 1], env: childEnv, detached: true, stdio: 'ignore',
  });
  child.unref();
  state.blocks.push({ session: 1, tab, id: block, command: execCmd.join(' '), exited: null, pid: child.pid });
  save();
  console.log(JSON.stringify({ tab, block }));
} else if (cmd === 'rename') {
  console.log(JSON.stringify({ ok: true }));
} else if (cmd === 'close') {
  if (!state.blocks.some(b => String(b.id) === rest[0] && b.exited !== null)) process.exit(1);
  state.blocks = state.blocks.filter(b => String(b.id) !== rest[0]);
  save();
  console.log(JSON.stringify({ ok: true }));
} else {
  process.exit(1);
}
`, { mode: 0o700 });

  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: bin + ':' + process.env.PATH,
    TERN_PANE: '10', PI_DELEGATION_PANE: 'stale',
    TERN_PANE_SOCKET: join(root, 'tern.sock'),
    PI_CODING_AGENT: 'true',
    PI_SESSION_FILE: parentSession,
    PI_SESSION_ID: parentSessionId,
  };
  const call = async (expectedCode: number, ...args: string[]) => {
    try {
      const { stdout } = await exec(delegateBin, args, { cwd, env, timeout: 15000 });
      assert.equal(0, expectedCode, stdout);
      return stdout;
    } catch (error: any) {
      assert.equal(error.code, expectedCode, error.stdout + error.stderr);
      return String(error.stdout);
    }
  };
  return { root, home, cwd, env, stateFile, herdrSentinel, piArgsFile, call };
}

test('Tern adapter preserves Pi workflow, shared caller interface, and honest unsupported errors without host switching', async t => {
  const fx = ternFixture(t);

  // Shared help & model query work on Tern.
  const help = await fx.call(0, '--help');
  assert.match(help, /Tern: Pi → Pi/);
  const models = JSON.parse(await fx.call(0, 'models', '--kind', 'pi'));
  assert.equal(models.status, 'ok');
  assert.deepEqual(models.models, [{ id: 'openai/gpt-5', thinkingSupported: true }]);

  // Honest unsupported errors for non-Pi targets/receipts; no tabs created and herdr is never called.
  const blocksBefore = JSON.parse(readFileSync(fx.stateFile, 'utf8')).blocks.length;
  const unsupportedRun = JSON.parse(await fx.call(1, 'run', '--kind', 'claude', '--task', 'check'));
  assert.equal(unsupportedRun.status, 'unconfirmed');
  assert.equal(unsupportedRun.reason, 'not_wrapped');
  assert.equal(unsupportedRun.reference, 'references/tern.md');
  assert.match(unsupportedRun.detail, /tern/i);

  const unsupportedBatch = JSON.parse(await fx.call(1, 'batch', '--kind', 'codex', 'one', 'two'));
  assert.equal(unsupportedBatch.reason, 'not_wrapped');

  const fakeNativeReceipt = 'native.claude.' + 'a'.repeat(32);
  for (const args of [
    ['steer', fakeNativeReceipt, '--task', 'more'],
    ['collect', fakeNativeReceipt],
    ['cancel', fakeNativeReceipt],
  ]) {
    const out = JSON.parse(await fx.call(1, ...args));
    assert.equal(out.reason, 'not_wrapped', args.join(' '));
  }
  assert.equal(JSON.parse(readFileSync(fx.stateFile, 'utf8')).blocks.length, blocksBefore);
  assert.equal(existsSync(fx.herdrSentinel), false);

  // Shared Pi run succeeds on Tern: preserves --no-approve fallback, uses PI_DELEGATION_PANE_ENV,
  // and delegates exit-wait + close to ternTerminal.
  const done = JSON.parse(await fx.call(0, 'run', '--task', 'hello tern'));
  assert.equal(done.status, 'result_candidate');
  assert.equal(done.result, 'reply:hello tern');
  assert.equal(done.cleanup, 'closed');
  const launch = JSON.parse(readFileSync(fx.piArgsFile, 'utf8'));
  assert.equal(launch.paneEnv, 'TERN_PANE');
  assert.equal(launch.entry, 'managed');
  assert.ok(launch.args.includes('--no-approve'));
  assert.deepEqual(JSON.parse(await fx.call(0, 'pending')), []);
  assert.deepEqual(JSON.parse(await fx.call(0, 'status')), []);

  // Kept Pi run + ask + close work through the same caller interface on Tern.
  const kept = JSON.parse(await fx.call(0, 'run', '--keep', '--task', 'first'));
  assert.equal(kept.cleanup, 'kept');
  assert.equal(kept.result, 'reply:first');
  const statusRows = JSON.parse(await fx.call(0, 'status'));
  assert.equal(statusRows.length, 1);
  assert.equal(statusRows[0].receipt, kept.receipt);
  const followup = JSON.parse(await fx.call(0, 'ask', kept.receipt, '--task', 'second'));
  assert.equal(followup.result, 'reply:second');
  assert.equal(followup.cleanup, 'kept');
  const closed = JSON.parse(await fx.call(0, 'close', followup.receipt));
  assert.equal(closed.status, 'closed');
  assert.equal(existsSync(fx.herdrSentinel), false);
});

test('native steering logic runs against an arbitrary NativeHost mock without Herdr CLI or HERDR_* env', async t => {
  const home = mkdtempSync(join(tmpdir(), 'ad-native-mock-'));
  const oldHome = process.env.HOME;
  const oldHerdrPane = process.env.HERDR_PANE_ID;
  const oldHerdrEnv = process.env.HERDR_ENV;
  const oldHerdrSock = process.env.HERDR_SOCKET_PATH;
  process.env.HOME = home;
  delete process.env.HERDR_PANE_ID;
  delete process.env.HERDR_ENV;
  delete process.env.HERDR_SOCKET_PATH;
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldHerdrPane === undefined) delete process.env.HERDR_PANE_ID; else process.env.HERDR_PANE_ID = oldHerdrPane;
    if (oldHerdrEnv === undefined) delete process.env.HERDR_ENV; else process.env.HERDR_ENV = oldHerdrEnv;
    if (oldHerdrSock === undefined) delete process.env.HERDR_SOCKET_PATH; else process.env.HERDR_SOCKET_PATH = oldHerdrSock;
    rmSync(home, { recursive: true, force: true });
  });

  const { digest, parentState } = await import('../../../skills/agent-delegation/scripts/state.mts');
  const { bindParent } = await import('../../../skills/agent-delegation/scripts/pi-recovery.mts');
  const { authorize } = await import('../../../skills/agent-delegation/scripts/policy.mts');
  const { steerNative } = await import('../../../skills/agent-delegation/scripts/native.mts');

  const sessionId = '22222222-2222-4222-8222-222222222222';
  const { sourceFor } = await import('../../../skills/agent-delegation/scripts/host-identity.mts');
  const mockSource = (agent: string) => 'mock-hook/' + agent;
  const parent = {
    [sourceFor]: mockSource,
    pane_id: 'mock-parent',
    workspace_id: 'mock-ws',
    agent: 'claude',
    agent_session: { agent: 'claude', kind: 'id', source: 'mock-hook/claude', value: sessionId },
  };
  bindParent(sessionId, parent.pane_id, false, false);
  const receipt = 'native.claude.' + 'b'.repeat(32);
  const key = digest(receipt);
  const state = parentState(parent.pane_id, sessionId);
  const cwd = process.cwd();
  const writePointer = (extra: object = {}) => state.write(key, {
    receipt, kind: 'claude', cwd, workspace: 'mock-ws', ownerPid: process.pid,
    cleanup: 'pending', phase: 'working', target: { pane: 'mock-child', terminal: 'term-c' },
    live: { tab: { pane: 'mock-child', tab: 'tab-c', shell: 100, terminal: 'term-c' }, pid: 200, session: sessionId },
    ...extra,
  });

  let focused = false;
  let childSource = 'mock-hook/claude';
  let blockPrompt = false;
  let parentAlive = true;
  const prompted: string[] = [];
  const mockHost: NativeHost = {
    async readPane() {
      if (!parentAlive) throw Error('gone');
      return parent;
    },
    async getPane() {
      return { pane_id: 'mock-child', tab_id: 'tab-c', workspace_id: 'mock-ws', terminal_id: 'term-c', cwd, focused, agent: 'claude' };
    },
    async processInfo() {
      return { shell_pid: 100, foreground_process_group_id: 200, foreground_processes: [{ name: 'claude', pid: 200 }] };
    },
    async getAgent() {
      return {
        pane_id: 'mock-child', agent: 'claude', agent_status: 'working', cwd,
        [sourceFor]: mockSource,
        agent_session: { agent: 'claude', kind: 'id', source: childSource, value: sessionId },
      };
    },
    async listAgents() { return []; },
    async listPanes() { return []; },
    async watchFocus() { return { visit() {}, check() {}, stop() {} }; },
    async openTab() { throw Error('unexpected'); },
    async reportAgent() {},
    async launchProcess() { throw Error('unexpected'); },
    async promptAgent(_pane, task) {
      if (blockPrompt) throw Error('agent_blocked');
      prompted.push(task);
    },
    async closePane() {},
    isTransientError() { return false; },
    usesDefaultLocalConfig() { return false; },
  };

  const { grant } = authorize('claude', undefined, parent);
  writePointer();

  for (const wrong of ['herdr:claude', 'mock-hook/codex', '']) {
    childSource = wrong;
    await assert.rejects(steerNative(mockHost, parent, receipt, { kind: 'claude', task: 'wrong source', grant }), /session_unconfirmed/);
  }
  childSource = 'mock-hook/claude';
  assert.deepEqual(prompted, []);

  // Unvisited & unfocused -> queues through mockHost.promptAgent.
  const queued = await steerNative(mockHost, parent, receipt, { kind: 'claude', task: 'check edge case', grant });
  assert.deepEqual(queued, {
    status: 'queued', receipt, pane: 'mock-child', channel: 'terminal_prompt', draftSafe: false, verified: false,
  });
  assert.deepEqual(prompted, ['check edge case']);
  assert.equal(state.steers(key).length, 1);

  // Blocked prompt rolls back steer record cleanly.
  blockPrompt = true;
  await assert.rejects(steerNative(mockHost, parent, receipt, { kind: 'claude', task: 'blocked msg', grant }), /agent_blocked/);
  assert.equal(state.steers(key).length, 1);
  blockPrompt = false;

  // Focused pane refuses draft_unsafe without touching editor.
  focused = true;
  await assert.rejects(steerNative(mockHost, parent, receipt, { kind: 'claude', task: 'focused msg', grant }), /draft_unsafe/);
  assert.deepEqual(prompted, ['check edge case']);
  focused = false;

  // A raw field cannot replace the adapter's expected hook or the caller grant.
  parent.agent_session.source = 'herdr:claude';
  await assert.rejects(steerNative(mockHost, parent, receipt, { kind: 'claude', task: 'wrong caller source', grant }), /caller_changed/);
  parent.agent_session.source = 'mock-hook/claude';
  assert.deepEqual(prompted, ['check edge case']);

  // Caller change is rejected via mockHost.readPane.
  parentAlive = false;
  await assert.rejects(steerNative(mockHost, parent, receipt, { kind: 'claude', task: 'stale caller', grant }), /caller_changed/);
});
