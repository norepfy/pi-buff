import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { HostAdapter, HostPane, NativeAgent, NativeHost, PaneProcessInfo, PaneState } from './host.mts';
import { nativeTargets } from './parent.mts';
import { hookSource } from './host-identity.mts';
import { piPath } from './pi-reply.mts';
import type { PiTerminal } from './pi-task.mts';
import { resourceHelp } from './policy.mts';

type Agent = NativeAgent & { name: string };
export type Pane = HostPane;
type CreatedTab = {
  tab: { tab_id: string; workspace_id: string; pane_count: number; focused: boolean };
  root_pane: Pane & { focused: boolean; cwd: string };
};
type ProcessInfo = PaneProcessInfo & { pane_id: string };

const exec = promisify(execFile);
const env = Object.fromEntries(['PATH', 'HERDR_ENV', 'HERDR_SOCKET_PATH', 'HERDR_PANE_ID',
  'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID'].map(key => [key, process.env[key]]));
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export async function herdr<T = unknown>(...args: string[]): Promise<T> {
  return herdrWithTimeout<T>(args);
}
export async function herdrWithTimeout<T = unknown>(args: string[], timeoutMs?: number): Promise<T> {
  try {
    const observe = (args[0] === 'pane' && (args[1] === 'get' || args[1] === 'process-info')) ||
      (args[0] === 'agent' && args[1] === 'get');
    const timeout = timeoutMs !== undefined
      ? Math.max(100, timeoutMs)
      : args[1] === 'wait' ? Number(args.at(-1)) + 5000 : observe ? 5000 : 125000;
    const { stdout: raw } = await exec('herdr', args, {
      encoding: 'utf8', env, timeout,
    });
    if (args[0] === 'pane' && ['run', 'close', 'report-metadata', 'report-agent'].includes(args[1]) && !raw.trim()) return undefined as T;
    const reply = JSON.parse(raw);
    if (!reply?.result) throw new Error();
    return reply.result;
  } catch (error) {
    let code: unknown;
    if (error instanceof Error && 'stderr' in error) {
      try { code = JSON.parse(String(error.stderr)).error.code; } catch {}
      if ('killed' in error && error.killed) code = 'timeout';
    }
    throw new Error(typeof code === 'string' ? code : 'herdr_failed');
  }
}

// Protect the fresh shell until launch, including visits between snapshots.
// A missed visit could mix a shell draft with the launch command.
export async function watchFocus(onVisit?: (pane: string) => void) {
  const socket = createConnection(env.HERDR_SOCKET_PATH!);
  socket.setTimeout(5000, () => socket.destroy());
  const lines = createInterface({ input: socket });
  const visited = new Set<string>();
  function visit(pane: string) {
    if (visited.has(pane)) return;
    visited.add(pane);
    onVisit?.(pane);
  }
  let ready = false;
  lines.on('error', () => socket.destroy());
  lines.on('line', line => {
    try {
      const { result, event, data } = JSON.parse(line);
      if (result?.type === 'subscription_started') ready = true;
      else if (event === 'pane_focused' && data?.pane_id) visit(data.pane_id);
      else socket.destroy();
    } catch { socket.destroy(); }
  });
  try {
    const ack = once(lines, 'line');
    socket.write(JSON.stringify({ id: 'focus', method: 'events.subscribe',
      params: { subscriptions: [{ type: 'pane.focused' }] } }) + '\n');
    await Promise.race([ack, once(socket, 'close')]);
    check(ready && !socket.destroyed, 'focus_unavailable');
    socket.setTimeout(0);
  } catch {
    socket.destroy();
    throw Error('focus_unavailable');
  }
  return {
    visit,
    check(pane: string) {
      check(!socket.destroyed && !socket.readableEnded, 'focus_unavailable');
      check(!visited.has(pane), 'user_active');
    },
    stop() { socket.destroy(); },
  };
}

