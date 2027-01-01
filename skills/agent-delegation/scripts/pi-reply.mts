// A receipt identifies one appended Pi turn. Never open history to hunt for a matching answer.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const maxRecord = 16 * 1024 * 1024;
const maxReply = 8 * 1024 * 1024;
const metadata = new Set(['usage', 'model_change', 'thinking_level_change', 'custom', 'session_info', 'label', 'compaction']);
// Interactive Pi trims the submitted input. Never normalize internal whitespace or the answer.
export const promptHash = (text: string) => createHash('sha256').update(text.trim()).digest('hex').slice(0, 24);

// Only a terminal failure validated against the entire turn permits cleanup without proof.
export class PiReplyError extends Error {
  readonly failedEnd?: number;
  constructor(reason: string, failedEnd?: number) {
    super(reason);
    this.failedEnd = failedEnd;
  }
}

function requireTurn(ok: unknown): asserts ok {
  if (!ok) throw new Error('pi_turn_unconfirmed');
}

export function piSize(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  requireTurn(!file || file.isFile());
  return file?.size ?? 0;
}

export function piAnchor(path: string, prompt: string, expectedSize?: number): string {
  const size = piSize(path);
  requireTurn(expectedSize === undefined || expectedSize === size);
  return `p${size}-${promptHash(prompt)}`;
}

export function piPath(session: { kind: string; source: string; value: string }, expected: string | undefined): string {
  const path = session.value;
  if (session.kind !== 'path' || !expected || session.source !== expected || !isAbsolute(path) || !path.endsWith('.jsonl')) {
    throw new Error('pi_session_required');
  }
  return path;
}

function matches(content: unknown, expected: string) {
  const text = typeof content === 'string' ? content :
    Array.isArray(content) && content.length === 1 && content[0].type === 'text' && content[0].text;
  return typeof text === 'string' && promptHash(text) === expected;
}

// Pin the end before reading. Bound each JSON record, not the sum of all
// images and tool results. Never read through into the next request.
function* records(fd: number, start: number, end: number) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: Buffer[] = [], bytes = 0;
  while (start < end) {
    const chunk = Buffer.allocUnsafe(Math.min(65536, end - start));
    const count = readSync(fd, chunk, 0, chunk.length, start);
    requireTurn(count > 0);
    start += count;
    for (let pos = 0; pos < count;) {
      const nl = chunk.subarray(0, count).indexOf(10, pos);
      const part = chunk.subarray(pos, nl < 0 ? count : nl);
      bytes += part.length;
      if (bytes > maxRecord) throw new PiReplyError('pi_record_too_large');
      if (nl < 0) {
        parts.push(part);
        break;
      }
      const line = parts.length ? Buffer.concat([...parts, part], bytes) : part;
      parts = [];
      bytes = 0;
      yield JSON.parse(decoder.decode(line));
      pos = nl + 1;
    }
  }
  requireTurn(bytes === 0);
}

function snapshot(path: string, anchor: string, limit?: number) {
  const [start, expected] = anchor.slice(1).split('-');
  const offset = Number(start);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    const end = limit ?? before.size;
    requireTurn(before.isFile() && Number.isSafeInteger(offset) && offset >= 0 && end >= offset && before.size >= end);
    if (offset > 0) {
      const boundary = Buffer.alloc(1);
      requireTurn(readSync(fd, boundary, 0, 1, offset - 1) === 1 && boundary[0] === 10);
    }
    return {
      fd, expected, end, rows: records(fd, offset, end),
      verify() {
        const after = lstatSync(path);
        requireTurn(after.dev === before.dev && after.ino === before.ino && after.size === before.size &&
          after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs);
      },
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// Pin a boundary for explicit close only. Matching the prompt does not prove failure.
export async function failedTurnEnd(path: string, anchor: string, requirePrompt = false) {
  if (!requirePrompt && anchor.startsWith('p0-') && !lstatSync(path, { throwIfNoEntry: false })) return 0;
  const turn = snapshot(path, anchor);
  try {
    let started = false;
    for (const { message } of turn.rows) {
      if (message?.role !== 'user') continue;
      requireTurn(started || matches(message.content, turn.expected));
      started = true;
    }
    requireTurn(started || !requirePrompt);
    turn.verify();
    return turn.end;
  } finally { closeSync(turn.fd); }
}

function answer(rows: Iterable<any>, expected: string, model?: string) {
  const inputs: string[] = [];
  let started = false, previous: string | undefined;
  let result: string | { failure: string } | undefined;
  let retry: string | undefined;
  for (const row of rows) {
    const { type, id, parentId, message, targetId, replacement } = row;
    if (!started && type === 'session') continue;
    requireTurn(typeof id === 'string' && id && (!started || (parentId === previous && id !== previous)));
    previous = id;
    // Input from the user or the dispatcher adds to the task, even after a
    // provisional stop or Esc. Only a later complete answer counts.
    if (started && type === 'message' && message.role === 'user') {
      const content: string | { type: string; text?: string }[] = message.content;
      inputs.push(typeof content === 'string' ? content : content.filter(p => p.type === 'text').map(p => p.text).join(''));
      result = retry = undefined;
      continue;
    }
    // Pi removes a failed attempt before retrying. Only that exact tombstone
    // can clear the error; never accept arbitrary edits to the conversation.
    if (retry) {
      requireTurn(type === 'context_edit' && targetId === retry && replacement === null);
      retry = undefined;
      continue;
    }
    if (metadata.has(type)) continue;
    // Extension input can extend a turn, but cannot prove a steer or user intervention.
    if (started && type === 'custom_message') {
      result = undefined;
      continue;
    }
    requireTurn(type === 'message');
    const { role, content, stopReason } = message;
    requireTurn(result === undefined);
    if (!started && role === 'system') continue;
    if (!started) {
      requireTurn(role === 'user');
      requireTurn(matches(content, expected));
      started = true;
      continue;
    }
    if (role === 'toolResult') continue;
    if (role === 'system' && content === '' &&
      (Array.isArray(message.toolsAdded) || Array.isArray(message.toolsRemoved))) continue;
    requireTurn(role === 'assistant');
    if (model) requireTurn(message.provider + '/' + message.model === model);
    if (stopReason === 'toolUse') continue;
    if (stopReason === 'error') {
      retry = id;
      continue;
    }
    if (stopReason === 'aborted') {
      result = { failure: 'pi_turn_aborted' };
      continue;
    }
    if (stopReason === 'length') throw new PiReplyError('pi_turn_truncated');
    requireTurn(stopReason === 'stop' && Array.isArray(content));
    requireTurn(content.every(p => p.type === 'thinking' || (p.type === 'text' && typeof p.text === 'string')));
    result = content.filter(p => p.type === 'text').map(p => p.text).join('');
    if (Buffer.byteLength(result) > maxReply) throw new PiReplyError('pi_reply_too_large');
  }
  if (retry) return { failure: 'pi_turn_error' };
  if (typeof result === 'object') return result;
  requireTurn(result && result.trim());
  return { text: result, inputs };
}

// Pass a recorded `end` to read the delivered reply again, not later conversation.
export async function piReply(path: string, anchor: string, model?: string, end?: number) {
  const turn = snapshot(path, anchor, end);
  try {
    const result = answer(turn.rows, turn.expected, model);
    turn.verify();
    if ('failure' in result) throw new PiReplyError(result.failure, turn.end);
    return { ...result, end: turn.end };
  } finally { closeSync(turn.fd); }
}
