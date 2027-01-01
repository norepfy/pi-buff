import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parentState } from './state.mts';
import { wakeId, wakeMuted } from './wake.mts';
import { nativeTargets, parentKind } from './parent.mts';
import { authorize, checkPiModel, confirmGrant, piNeedsTrustFallback, sameGrant, validateThinking, type Grant } from './policy.mts';
import { queryModels } from './models.mts';
import { acknowledge, bindParent, cancelReceipt, observeReceipt, pointer, recovered, running } from './pi-recovery.mts';
import { controlPi, collect, dispatch, submit } from './pi-task.mts';
import { host, type HostPane, type NativeJob } from './host.mts';

const nativeReceipt = /^native\.[a-z]+\.[0-9a-f]{32}$/;
const receiptPattern = /^[a-z][a-z0-9_-]{0,31}\.pi\.p\d{1,16}-[a-f0-9]{24}\.[a-f0-9]{24}(?:\.[\w-]{1,342})?$/;
const { terminal } = host;
const help = `submitted ≠ done. Verify replies; never resend uncertain work or approve prompts.
Use the original parent. Check or collect in the dispatch directory. delegate status | delegate cancel RECEIPT.
Still running: delegate steer RECEIPT --task "Correction" (same receipt; queued ≠ done). Don't type into its tab.
--keep only on request; delegate close RECEIPT for kept Pi.
models: --kind NAME [--provider PROVIDER] (one lightweight native query; no static inventory).
run/batch: --label TITLE (public; all or none), --model ID (Pi: exact provider/id from pi --no-extensions --list-models).
run/batch: --thinking LEVEL or omit for default (pi: --thinking; claude/agy: --effort; codex: model_reasoning_effort; opencode: unsupported).`;
const consumed = new Map<string, boolean>();

