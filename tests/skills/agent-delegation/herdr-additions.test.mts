// Messages added to a running task: shapes observed from real clients.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agy, claudeTurn, codex, opencode, steerMark, updates, type Turn } from '../../../skills/agent-delegation/scripts/transcripts.mts';

const id = 'bda37f0b-461e-4319-a291-cfb1245fb201', cwd = process.cwd();
const lines = (rows: object[]) => rows.map(r => JSON.stringify(r) + '\n').join('');

test('verify the actual messages, even if merged or replaced by equally long user input', () => {
  const sent = ['first', 'other'].map(steerMark);
  assert.equal(updates(['first\nother'], sent), false);
  assert.equal(updates(['user\nfirst\nother'], sent), true);
  assert.equal(updates(['first', 'user', 'other'], sent), true);
  for (const log of [['first', 'equal'], ['other', 'first'], ['first']])
    assert.throws(() => updates(log, sent), /steer_unconfirmed/);
});

test('steering tolerates client whitespace conversions, not missing or different messages', () => {
  const sent = [steerMark('review  x  \r\n\tcase\t2')];
  for (const width of [1, 2, 4, 8]) {
    const logged = 'review  x\n' + ' '.repeat(width) + 'case  2';
    assert.equal(updates([logged], sent), false);
    assert.equal(updates(['user\n' + logged], sent), true);
  }
  for (const log of [[], ['review  x\n    case  3'], ['review x\n    case  2'], ['review  x\n    case  2 instead']])
    assert.throws(() => updates(log, sent), /steer_unconfirmed/);
});

// One contract for every client: a message extends the task, an answer counts
// only when nothing came after it, and Esc leaves the task open.
function contract(name: string, read: (...rows: object[]) => Turn, rows: {
  more: object[]; interim: object[]; final: object[]; stop: object[];
}) {
  const { more, interim, final, stop } = rows;
  const got = (...groups: object[][]) => { const t = read(...groups.flat()); return [t.text, t.added]; };
  test(name + ': added messages extend the task until the last one is answered', () => {
    assert.throws(() => got(), /unanswered/);
    assert.deepEqual(got(final), ['final', []]);
    assert.throws(() => got(more), /unanswered/);
    assert.deepEqual(got(more, final), ['final', ['more']]);
    assert.throws(() => got(interim, more), /unanswered/);
    assert.deepEqual(got(interim, more, final), ['final', ['more']]);
    assert.throws(() => got(stop), /unanswered/);
    assert.deepEqual(got(stop, more, final), ['final', ['more']]);
  });
}

const say = (text: string, stop = 'end_turn') => ({ type: 'assistant', message: { id: text, role: 'assistant',
  stop_reason: stop, content: [{ type: 'text', text }] } });
const human = (content: string) => ({ type: 'user', origin: { kind: 'human' }, message: { content } });
const absorbed = (kind: string) => ({ type: 'attachment',
  attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind }, prompt: 'more' } });
const readClaude = (...rows: object[]) => claudeTurn(lines([human('task'), ...rows].map((r, i) => (
  { sessionId: id, cwd, uuid: String(i), parentUuid: i ? String(i - 1) : null, ...r }))), id, 'task');
const claudeRows = { interim: [say('interim')], final: [say('final')],
  stop: [say('part', 'tool_use'), { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }] };
test('Claude: a quote of an interruption marker is still input, even without origin', () => {
  for (const marker of ['[Request interrupted by user]', '[Request interrupted by user for tool use]']) {
    const block = { type: 'text', text: marker };
    const message = (content: unknown) => ({ type: 'user', message: { content } });
    assert.equal(readClaude(say('interim'), message([block]), say('last')).added.length, 0);
    for (const row of [human(marker), message('Explain ' + marker), message([block, {type:'text',text:'why?'}])]) {
      assert.throws(() => readClaude(say('interim'), row), /unanswered/);
      assert.ok(readClaude(say('interim'), row, say('last')).added.length > 0);
    }
  }
});
contract('Claude', readClaude, { ...claudeRows, more: [human('more')] });
contract('Claude, mid-step', readClaude, { ...claudeRows, more: [absorbed('human')] });
test('Claude: injected context is never the request, before or after the task', () => {
  const meta = { type: 'user', isMeta: true, message: { content: 'context' } };
  const read = (...rows: object[]) => claudeTurn(lines(rows.map((r, i) => (
    { sessionId: id, cwd, uuid: String(i), parentUuid: i ? String(i - 1) : null, ...r }))), id, 'task');
  assert.equal(read(meta, human('task'), meta, say('final')).added.length, 0);
  assert.throws(() => read(meta, human('other'), say('final')), /session_unconfirmed/);
});
test('Claude: a message from another agent is not user input', () => {
  // It can still set Claude working again after an answer.
  const peer = { type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { content: 'fyi' } };
  assert.throws(() => readClaude(say('interim'), peer, say('part', 'tool_use')), /unanswered/);
  assert.deepEqual([readClaude(say('interim'), peer, say('final')).text, readClaude(say('interim'), peer, say('final')).added], ['final', []]);
  assert.equal(readClaude(absorbed('peer'), say('final')).added.length, 0);
});

