// Verify one delegated turn of an identified interactive session.
// Never select the newest session, search transcripts for prompts or read a terminal.
import { resolve, sep } from 'node:path';
import { digest } from './state.mts';
import { rejectApi, rejectOpenCode, TurnFailure, type Failure } from './failures.mts';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';

export function requireData(ok: unknown): asserts ok {
  if (!ok) throw new Error('session_unconfirmed');
}

export function bounded(path: string, limit = 64 * 1024 * 1024, maxBytes?: number) {
  requireData(realpathSync(path) === path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const a = fstatSync(fd);
    requireData(a.isFile() && a.size > 0);
    if (maxBytes !== undefined) {
      requireData(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= limit && a.size >= maxBytes);
    } else {
      requireData(a.size <= limit);
    }
    const length = maxBytes !== undefined ? maxBytes : a.size;
    const bytes = Buffer.alloc(length);
    requireData(readSync(fd, bytes, 0, bytes.length, 0) === bytes.length);
    const b = lstatSync(path);
    requireData(a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs);
    return new TextDecoder('utf8', { fatal: true }).decode(bytes);
  } finally { closeSync(fd); }
}

export function records(raw: string) {
  requireData(raw.endsWith('\n'));
  return raw.slice(0, -1).split('\n').map(line => JSON.parse(line));
}

function text(parts: { type: string; text?: string }[]) {
  requireData(Array.isArray(parts));
  const chunks = parts.filter(p => p.type === 'text' || p.type === 'Text');
  requireData(chunks.every(p => typeof p.text === 'string'));
  const result = chunks.map(p => p.text).join('');
  requireData(result.trim());
  return result;
}

type Task = string | { hash: string; length: number };

// One delivery is the task plus every message added in the same session.
export type Turn = { text: string; added: string[]; model?: string; after?: string | number | null };
const unanswered = () => Error('unanswered');

function typed(content: unknown) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(p => p.type === 'tool_result')) return '';
  return content.filter(p => p.type === 'text').map(p => p.text).join('');
}

// Normalize only steering evidence, never the request sent or the reply.
// Clients strip line endings and expand tabs to different widths. Only a
// whitespace run that contained a tab in the request may change width.
const steerLines = (s: string) => s.trim().split('\n').map(line => line.trimEnd());

export function steerMark(task: string) {
  const lines = steerLines(task);
  const parts = lines.join('\n').split(/([ \t]+)/);
  const tabs = parts.flatMap((part, i) => part.includes('\t') ? [i] : []);
  return { lines: lines.length, tabs, hash: steerHash(parts, tabs) };
}

function steerHash(parts: string[], tabs: number[]) {
  for (const i of tabs) if (parts[i]) parts[i] = '\t';
  return digest(parts.join(''));
}

// Queued messages can share a record. Require complete lines in dispatch order.
export function updates(added: string[], sent: ReturnType<typeof steerMark>[]) {
  let next = 0, user = false;
  for (const message of added) {
    const lines = steerLines(message);
    for (let i = 0; i < lines.length;) {
      const mark = sent[next];
      if (mark && i + mark.lines <= lines.length) {
        const text = lines.slice(i, i + mark.lines).join('\n').trimStart();
        if (steerHash(text.split(/([ \t]+)/), mark.tabs) === mark.hash) {
          next++;
          i += mark.lines;
          continue;
        }
      }
      if (lines[i++]) user = true;
    }
  }
  if (next !== sent.length) throw Error('steer_unconfirmed');
  return user;
}

function matches(input: string, expected: Task) {
  return typeof expected === 'string' ? input === expected :
    typeof input === 'string' && input.length === expected.length && digest(input) === expected.hash;
}

