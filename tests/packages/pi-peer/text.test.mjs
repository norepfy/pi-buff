import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { lab } from "./lab.mjs";

const tool = client => client.session.extensionRunner.getToolDefinition("peer");
const run = async (client, args) => (await tool(client).execute(randomUUID(), args)).content[0].text;
const sample = " \t\n  原文🐣\tvery  exact\n\n\t  indented\n \t";
const sized = n => sample.padEnd(n - 1, " ") + "\t";

test("named messages preserve the exact body up to the limit", async t => {
  const client = await lab(t);
  const a = await client("sender", []);
  const b = await client("reader", ["noted","noted"]);
  for (const size of [3999,4000]) {
    const text = sized(size);
    await run(a, {op:"send",name:"reader",text});
    await b.receive();
    const sent = b.calls.at(-1).messages.at(-1);
    assert.equal(sent.role,"user");
    assert.equal(sent.content[0].text.split("\n").slice(1).join("\n"), text);
  }
});

const invalid = [
  ["", /blank|empty|whitespace/i], [" \t\n\u3000 ", /blank|empty|whitespace/i],
  ["private\x1b[2J", /control|escape/i], ["private\u009b", /control/i],
  ["\rprivate", /carriage|\bCR\b/i], ["private\r\n", /carriage|\bCR\b/i],
  ["private\u202e", /bidi|direction/i], ["\u2067private", /bidi|direction/i],
  ["private\ud800", /surrogate|unicode/i], ["\udfffprivate", /surrogate|unicode/i],
];

test("invalid text never reaches the recipient", async t => {
  const client = await lab(t);
  const a = await client("sender", []);
  const b = await client("reader", []);
  for (const [text, reason] of [...invalid, [sized(4001), /4,?000/]]) {
    await assert.rejects(run(a, { op: "send", name: "reader", text }), reason);
  }
  await b.receive();
  assert.equal(b.calls.length, 0);
});
