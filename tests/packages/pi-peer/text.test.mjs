import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { lab } from "./lab.mjs";

const tool = client => client.session.extensionRunner.getToolDefinition("peer");
const run = async (client, args) => (await tool(client).execute(randomUUID(), args)).content[0].text;
const result = async (client, id) => JSON.parse(await run(client, { op: "result", id }));
const received = ctx => JSON.parse(ctx.messages.findLast(m => m.role === "user").content[0].text.split("\n")[1]);
const sample = " \t\n  原文🐣\tvery  exact\n\n\t  indented\n \t";
const sized = n => sample.padEnd(n - 1, " ") + "\t";

for (const [op, explicit] of [["ask", true], ["tell", false]]) {
  test(op + ": exact input and " + (explicit ? "explicit" : "automatic") + " reply at both limits", async t => {
    const client = await lab(t);
    const answers = [sized(63_999), sized(64_000)];
    const a = await client("sender", ["noted", "noted"]);
    const b = await client("reader", answers.flatMap(text => explicit
      ? [ctx => reply(call("peer", { op: "reply", id: received(ctx).replyTo, text }), { stopReason: "toolUse" }), "private"]
      : [() => reply([{ type: "text", text: sample }, { type: "text", text: text.slice(sample.length) }])]));
    for (const [i, answer] of answers.entries()) {
      const text = sized(3999 + i);
      const id = (await run(a, { op, name: "reader", text })).split(" ")[0];
      await b.receive();
      assert.equal(received(b.calls.at(-1)).text, text);
      assert.equal((await result(a, id)).answer, answer);
      await a.receive();
      const row = received(a.calls.at(-1));
      assert.equal(row.question, text);
      assert.equal(row.text, answer);
    }
  });
}

const invalid = [
  ["", /blank|empty|whitespace/i], [" \t\n\u3000 ", /blank|empty|whitespace/i],
  ["private\x1b[2J", /control|escape/i], ["private\u009b", /control/i],
  ["\rprivate", /carriage|\bCR\b/i], ["private\r\n", /carriage|\bCR\b/i],
  ["private\u202e", /bidi|direction/i], ["\u2067private", /bidi|direction/i],
  ["private\ud800", /surrogate|unicode/i], ["\udfffprivate", /surrogate|unicode/i],
];

test("invalid text never becomes a request or reply; the automatic warning retains the reason only", async t => {
  const client = await lab(t);
  const answers = [...invalid, [sized(64_001), /64,?000/]];
  const a = await client("sender", answers.map(() => "noted"));
  const b = await client("reader", answers.map(([text]) => text));
  for (const op of ["ask", "tell"]) {
    for (const [text, reason] of [...invalid, [sized(4001), /4,?000/]]) {
      await assert.rejects(run(a, { op, name: "reader", text }), reason);
    }
  }
  await b.receive();
  assert.equal(b.calls.length, 0);
  for (const [text, reason] of answers) {
    const id = (await run(a, { op: "ask", name: "reader", text: "check" })).split(" ")[0];
    const before = b.warnings.length;
    await b.receive();
    await assert.rejects(run(b, { op: "reply", id, text }), reason);
    const status = await result(a, id);
    assert.equal(status.answer, null);
    if (!text.trim()) {
      // Ending a turn without final text is not a failed transmission.
      assert.equal(b.warnings.length, before);
      const count = a.calls.length;
      await a.receive();
      assert.equal(a.calls.length, count);
      await run(b, { op: "reply", id, text: "later" });
      await a.receive();
      assert.equal(received(a.calls.at(-1)).text, "later");
      continue;
    }
    assert.ok(b.warnings.length > before);
    assert.match(b.notice(), reason);
    assert.doesNotMatch(b.warnings.slice(before).join(""), /private|原文/);
    assert.equal(status.state, "interrupted");
    await a.receive();
    assert.equal(received(a.calls.at(-1)).kind, "interrupted");
    assert.doesNotMatch(JSON.stringify(a.calls.at(-1)), /private|原文/);
  }
});

test("render indentation without passing terminal or direction controls from transcripts to the TUI", async t => {
  const client = await lab(t);
  const a = await client("sender", []);
  const incoming = a.session.extensionRunner.getMessageRenderer("peer");
  const theme = { fg: (_, s) => s, bold: s => s };
  const unsafe = "\x1b[2J\r\u0007\u009b\u202e\udfff";
  const render = view => {
    const lines = view.render(100).map(line => line.trimEnd());
    assert.doesNotMatch(lines.join("\n"), /(?!\n)[\p{Cc}\p{Cs}\p{Bidi_Control}]/u);
    return lines;
  };
  for (const expanded of [false, true]) {
    for (const text of [sample, unsafe]) {
      const args = { op: "ask", name: "reader", text };
      const options = { args, state: {}, outputPad: 0, expanded };
      const row = JSON.stringify({ from: "sender", kind: "ask", text });
      const received = render(incoming({ content: "[peer] input\n" + row }, options, theme));
      render(incoming({ content: unsafe }, options, theme));
      const header = tool(a).renderCall(args, theme, options);
      const sent = render(tool(a).renderResult({ details: { to: "reader" }, content: [{ type: "text", text }] },
        options, theme, options));
      render(header);
      if (!expanded && text === sample) {
        assert.deepEqual(received.slice(1), sent);
        assert.equal(sent[0], "");
        assert.match(sent[1], /^  原文🐣 +very  exact$/);
        assert.match(sent[3], /^ {3,}indented$/);
        assert.equal(sent[4], "");
      }
    }
  }
});