export async function openTab(parent: Pane, title: string, focus?: Awaited<ReturnType<typeof watchFocus>>, cwd = process.cwd()) {
  check(parent.workspace_id && parent.tab_id, 'wrong_parent');
  const { tab, root_pane: root } = await herdr<CreatedTab>('tab', 'create', '--workspace', parent.workspace_id,
    '--no-focus', '--label', title, '--cwd', cwd);
  check(tab?.tab_id && tab.tab_id !== parent.tab_id && tab.workspace_id === parent.workspace_id &&
    root?.tab_id === tab.tab_id && root.workspace_id === parent.workspace_id &&
    root.pane_id && root.pane_id !== parent.pane_id, 'invalid_tab');
  const pane = root.pane_id;
  const inspect = () => herdr<{ process_info: ProcessInfo }>('pane', 'process-info', '--pane', pane);
  try {
    check(tab.pane_count === 1 && tab.focused === false && root.focused === false && root.cwd === cwd, 'invalid_tab');
    const { process_info: info } = await inspect();
    check(info.shell_pid > 0, 'startup_unconfirmed');
    return { pane, tab: tab.tab_id, shell: info.shell_pid, terminal: root.terminal_id };
  } catch (error) {
    // Launch has not started yet. Roll back only the original empty terminal.
    const { pane: now } = await herdr<{ pane: Pane & { agent?: string; cwd: string; focused?: boolean } }>('pane', 'get', pane);
    const { process_info: info } = await inspect();
    check(root.terminal_id && now.terminal_id === root.terminal_id && now.tab_id === tab.tab_id &&
      now.workspace_id === tab.workspace_id &&
      now.cwd === root.cwd && !now.agent && !now.focused && info.shell_pid > 0 &&
      info.foreground_process_group_id === info.shell_pid, 'close_unconfirmed');
    focus?.check(pane);
    await herdr('pane', 'close', pane);
    throw error;
  }
}

