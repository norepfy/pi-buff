// Loaded only in a delegated interactive Pi. The socket lives in a fresh
// owner-only directory. No prompt goes through argv, paste or the editor.
import { rmdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function delegation(pi: ExtensionAPI) {
  pi.registerFlag('delegation-socket', { type: 'string', description: 'Private delegation channel' });
  let turn: { client: Socket; receipt: string; cancelling?: boolean; userActive?: boolean; idle?: NodeJS.Timeout } | undefined;
  pi.on('input', event => {
    if (!turn || event.source === 'extension') return;
    // More input extends this delivery and keeps the tab.
    turn.userActive = true;
    turn.client.write('input\n');
  });
  pi.on('session_start', (event, ctx) => {
    const socket = pi.getFlag('delegation-socket');
    const path = ctx.sessionManager.getSessionFile();
    if (event.reason !== 'startup' || typeof socket !== 'string' || !path || !ctx.hasUI ||
        !process.stdin.isTTY || !process.stdout.isTTY) return;
    const server = createServer(client => {
      client.on('error', () => client.destroy());
      const lines = createInterface({ input: client });
      const paneEnv = process.env.PI_DELEGATION_PANE_ENV;
      const pane = paneEnv && process.env[paneEnv];
      client.write(JSON.stringify({ pane, pid: process.pid, path,
        id: ctx.sessionManager.getSessionId(), model: ctx.model && ctx.model.provider + '/' + ctx.model.id,
        thinking: pi.getThinkingLevel() }) + '\n');
      lines.on('line', line => {
        try {
          const { size, task, model, thinking, close, receipt, cancel, steer } = JSON.parse(line);
          if (cancel || steer) {
            // Commands are scoped to the exact live dispatch, never just a tab.
            if (!turn || turn.receipt !== (cancel || steer) || (ctx.isIdle() && !(cancel && turn.idle))) return client.end('not_running\n');
            if (steer) {
              if (turn.cancelling || turn.client.destroyed) return client.end('not_running\n');
              if (typeof task !== 'string' || !task.trim()) return client.end('invalid_task\n');
              turn.client.write('steer ' + JSON.stringify(task.trim()) + '\n');
              pi.sendUserMessage(task, { deliverAs: 'steer' });
              return client.end('queued\n');
            }
            if (turn.userActive || ctx.hasPendingMessages()) return client.end('user_active\n');
            if (!turn.cancelling) {
              turn.cancelling = true;
              if (turn.idle) {
                // Already stopped with Esc, and no correction followed.
                const { client: owner, idle } = turn;
                clearTimeout(idle);
                turn = undefined;
                owner.write('cancelled\n');
              } else ctx.abort();
            }
            return client.end('cancelling\n');
          }
          if (turn || !ctx.isIdle() || ctx.hasPendingMessages() ||
              (statSync(path, { throwIfNoEntry: false })?.size ?? 0) !== size) throw Error();
          if (close) {
            client.end('closing\n');
            // Exit mode lets hosts that own process exit close the pane afterward.
            if (close === 'exit') ctx.shutdown();
            return;
          }
          if (typeof task !== 'string' || !task.trim() ||
              (thinking && pi.getThinkingLevel() !== thinking) ||
              (model && ctx.model?.provider + '/' + ctx.model?.id !== model)) throw Error();
          if (!receipt) throw Error();
          turn = { client, receipt };
          pi.sendUserMessage(task);
        } catch {
          if (turn?.client === client) turn = undefined;
          client.end('not_ready\n');
        }
      });
    });
    server.on('error', () => server.close());
    server.listen(socket);
    pi.on('session_shutdown', () => {
      server.close();
      turn?.client.destroy();
      // Manual tab closure may have no waiting dispatcher.
      if (socket.startsWith('/tmp/pi-delegate-')) {
        try { rmdirSync(dirname(socket)); } catch { /* not empty or already removed */ }
      }
    });
  });
  pi.on('agent_start', () => {
    if (turn) {
      clearTimeout(turn.idle);
      turn.idle = undefined;
    }
    turn?.client.write('started\n');
  });
  pi.on('agent_settled', event => {
    if (!turn) return;
    if (event.aborted && !turn.cancelling) {
      // Esc usually precedes a correction. Wait a bounded time for the next input.
      const stopped = turn;
      stopped.idle = setTimeout(() => {
        stopped.client.write('user_active\n');
        if (turn === stopped) turn = undefined;
      }, 30 * 60_000);
      stopped.idle.unref();
      return;
    }
    const outcome = !event.aborted ? 'settled' : turn.userActive ? 'user_active' : 'cancelled';
    turn.client.write(outcome + '\n');
    turn = undefined;
  });
}