// The parent and reply readers must recognize the same tool-result siblings.
export function claudeLinks(previous: string | null = null) {
  const pendingTools = new Map<string, string>();
  const seen = new Set(previous ? [previous] : []);
  function append(r: { uuid: string; type: string; subtype?: string; parentUuid: string | null;
    logicalParentUuid?: string | null; sourceToolAssistantUUID?: string; message?: { content?: unknown } }) {
    requireData(typeof r.uuid === 'string' && r.uuid && !seen.has(r.uuid));
    seen.add(r.uuid);
    // Parallel results may be siblings: each references its own tool call
    // rather than the last JSONL row. Never accept an arbitrary branch.
    const results = r.type === 'user' && Array.isArray(r.message?.content)
      ? r.message.content.filter((p: { type: string }) => p.type === 'tool_result') : [];
    // Compaction restarts the chain from any earlier row of the same session.
    const compacted = r.type === 'system' && r.subtype === 'compact_boundary' &&
      r.parentUuid === null && typeof r.logicalParentUuid === 'string' && seen.has(r.logicalParentUuid);
    if (r.parentUuid !== previous && !compacted) {
      requireData(results.length && r.sourceToolAssistantUUID === r.parentUuid &&
        results.every((p: { tool_use_id: string }) => pendingTools.get(p.tool_use_id) === r.parentUuid));
    }
    for (const p of results) {
      if (r.sourceToolAssistantUUID !== undefined) requireData(pendingTools.get(p.tool_use_id) === r.sourceToolAssistantUUID);
      requireData(pendingTools.delete(p.tool_use_id));
    }
    previous = r.uuid;
    if (r.type === 'assistant' && Array.isArray(r.message?.content)) {
      for (const p of r.message.content) if (p.type === 'tool_use') {
        requireData(typeof p.id === 'string' && p.id && !pendingTools.has(p.id));
        pendingTools.set(p.id, r.uuid);
      }
    }
  }
  return { append, settled: () => !pendingTools.size, tail: () => previous };
}

// A cursor binds an exact log prefix to the native parent of the next turn.
// Keep only metadata, never copies of prompts or answers.
export type Cursor = { bytes: number; hash: string; after: string | number; model: string; effort?: string; agent?: string };

export function turnSuffix(raw: string, cursor: Cursor) {
  const data = Buffer.from(raw);
  if (!Number.isSafeInteger(cursor.bytes) || cursor.bytes < 1 || data[cursor.bytes - 1] !== 10 ||
      digest(data.subarray(0, cursor.bytes).toString()) !== cursor.hash) throw Error('session_changed');
  return data.subarray(cursor.bytes).toString();
}

export type ClaudeTurnResult = Turn & { hasTurnDuration: boolean; backgroundPending: boolean };
export type ClaudeTurnOptions = { cwd?: string; previous?: string; requireTurnDuration?: boolean; allowBackgroundPending?: boolean };

function taskNotificationId(content: unknown): string | undefined {
  const raw = typeof content === 'string' ? content :
    Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string'
      ? content[0].text : undefined;
  if (!raw) return undefined;
  // Require the notification envelope rather than matching an incidental snippet.
  const trimmed = raw.trim();
  if (!trimmed.startsWith('<task-notification>') || !trimmed.endsWith('</task-notification>')) return undefined;
  const id = trimmed.match(/^<task-notification>\s*<task-id>([^<\s]+)<\/task-id>/)?.[1];
  const status = trimmed.match(/<status>([^<]*)<\/status>/)?.[1];
  if (status !== undefined && !['completed', 'failed', 'killed', 'stopped', 'cancelled'].includes(status)) return undefined;
  return id;
}

function attachmentNotificationId(r: { attachment?: { type?: string; prompt?: unknown; content?: unknown } }): string | undefined {
  if (r.attachment?.type !== 'queued_command') return undefined;
  return taskNotificationId(r.attachment.prompt ?? r.attachment.content);
}