// Replace the fresh shell, so a later agent exit cannot expose a prompt or
// strand an empty tab. Only the private, disposable path enters shell history.
export async function launchProcess(pane: string, argv: string[], beforeSend: () => Promise<void>, policy = '') {
  const dir = mkdtempSync('/tmp/hd-launch-');
  try {
    const command = argv.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
    writeFileSync(dir + '/run', policy + 'echo $$ > ' + dir + '/pid\nexec ' + command + '\n', { mode: 0o600 });
    await beforeSend();
    try { await herdr('pane', 'run', pane, 'exec /bin/sh ' + dir + '/run'); }
    catch { throw Error('submission_unconfirmed'); }
    for (let i = 0; i < 100; i++) {
      await sleep(50);
      if (existsSync(dir + '/pid')) {
        const pid = Number(readFileSync(dir + '/pid', 'utf8'));
        if (pid > 0) return pid;
      }
    }
    throw Error('agent_not_ready');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function resources(workspace: string) {
  const { panes } = await herdr<{ panes: (Pane & { agent?: string; agent_status: string })[] }>('pane', 'list', '--workspace', workspace);
  return new Map(panes.map(p => [p.pane_id, { terminal: p.terminal_id, state: p.agent ? p.agent_status : 'no_agent' }]));
}

export async function readPane(id: string) {
  return (await herdr<{ pane: Pane }>('pane', 'get', id)).pane;
}

export async function herdrParent() {
  check(env.HERDR_ENV === '1' && env.HERDR_SOCKET_PATH && env.HERDR_PANE_ID &&
    !process.env.HERDR_REMOTE && !process.env.HERDR_MACHINE, 'local_herdr_required');
  const { pane: parent } = await herdr<{ pane: Pane }>('pane', 'current', '--current');
  check(parent.pane_id === env.HERDR_PANE_ID &&
    (!env.HERDR_TAB_ID || parent.tab_id === env.HERDR_TAB_ID) &&
    (!env.HERDR_WORKSPACE_ID || parent.workspace_id === env.HERDR_WORKSPACE_ID), 'wrong_parent');
  env.HERDR_WORKSPACE_ID ||= parent.workspace_id;
  return parent;
}

// Bridge readiness and Herdr session reporting are independent events.
async function piAgent(pane: string, starting: boolean) {
  const deadline = Date.now() + 6000;
  for (;;) {
    const result = await herdr<{ agent: Agent }>('agent', 'get', pane).catch(error => {
      if (!starting || error.message !== 'agent_not_found') throw error;
    });
    if (result && result.agent.agent_session) return result.agent;
    check(starting && Date.now() < deadline, 'startup_unconfirmed');
    await sleep(100);
  }
}

export const herdrTerminal: PiTerminal = {
  closeMode: 'check',
  async inUse(path) {
    const { agents } = await herdrWithTimeout<{ agents: Agent[] }>(['agent', 'list'], 5000);
    return agents.some(a => a.agent_session?.value === path);
  },
  async open(session, title, name, id, socket, envArgs, cwd) {
    const parent = await herdrParent();
    check(parent.workspace_id === session, 'wrong_parent');
    const focus = await watchFocus();
    try {
      const tab = await openTab(parent, title, focus, cwd);
      const { pane } = tab;
      const fresh = async () => {
        const { pane: current } = await herdr<{ pane: Pane & { cwd: string; focused: boolean; agent?: string } }>('pane', 'get', pane);
        const { process_info: info } = await herdr<{ process_info: ProcessInfo }>('pane', 'process-info', '--pane', pane);
        check(current.tab_id === tab.tab && current.workspace_id === session && current.terminal_id === tab.terminal &&
          current.cwd === cwd && !current.focused && !current.agent && info.shell_pid === tab.shell &&
          info.foreground_process_group_id === tab.shell, 'user_active');
        focus.check(pane);
      };
      let sent = false;
      try {
        await herdr('pane', 'report-metadata', pane, '--source', 'agent-delegation',
          '--agent', 'pi', '--display-agent', 'pi');
        const pid = await launchProcess(pane, ['env', 'PI_DELEGATION_PANE_ENV=HERDR_PANE_ID', ...envArgs], async () => {
          await fresh();
          sent = true;
        });
        return { ...tab, name, id, socket, pid, unnamed: true };
      } catch (error) {
        if (!sent) {
          await fresh();
          await herdr('pane', 'close', pane);
        }
        if (error instanceof Error) Object.assign(error, { pane });
        throw error;
      }
    } finally { focus.stop(); }
  },
  async label(target) {
    const { agent } = await herdr<{ agent: Agent }>('agent', 'rename', target.pane, target.name);
    check(agent.name === target.name && agent.agent === 'pi' && agent.pane_id === target.pane, 'startup_unconfirmed');
    delete target.unnamed;
  },
  async inspect({ pane, tab, terminal, shell, pid, name, unnamed, cwd }, path) {
    check(pane !== env.HERDR_PANE_ID && terminal && shell && shell > 0, 'wrong_parent');
    const found = await herdr<{ pane: Pane & { cwd: string; agent?: string; focused: boolean } }>('pane', 'get', pane)
      .catch(error => { if (error.message !== 'pane_not_found') throw error; });
    if (!found) return 'gone';
    const current = found.pane;
    const { process_info: info } = await herdr<{ process_info: ProcessInfo }>('pane', 'process-info', '--pane', pane);
    check(current.tab_id === tab && current.workspace_id === env.HERDR_WORKSPACE_ID &&
      current.terminal_id === terminal && current.cwd === cwd && info.shell_pid === shell &&
      info.pane_id === pane, 'identity_changed');
    const fg = info.foreground_process_group_id;
    const agent = await piAgent(pane, !!unnamed);
    check(agent.pane_id === pane && (unnamed ? !agent.name : agent.name === name) && agent.agent === 'pi' && agent.cwd === cwd &&
      agent.agent_session && (!path || piPath(agent.agent_session, hookSource('pi')) === path) &&
      fg > 0 && pid === fg &&
      info.foreground_processes.some(p => p.pid === fg && p.name === 'pi'), 'identity_changed');
    return fg;
  },
  async close(pane) { await herdr('pane', 'close', pane); },
};

const herdrNative: NativeHost = {
  readPane,
  async getPane(pane, timeoutMs) {
    return (await herdrWithTimeout<{ pane: PaneState }>(['pane', 'get', pane], timeoutMs)).pane;
  },
  async processInfo(pane, timeoutMs) {
    return (await herdrWithTimeout<{ process_info: PaneProcessInfo }>(['pane', 'process-info', '--pane', pane], timeoutMs)).process_info;
  },
  async getAgent(pane, timeoutMs) {
    return (await herdrWithTimeout<{ agent: NativeAgent }>(['agent', 'get', pane], timeoutMs)).agent;
  },
  async listAgents(timeoutMs) {
    return (await herdrWithTimeout<{ agents: NativeAgent[] }>(['agent', 'list'], timeoutMs)).agents;
  },
  async listPanes(timeoutMs) {
    return (await herdrWithTimeout<{ panes: { pane_id: string }[] }>(['pane', 'list'], timeoutMs)).panes;
  },
  watchFocus,
  openTab,
  async reportAgent(pane, kind) {
    await herdr('pane', 'report-metadata', pane, '--source', 'agent-delegation', '--agent', kind, '--display-agent', kind);
  },
  launchProcess,
  async promptAgent(pane, task, timeoutMs) {
    await herdrWithTimeout(['agent', 'prompt', pane, task], timeoutMs);
  },
  async closePane(pane, timeoutMs) {
    await herdrWithTimeout(['pane', 'close', pane], timeoutMs);
  },
  isTransientError(error) {
    return error instanceof Error && ['timeout', 'herdr_failed'].includes(error.message);
  },
  usesDefaultLocalConfig() {
    return !!env.HERDR_SOCKET_PATH?.startsWith(join(homedir(), '.config/herdr/'));
  },
};

export const herdrHost: HostAdapter = {
  name: 'herdr',
  reference: 'references/herdr.md',
  supportedTargets: new Set(['pi', ...nativeTargets]),
  parent: herdrParent,
  readPane,
  terminal: herdrTerminal,
  resources,
  help: () => resourceHelp(true),
  native: herdrNative,
};