function recordDelivery(receipt: string, answer: { status: string; cleanup?: string }, pi: boolean) {
  if (answer.status === 'submitted' || answer.status === 'cancelled') return;
  const retain = answer.cleanup === 'pending' || answer.cleanup === 'unconfirmed' ||
    (answer.cleanup === 'kept' || (pi && answer.status === 'result_candidate')) ||
    (answer.status === 'result_candidate' && answer.cleanup === 'closed' && nativeReceipt.test(receipt));
  if (!retain || answer.status === 'failed' || (!pi && answer.cleanup === 'kept') || 'result' in answer || 'candidate' in answer) consumed.set(receipt, retain);
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function piArgs(args: string[], thinking: string[] = []) {
  // Don't let a second parser override model selection or resume an unrelated session.
  const options = [...thinking.flatMap(level => ['--thinking', level]), ...args.slice(1)];
  let hasThinking = false;
  for (let i = 0; i < options.length; i++) {
    if (['--no-mcp', '--no-tools', '--no-builtin-tools', '--no-skills', '--no-prompt-templates'].includes(options[i])) continue;
    if (options[i] === '--thinking') {
      const level = options[++i];
      check(!hasThinking && typeof level === 'string', 'invalid_thinking');
      validateThinking('pi', level);
      hasThinking = true;
      continue;
    }
    check(['--tools', '--exclude-tools', '--append-system-prompt'].includes(options[i]) &&
      options[++i] && !options[i].startsWith('-'), 'invalid_pi_option');
  }
  check(Buffer.byteLength(JSON.stringify(options)) <= 8192, 'pi_options_too_large');
  return options;
}

async function main() {
  let argv = process.argv.slice(2);
  const worker = argv.length === 1 && argv[0] === 'internal-pi';
  let expected: Grant | undefined;
  if (worker) {
    let raw = '';
    for await (const part of process.stdin.setEncoding('utf8')) raw += part;
    ({ argv, grant: expected } = JSON.parse(raw));
    check(expected && Array.isArray(argv) && argv.every(s => typeof s === 'string'), 'invalid_command');
  }
  if (argv[0] === '--help' || (argv[1] === '--help' && ['models', 'run', 'batch', 'collect', 'ask', 'steer', 'status', 'close', 'cancel', 'wait'].includes(argv[0]))) {
    const options = argv[1] === '--help' && (argv[0] === 'run' || argv[0] === 'batch')
      ? '\nPi run: --name NAME; run/batch: -- PI_ARGS (e.g. --tools read --no-mcp).' : '';
    return host.help() + '\n' + help + options;
  }
  const supervising = argv.length === 1 && argv[0] === 'internal-native';
  const original = argv.slice();
  const boundary = argv.indexOf('--');
  const native = boundary < 0 ? [] : argv.splice(boundary);
  check(native.length !== 1, 'missing_native_args');
  const { positionals: [command, token, ...extra], values } = parseArgs({
    args: argv, allowPositionals: true, options: {
      thinking: { type: 'string', multiple: true },
      task: { type: 'string' }, name: { type: 'string' }, async: { type: 'boolean' }, keep: { type: 'boolean' },
      kind: { type: 'string' }, model: { type: 'string' }, provider: { type: 'string' }, label: { type: 'string', multiple: true },
    },
  });
  check(supervising || ['models', 'batch', 'run', 'collect', 'ask', 'steer', 'status', 'close', 'cancel', 'wait', 'pending'].includes(command), 'invalid_command');
  check(!worker || ['batch', 'run', 'ask'].includes(command), 'invalid_command');
  if (command === 'models') {
    check(token === undefined && !extra.length && !native.length &&
      Object.keys(values).every(k => k === 'kind' || k === 'provider'), 'invalid_models');
    const kind = values.kind ?? parentKind(await host.parent());
    return queryModels(kind, values.provider);
  }
  const parent = await host.parent();
  const session = parent.agent_session?.value;
  bindParent(session, parent.pane_id, parent.agent_session?.agent === 'pi', command !== 'status');
  if (supervising) {
    check(host.native, 'not_wrapped');
    const { supervise } = await import('./native.mts');
    return supervise(host.native, parent);
  }
  if (command === 'status' || command === 'pending') {
    check(token === undefined && !native.length && !Object.keys(values).length, 'invalid_' + command);
    const errors: unknown[] = [];
    const view = command === 'status' ? {
      workspace: parent.workspace_id!,
      resources: await host.resources(parent.workspace_id!),
    } : undefined;
    const saved = recovered(() => errors.push(failure(Error('receipt_damaged'), {})), view);
    return [...errors, ...saved];
  }
  async function handoff(grant: Grant) {
    const sent = await dispatch(original, grant);
    const result = (item: { status: string; receipt: string; pane?: string }) => {
      if (item.status !== 'submitted') process.exitCode = 1;
      else {
        if (item.pane) {
          try { process.stderr.write(`receipt=${item.receipt} pane=${item.pane}\n`); } catch {}
        }
        if (!values.async) return collectPi(item.receipt, false, true);
      }
      return item;
    };
    return Array.isArray(sent) ? Promise.all(sent.map(result)) : result(sent);
  }
  async function confirm(task: string, grant: Grant, model?: string, thinking?: string) {
    return confirmGrant({ task, model, thinking, kind: 'pi', grant }, host.readPane);
  }
  async function send(task: string, name: string, grant: Grant, model?: string, receipt?: string,
    title?: string, options: string[] = [], cwd?: string) {
    try {
      check(expected && sameGrant(expected, grant), 'caller_changed');
      const args = [...options];
      if (piNeedsTrustFallback(cwd)) args.unshift('--no-approve');
      if (model) args.unshift('--model', model);
      return await submit(terminal, { task, name, model, receipt, title, native: args, options, keep: values.keep },
        parent.workspace_id!, grant, () => confirm(task, grant, model));
    } catch (error) { return failure(error, { receipt }); }
  }
  if (command === 'steer') {
    const other = nativeReceipt.test(token);
    check((other || receiptPattern.test(token)) && values.task?.trim() && !extra.length && !native.length &&
      Object.keys(values).every(k => k === 'task'), 'invalid_receipt');
    if (other) {
      const kind = token.split('.')[1];
      check(nativeTargets.has(kind), 'invalid_receipt');
      check(host.native && host.supportedTargets.has(kind), 'not_wrapped');
      const task = promptFor(values.task!.trim());
      check(Buffer.byteLength(task) <= 65536, 'invalid_task');
      const { model } = running(token, parent.workspace_id);
      const { grant } = authorize(kind, model, parent);
      try {
        const { steerNative } = await import('./native.mts');
        return await steerNative(host.native, parent, token, { kind, task, grant, model });
      } catch (error) { return failure(error, { receipt: token }); }
    }
    const saved = running(token, parent.workspace_id);
    const task = promptFor(values.task!);
    const { grant } = authorize('pi', saved.target.model, parent);
    await controlPi(terminal, saved, { task, confirm: () => confirm(task, grant, saved.target.model) });
    return { status: 'queued', receipt: token, pane: saved.target.pane, channel: 'bridge', draftSafe: true, verified: false };
  }
  if (['collect', 'ask', 'close', 'cancel', 'wait'].includes(command)) {
    const keys = command === 'ask' ? ['task', 'async', 'keep'] : command === 'collect' ? ['async'] : [];
    // Resolve only this parent's pending work. A public event ID cannot
    // address a saved conversation, authorize a new task or change its scope.
    const requested = [token, ...extra];
    const byWake = command === 'collect' && requested.some(key => /^[a-f0-9]{32}$/.test(key))
      ? recovered(() => {}) : [];
    const receipts = requested.map(key => {
      if (command !== 'collect' || !/^[a-f0-9]{32}$/.test(key)) return key;
      const matches = byWake.filter(item => item.wakeId === key);
      check(matches.length === 1, 'no_unique_pending_wake');
      return matches[0].receipt;
    });
    check(!native.length && (!extra.length || command === 'collect' || command === 'wait') && Object.keys(values).every(k => keys.includes(k)) &&
      (command !== 'ask' || values.task?.trim()) && receipts.every(r => receiptPattern.test(r) ||
        (command !== 'close' && nativeReceipt.test(r))) &&
      new Set(receipts).size === receipts.length, 'invalid_receipt');
    const jobs = receipts.map(async receipt => {
      const [name, type, , , id] = receipt.split('.');
      check(type === 'pi' ? receiptPattern.test(receipt) : nativeTargets.has(type), 'invalid_receipt');
      if (command === 'cancel') {
        try {
          check(type === 'pi' || (host.native && host.supportedTargets.has(type)), 'not_wrapped');
          return await cancelReceipt(receipt, parent.workspace_id, saved => controlPi(terminal, saved));
        } catch (error) { return failure(error, { receipt }); }
      }
      if (command === 'wait' || (command === 'collect' && values.async)) {
        try {
          if (type !== 'pi') check(host.native && host.supportedTargets.has(type), 'not_wrapped');
          const state = await observeReceipt(receipt, command === 'wait');
          if (command === 'wait' || state.status !== 'ready') return state;
        } catch (error) { return failure(error, { receipt }); }
      }
      const model = id ? Buffer.from(id, 'base64url').toString() : undefined;
      if (type !== 'pi') {
        check(host.native && host.supportedTargets.has(type) && !worker, 'not_wrapped');
        const isPi = parentKind(parent) === 'pi';
        if (command === 'collect') return nativeJob(receipt, parent, undefined, values.async, isPi);
        const { continuation } = await import('./native.mts');
        const prior = continuation(parentState(parent.pane_id, session), receipt, type);
        const task = promptFor(values.task!);
        const { grant, model } = authorize(type, prior.model, parent);
        return nativeJob('native.' + type + '.' + randomBytes(16).toString('hex'), parent,
          { kind: type, task, grant, model, prior: receipt, keep: values.keep }, values.async, isPi);
      }
      if (command !== 'ask') return collectPi(receipt, command === 'close');
      const task = promptFor(values.task!);
      // Recheck the current caller before resuming the previous turn.
      const { grant } = authorize(type, model, parent);
      if (!worker) return handoff(grant);
      const { resume, pi } = pointer(receipt, true);
      check(resume, 'not_resumable');
      // The terminal's implicit model may come from a Pi extension not
      // visible to --no-extensions. Retain the original selection mode;
      // the child bridge also checks the actual provider, id and thinking.
      if (model !== undefined) await checkPiModel(model, pi.cwd);
      const args = piArgs(['--', ...resume.options], resume.options.includes('--thinking') ? [] : [resume.thinking]);
      return send(task, name, grant, model, receipt, undefined, args, pi.cwd);
    });
    return extra.length ? Promise.all(jobs) : jobs[0];
  }
  const batch = command === 'batch';
  const tasks = batch ? [token, ...extra] : [values.task ?? ''];
  if (batch) check(values.name === undefined && values.task === undefined && tasks.every(t => t?.trim()), 'invalid_batch');
  else check(token === undefined && values.task?.trim() &&
    (values.name === undefined || /^[a-z][a-z0-9_-]{0,31}$/.test(values.name)), 'invalid_run');

  // Labels are public UI, never identity or excerpts of private task text.
  const titles = values.label?.map(s => s.trim());
  check(!titles || (titles.length === tasks.length && titles.every(s =>
    s && !s.startsWith('-') && [...s].length <= 48 && !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(s))), 'invalid_label');
  const kind = values.kind ?? parentKind(parent);
  check(!values.thinking || values.thinking.length === 1, 'invalid_thinking');
  const requestedThinking = values.thinking?.[0];
  const prompts = tasks.map(promptFor);
  const { model, thinking, grant } = authorize(kind, values.model, parent, requestedThinking);
  check(kind === 'pi' || (!native.length && values.name === undefined), 'invalid_native_options');
  const isPiParent = parentKind(parent) === 'pi';
  if (kind === 'pi') {
    check(host.supportedTargets.has('pi'), 'not_wrapped');
    if (!worker) return handoff(grant);
    const args = piArgs(native, values.thinking);
    if (model !== undefined) await checkPiModel(model);
    const jobs = prompts.map((task, i) => send(task, values.name ?? 'pi-task-' + randomBytes(4).toString('hex'),
      grant, model, undefined, titles?.[i] ?? values.name, args));
    return batch ? Promise.all(jobs) : jobs[0];
  }
  check(host.native && host.supportedTargets.has(kind) && !worker, 'not_wrapped');
  const jobs = prompts.map((task, i) => nativeJob('native.' + kind + '.' + randomBytes(16).toString('hex'), parent,
    { kind, model, thinking, task, grant, keep: values.keep, title: titles?.[i] }, values.async, isPiParent));
  return batch ? Promise.all(jobs) : jobs[0];
}

async function nativeJob(receipt: string, parent: HostPane,
  job?: NativeJob, background?: boolean, parentIsPi = true) {
  try {
    const { nativeResult } = await import('./native.mts');
    const answer = await nativeResult(receipt, parent, job, background, parentIsPi);
    recordDelivery(receipt, answer, false);
    if (answer.status === 'unconfirmed' || answer.status === 'failed') process.exitCode = 1;
    return answer;
  } catch (error) { return failure(error, { receipt }); }
}

async function collectPi(receipt: string, close: boolean, direct = false) {
  try {
    const result = await collect(terminal, receipt, close, direct);
    if (result.status === 'unconfirmed') process.exitCode = 1;
    recordDelivery(receipt, result, true);
    return result;
  } catch (error) { return failure(error, { receipt }); }
}

function promptFor(task: string) {
  // Pi trims whitespace before interpreting shell (!) and slash commands.
  return /^[!/-]/.test(task.trimStart()) ? 'Task: ' + task : task;
}

function failure(error: unknown, { pane, receipt }: { pane?: string; receipt?: string }) {
  process.exitCode = 1;
  const reason = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'invalid_request_or_response';
  if (error instanceof Error && 'pane' in error && typeof error.pane === 'string') pane = error.pane;
  const documented = ['not_wrapped', 'interactive_adapter_required', 'pi_parent_required', 'pi_session_required',
    'caller_changed', 'thinking_unsupported', 'invalid_thinking', 'draft_unsafe'];
  const detail = reason === 'draft_unsafe'
    ? `This executor has no draft-safe steering channel under ${host.name}; refusing to type into a focused or visited pane to avoid submitting or overwriting a user draft. Focus alone is not takeover.`
    : reason === 'not_wrapped'
      ? `Host "${host.name}" does not support this target or native host operation.`
      : undefined;
  const reference = documented.includes(reason) ? host.reference : undefined;
  return { status: 'unconfirmed', reason, ...(detail && { detail }), pane, receipt, reference };
}

const output = await main().catch(error => failure(error, {}));
if (output !== undefined) {
  // Correlate the foreground receipt with its metadata-only event. Never
  // put a task, answer or the original receipt into the wake inbox.
  for (const item of Array.isArray(output) ? output : [output]) {
    if (item?.status === 'submitted' && item.wake && item.receipt) {
      if (wakeMuted(item.receipt)) item.wake = false;
      else {
        item.wakeId = wakeId(item.receipt);
        const dir = process.env.PI_WAKE_LAUNCH;
        if (dir && ['run', 'batch', 'ask'].includes(process.argv[2])) {
          try { writeFileSync(join(dir, item.wakeId), '', { flag: 'wx' }); }
          catch { /* Optional live return. Never retry a submitted task. */ }
        }
      }
    }
  }
  const line = typeof output === 'string' ? output : JSON.stringify(output);
  process.stdout.on('error', () => { process.exitCode = 1; });
  process.stderr.on('error', () => {});
  const delivered = await new Promise<boolean>(resolve =>
    process.stdout.write(line + '\n', error => resolve(!error)));
  if (delivered) for (const [receipt, retain] of consumed) acknowledge(receipt, retain);
}