function extractBackgroundTaskId(toolResult: unknown, bodyContent: unknown): string | undefined {
  if (toolResult && typeof toolResult === 'object') {
    const obj = toolResult as Record<string, unknown>;
    if (typeof obj.backgroundTaskId === 'string' && obj.backgroundTaskId) return obj.backgroundTaskId;
    if (typeof obj.agentId === 'string' && obj.agentId) return obj.agentId;
  }
  const content = typeof bodyContent === 'string' ? bodyContent :
    Array.isArray(bodyContent) ? bodyContent.map((c: { text?: string }) => c.text ?? '').join('') : '';
  return content.match(/running in background with ID:\s*([A-Za-z0-9_-]+)/i)?.[1]
    ?? content.match(/(?:agentId|task[_-]?id|background task id)["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i)?.[1];
}

export function claudeTurn(raw: string, id: string, task: Task, options: ClaudeTurnOptions = {}): ClaudeTurnResult {
  let started = false;
  const links = claudeLinks(options.previous);
  let model: string | undefined;
  let finalId: string | undefined;
  let hasTurnDuration = false;
  let backgroundAgentCount = 0;
  let sawBgLaunchWithoutId = false;
  const bgToolIds = new Set<string>();
  const pendingTaskStopIds = new Map<string, string>();
  const bgTaskIds = new Set<string>();
  let resumed = false;
  const added: string[] = [];
  // More work follows, so any answer so far was interim.
  function reopen() {
    parts.length = 0;
    finalId = undefined;
    hasTurnDuration = false;
  }
  function finishTask(id: string) {
    if (!bgTaskIds.delete(id)) return false;
    if (backgroundAgentCount > 0) backgroundAgentCount--;
    return true;
  }
  const parts: { type: string; text: string }[] = [];
  const rows = records(raw);
  for (const [index, r] of rows.entries()) {
    if (!['user', 'assistant', 'attachment', 'progress', 'system'].includes(r.type)) continue;
    if (!r.uuid && r.type !== 'user' && r.type !== 'assistant') continue;
    // Claude records the shell's current directory after each tool call.
    // Bind the first request to the exact project and allow later cd within it.
    const root = options.cwd ?? process.cwd();
    requireData(r.sessionId === id && !r.isSidechain && (r.cwd === root ||
      started && typeof r.cwd === 'string' && resolve(r.cwd) === r.cwd && r.cwd.startsWith(root + sep)));
    links.append(r);
    if (r.isApiErrorMessage) {
      requireData(started && r.type === 'assistant' && r.message?.role === 'assistant' &&
        r.isApiErrorMessage === true && r.apiErrorIsTransient !== true &&
        !parts.length && links.settled() && !bgTaskIds.size && !sawBgLaunchWithoutId && !backgroundAgentCount &&
        !rows.slice(index + 1).some(next => next.type === 'user' || next.type === 'assistant'));
      rejectApi(r.apiErrorStatus, [r.apiErrorType, r.error]);
    }
    if (r.type === 'system') {
      if (r.subtype === 'turn_duration') {
        // Real Claude Code omits pendingBackgroundAgentCount when it returns to 0.
        backgroundAgentCount =
          typeof r.pendingBackgroundAgentCount === 'number' && Number.isSafeInteger(r.pendingBackgroundAgentCount) && r.pendingBackgroundAgentCount >= 0
            ? r.pendingBackgroundAgentCount : 0;
        if (parts.length) hasTurnDuration = true;
      }
      continue;
    }
    // Consume each launch only once. A count isn't an identity: an unrelated
    // notification must never advance the transcript to a different answer.
    // Older logs omit origin. Never interpret a known human's pasted XML as a task event.
    const automatic = r.type === 'user' && r.origin?.kind === 'task-notification';
    const notification = r.type === 'attachment' ? attachmentNotificationId(r)
      : r.type === 'user' && (!r.origin || automatic) ? taskNotificationId(r.message.content) : undefined;
    if (started && notification && finishTask(notification)) {
      reopen();
      resumed = true;
      continue;
    }
    // Claude can hand a queued message to the model in the middle of a step.
    if (started && r.attachment?.type === 'queued_command' && r.attachment.origin?.kind === 'human') {
      added.push(typed(r.attachment.prompt));
      reopen();
    }
    if (r.type === 'attachment' || automatic) continue;
    if (r.type === 'user') {
      const body = r.message.content;
      if (typeof r.pendingBackgroundAgentCount === 'number' && Number.isSafeInteger(r.pendingBackgroundAgentCount) && r.pendingBackgroundAgentCount >= 0) {
        backgroundAgentCount = r.pendingBackgroundAgentCount;
      }
      // Injected context and compaction summaries are not requests.
      if (r.isMeta === true || r.isCompactSummary === true) continue;
      if (started && typed(body)) {
        // Esc leaves a marker without an origin. It asks for nothing.
        if (!r.origin && Array.isArray(body) && body.length === 1 && body[0]?.type === 'text' &&
            (body[0].text === '[Request interrupted by user]' || body[0].text === '[Request interrupted by user for tool use]')) continue;
        added.push(typed(body));
        reopen();
        continue;
      }
      if (!started) {
        requireData(matches(Array.isArray(body) && body.length === 1 ? text(body) : body, task));
        started = true;
      } else {
        requireData(!parts.length && Array.isArray(body) && body.every(p => p.type === 'tool_result'));
        const toolUseAsync = !!(r.toolUseResult && typeof r.toolUseResult === 'object' && (r.toolUseResult.isAsync === true || typeof r.toolUseResult.backgroundTaskId === 'string'));
        for (const p of body) {
          if (pendingTaskStopIds.has(p.tool_use_id)) {
            const stopId = pendingTaskStopIds.get(p.tool_use_id)!;
            pendingTaskStopIds.delete(p.tool_use_id);
            if (p.is_error !== true) finishTask(stopId);
            continue;
          }
          if (p.is_error === true) continue;
          if (bgToolIds.has(p.tool_use_id) || toolUseAsync) {
            const tid = extractBackgroundTaskId(r.toolUseResult, p.content);
            if (tid) {
              bgTaskIds.add(tid);
            } else {
              sawBgLaunchWithoutId = true;
            }
          }
        }
      }
    } else if (r.type === 'assistant') {
      const { role, id: messageId, content, stop_reason } = r.message;
      requireData(started && role === 'assistant');
      if (Array.isArray(content)) {
        for (const p of content) {
          if (p.type === 'tool_use' && p.name === 'TaskStop' && typeof p.id === 'string' && typeof p.input?.task_id === 'string') {
            pendingTaskStopIds.set(p.id, p.input.task_id);
          }
          const isBg = p.input?.run_in_background === true || p.input?.run_in_background === 'true';
          if (p.type === 'tool_use' && isBg && typeof p.id === 'string') {
            bgToolIds.add(p.id);
          }
        }
      }
      // Claude may persist thinking and text as distinct rows of one message.
      // A different message means it went on working after an interim answer.
      if (parts.length && (!finalId || messageId !== finalId)) reopen();
      if (stop_reason !== 'end_turn') {
        requireData(!stop_reason || stop_reason === 'tool_use');
        continue;
      }
      requireData(links.settled());
      requireData(Array.isArray(content) && content.length &&
        content.every(p => ['thinking', 'redacted_thinking', 'text'].includes(p.type)));
      finalId = messageId;
      model = r.message.model;
      parts.push(...content);
      // A subsequent chunk invalidates any earlier turn_duration marker.
      hasTurnDuration = false;
    }
  }
  const backgroundPending = backgroundAgentCount > 0 || bgTaskIds.size > 0 || sawBgLaunchWithoutId;
  if (options.allowBackgroundPending && !parts.length && (backgroundPending || resumed)) throw Error('background_pending');
  if (started && !parts.length) throw unanswered();
  if (options.requireTurnDuration) requireData(hasTurnDuration);
  if (backgroundPending && !options.allowBackgroundPending) throw new Error('session_unconfirmed');
  return { text: text(parts), added, hasTurnDuration, backgroundPending, model, after: links.tail() };
}

export function claude(raw: string, id: string, task: Task) {
  return claudeTurn(raw, id, task).text;
}

export function codex(raw: string, id: string, task: Task, model?: string, start?: Cursor, cwd = process.cwd()): Turn & { cursor?: Cursor } {
  const rows = records(start ? turnSuffix(raw, start) : raw);
  if (!start) {
    const meta = rows.shift();
    requireData(meta.type === 'session_meta' && meta.payload.id === id && meta.payload.cwd === cwd);
  }
  let completed = '';
  let actual: string | undefined, effort: string | undefined;
  let turn = '', context = false, result = '', answer = '', started = false;
  const added: string[] = [];
  for (const { type, payload: p } of rows) {
    if (type === 'turn_context') {
      requireData(turn && p.turn_id === turn && p.cwd === cwd && (!model || p.model === model));
      actual = p.model;
      effort = p.effort ?? undefined;
      if (start && (actual !== start.model || effort !== start.effort)) throw Error('model_changed');
      context = true;
    }
    requireData(type !== 'session_meta');
    if (type !== 'event_msg') continue;
    if (p.type === 'turn_aborted' && p.reason === 'interrupted') {
      turn = result = '';
      context = false;
      continue;
    }
    requireData(!['error', 'turn_aborted', 'task_aborted'].includes(p.type));
    if (p.type === 'task_started') {
      requireData(!turn && typeof p.turn_id === 'string' && p.turn_id);
      requireData(p.turn_id !== start?.after);
      turn = p.turn_id;
    } else if (p.type === 'item_completed') {
      requireData(turn && p.thread_id === id && p.turn_id === turn);
      if (p.item.type === 'UserMessage') {
        const body = text(p.item.content);
        if (started) added.push(body);
        else requireData(p.item.content.length === 1 && matches(body, task));
        started = true;
        result = answer = '';
      } else if (p.item.type === 'AgentMessage' && p.item.phase === 'final_answer') {
        requireData(started);
        result = text(p.item.content);
      }
    } else if (p.type === 'task_complete') {
      requireData(context && started && p.turn_id === turn);
      if (p.error) {
        requireData(!result && p.last_agent_message == null && rows.at(-1).payload === p);
        const info = p.error.codex_error_info;
        rejectApi(info?.http_connection_failed?.http_status_code, [info]);
      }
      requireData(result && p.last_agent_message === result);
      answer = result;
      completed = turn;
      turn = result = '';
      context = false;
    }
  }
  requireData(started);
  if (!answer || turn) throw unanswered();
  const cursor = actual ? { bytes: Buffer.byteLength(raw), hash: digest(raw), after: completed, model: actual, effort } : undefined;
  return { text: answer, added, cursor };
}

// OpenCode stores sessions in SQLite. Pin the ordered messages, not mutable
// session metadata (title, last access time) or the export's formatting.
export function openMessages(raw: string, id: string, start?: Cursor, end?: number, cwd = process.cwd()) {
  const { info, messages } = JSON.parse(raw);
  requireData(info.id === id && info.directory === cwd && Array.isArray(messages));
  const all = messages.slice(0, end);
  const offset = start?.after ?? 0;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > all.length ||
      (start && digest(JSON.stringify(all.slice(0, offset))) !== start.hash)) throw Error('session_changed');
  return { all, messages: all.slice(offset) };
}

export function opencode(raw: string, id: string, task: Task, model?: string, end?: number, start?: Cursor, cwd = process.cwd()):
    Turn & { end: number; cursor: Cursor } {
  const { all, messages } = openMessages(raw, id, start, end, cwd);
  if (!messages.length) throw unanswered();
  const users = new Set<string>();
  let latest = '', answer = '', effort: string | undefined;
  const added: string[] = [];
  for (const [index, { info: m, parts }] of messages.entries()) {
    requireData(m.sessionID === id && m.id &&
      Array.isArray(parts) && parts.every(p => p.sessionID === id && p.messageID === m.id));
    answer = '';
    if (m.role === 'user') {
      requireData(!m.error);
      if (!index) {
        requireData(parts.length === 1 && matches(text(parts), task));
        if (model && m.model) requireData(m.model.providerID + '/' + m.model.modelID === model);
      } else added.push(typed(parts.filter(p => !p.synthetic)));
      effort = m.variant ?? m.model?.variant;
      users.add(latest = m.id);
      continue;
    }
    requireData(index && m.role === 'assistant' && users.has(m.parentID) &&
      (!model || m.providerID + '/' + m.modelID === model));
    if (!m.time?.completed || m.error?.name === 'MessageAbortedError') continue;
    if (m.error) {
      requireData(index === messages.length - 1 && Number.isSafeInteger(m.time.completed));
      rejectOpenCode(m.error, m.time.completed);
    }
    requireData(['stop', 'tool-calls'].includes(m.finish));
    if (m.finish === 'stop' && m.parentID === latest) answer = text(parts);
  }
  if (!answer) throw unanswered();
  const last = messages.at(-1).info;
  const actual = last.providerID + '/' + last.modelID;
  effort = last.variant ?? effort;
  if (start && (actual !== start.model || effort !== start.effort || last.agent !== start.agent)) throw Error('model_changed');
  return { text: answer, added, end: all.length, cursor: {
    bytes: 0, hash: digest(JSON.stringify(all)), after: all.length, model: actual, agent: last.agent, effort,
  } };
}

function agyRequest(step: { status: string; source: string; content: string }) {
  requireData(step.status === 'DONE' && step.source === 'USER_EXPLICIT' && typeof step.content === 'string');
  // agy 1.6 wraps the literal request before adding clock and model metadata.
  const prefix = '<USER_REQUEST>\n', suffix = '\n</USER_REQUEST>';
  const end = step.content.lastIndexOf(suffix);
  requireData(step.content.startsWith(prefix) && end >= prefix.length);
  const rest = step.content.slice(end + suffix.length);
  requireData(!rest || rest.startsWith('\n<ADDITIONAL_METADATA>\n'));
  return step.content.slice(prefix.length, end);
}

export function agy(raw: string, task: Task, model: string | undefined, session: string, previous?: number,
  refusal?: () => Failure | undefined): Turn {
  const all = records(raw);
  if (previous !== undefined) requireData(all[0]?.step_index > previous);
  requireData(all.every((step, i) => Number.isSafeInteger(step.step_index) &&
    (!i || step.step_index >= all[i - 1].step_index)));
  const first = all.findIndex(s => s.type === 'USER_INPUT');
  const input = all[first];
  requireData(input && matches(agyRequest(input), task));
  if (all.at(-1) === input && refusal) {
    const failure = refusal();
    if (failure) throw new TurnFailure(failure);
  }
  // Agy leaves RUNNING steps in the append-only log. Even a DONE planner
  // response may be interim. Only the matching system sender can finish a task.
  const pending = new Set<string>();
  let resumed = false;
  const added: string[] = [];
  for (const step of all.slice(first + 1)) {
    if (step.type === 'USER_INPUT') added.push(agyRequest(step));
    else if (step.status === 'RUNNING') {
      const id = session + '/task-' + step.step_index;
      if (step.source !== 'MODEL' || step.type !== 'GENERIC' ||
          !step.content?.split('\n').includes('Tool is running as a background task with task id: ' + id))
        throw Error('background_pending');
      pending.add(id);
    } else if (pending.size && step.source === 'SYSTEM' && step.type === 'SYSTEM_MESSAGE' && step.status === 'DONE') {
      const header = step.content?.split('\n<SYSTEM_MESSAGE>\n', 2)[1]?.split('\n', 1)[0];
      const sender = header?.match(/^\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=Task id "\1" (?:finished|was canceled) with result:$/)?.[1];
      if (sender && pending.delete(sender)) resumed = true;
    }
  }
  const last = all.at(-1);
  if (pending.size || (resumed && last.type !== 'PLANNER_RESPONSE' && last.type !== 'USER_INPUT')) throw Error('background_pending');
  if (last.type !== 'PLANNER_RESPONSE' || last.source !== 'MODEL' || last.status !== 'DONE' ||
      last.step_index <= input.step_index || (last.tool_calls ?? []).length !== 0 || !last.content?.trim()) throw unanswered();
  requireData(!model || last.model === model);
  return { text: last.content, added, model: last.model, after: last.step_index };
}
