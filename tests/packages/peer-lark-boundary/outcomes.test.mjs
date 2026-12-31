import assert from "node:assert/strict";
import test from "node:test";
import { ask, boundary, last } from "./boundary.mjs";

test("two sends go to their named destinations without opening a return route", async t => {
  const h = await boundary(t, {script:[ask("One"), ask("Two", {name:"third"}), "Sent"],
    reviewer:["First"], third:["Second"]});
  await h.input("Contact both");
  await h.c.receive(); await h.b.receive(); await h.poll();
  assert.equal(last(h.b.calls[0]).text, "One");
  assert.equal(last(h.c.calls[0]).text, "Two");
  assert.deepEqual(h.chat, ["Sent"]);
  assert.equal(h.grants(), 0);
});