const event = (payload: object) => ({ type: 'event_msg', payload });
const open = (turn_id: string) => [event({ type: 'task_started', turn_id }), { type: 'turn_context', payload: { cwd, turn_id, model: 'm' } }];
const item = (turn_id: string, item: object) => event({ type: 'item_completed', thread_id: id, turn_id, item });
const user = (turn: string, text: string) => item(turn, { type: 'UserMessage', content: [{ type: 'text', text }] });
const answer = (turn: string, text: string) => [item(turn, { type: 'AgentMessage', phase: 'final_answer', content: [{ type: 'Text', text }] }),
  event({ type: 'task_complete', turn_id: turn, last_agent_message: text })];
const readCodex = (...rows: object[]) => codex(lines([
  { type: 'session_meta', payload: { id, cwd } }, ...open('a'), user('a', 'task'), ...rows]), id, 'task', 'm');
test('Codex: steering stays in the turn; a queued or later message opens another', () => {
  const aborted = event({ type: 'turn_aborted', turn_id: 'a', reason: 'interrupted' });
  const next = [...open('b'), user('b', 'more')];
  assert.throws(() => readCodex(user('a', 'more')), /unanswered/);
  assert.equal(readCodex(answer('a', 'interim')[0], user('a', 'more'), ...answer('a', 'final')).text, 'final');
  assert.throws(() => readCodex(...answer('a', 'interim'), ...next), /unanswered/);
  const { cursor, ...result } = readCodex(...answer('a', 'interim'), ...next, ...answer('b', 'final'));
  assert.deepEqual(result, { text: 'final', added: ['more'] });
  assert.equal(cursor?.after, 'b');
  assert.throws(() => readCodex(aborted), /unanswered/);
  assert.equal(readCodex(aborted, ...next, ...answer('b', 'final')).text, 'final');
});

test('Codex: a follow-up requires an intact prefix, a fresh turn and the same effort', () => {
  const raw = lines([{ type: 'session_meta', payload: { id, cwd } }, ...open('a'), user('a', 'task'), ...answer('a', 'old')]);
  const { cursor } = codex(raw, id, 'task');
  assert.equal(cursor?.model, 'm');
  const next = (t: string) => lines([...open(t), user(t, 'task'), ...answer(t, 'new')]);
  const resume = (text: string) => codex(text, id, 'task', 'm', cursor);
  assert.throws(() => resume(raw));
  assert.throws(() => resume(raw + next('a')), /session_unconfirmed/);
  assert.throws(() => resume(raw.replace('old', 'bad') + next('b')), /session_changed/);
  assert.throws(() => resume(raw + next('b').replace('"model"', '"effort":"high","model"')), /model_changed/);
  assert.equal(resume(raw + next('b')).text, 'new');
});

test('OpenCode: only an answer to the latest message counts; a recorded boundary excludes later talk', () => {
  const user = (name: string, text: string) => ({ info: { sessionID: id, id: name, role: 'user' },
    parts: [{ sessionID: id, messageID: name, type: 'text', text }] });
  const say = (name: string, parentID: string, text: string, error?: object) => ({ info: { sessionID: id, id: name, role: 'assistant',
    providerID: 'local', modelID: 'm', agent: 'build', parentID, time: { completed: 1 }, finish: 'stop', error }, parts: [{ sessionID: id, messageID: name, type: 'text', text }] });
  const read = (messages: object[], end?: number) =>
    opencode(JSON.stringify({ info: { id, directory: cwd }, messages: [user('u', 'task'), ...messages] }), id, 'task', undefined, end);
  const interim = say('a', 'u', 'interim'), more = user('v', 'more');
  assert.throws(() => read([interim, more]), /unanswered/);
  assert.throws(() => read([more, interim]), /unanswered/); // answers the earlier message
  const { cursor, ...result } = read([interim, more, say('b', 'v', 'final')]);
  assert.deepEqual(result, { text: 'final', added: ['more'], end: 4 });
  assert.equal(cursor.model, 'local/m');
  const resume = (first: object, tail: object[]) => opencode(JSON.stringify({ info: { id, directory: cwd },
    messages: [user('u', 'task'), first, more, say('b', 'v', 'final'), ...tail] }), id, 'more', 'local/m', undefined, cursor);
  assert.throws(() => resume(interim, []), /unanswered/);
  assert.throws(() => resume(say('a', 'u', 'edited'), []), /session_changed/);
  assert.throws(() => resume(interim, [user('w', 'more'), say('c', 'v', 'old')]), /session_unconfirmed/);
  assert.equal(resume(interim, [user('w', 'more'), say('c', 'w', 'new')]).text, 'new');
  assert.equal(read([interim, more, say('b', 'v', 'final')], 2).text, 'interim');
  const aborted = say('a', 'u', '', { name: 'MessageAbortedError', data: {} });
  assert.throws(() => read([aborted]), /unanswered/);
  assert.equal(read([aborted, more, say('b', 'v', 'final')]).text, 'final');
});

const input = (text: string) => ({ type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>' });
const plan = (content: string, status = 'DONE') => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', status, model: 'm', content });
contract('agy', (...rows) => agy(lines([input('task'), ...rows].map((r, step_index) => ({ ...r, step_index }))), 'task', 'm', id),
  { more: [input('more')], interim: [plan('interim')], final: [plan('final')], stop: [plan('', 'CANCELED')] });
