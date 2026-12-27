import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

// Observe the actual request boundary, not just the stored checkpoint.
async function setup(t, extensions = [goal], snapshot) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-goal-context-"));
  const manager = SessionManager.inMemory(cwd, undefined, structuredClone(snapshot));
  const fake = createFauxCore({});
  const requests = [];
  fake.setResponses(Array.from({ length: 10 }, () => (context, options) => {
    requests.push({ body: JSON.stringify(context.messages), aborted: options.signal.aborted });
    return reply("waiting for input");
  }));
  const session = await open(cwd, [], extensions, { manager, fake });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(fake.state.callCount, requests.length, "unexpected extra requests");
  });
  async function send(text) {
    const before = requests.length;
    session.refreshContext();
    await session.prompt(text);
    await session.waitForIdle();
    const request = requests[before]?.body;
    if (!text.startsWith("/")) {
      const last = JSON.parse(request).at(-1);
      assert.equal(last.role, "user");
      assert.equal(last.content[0].text, text, "ordinary input must not start goal mode");
    }
    return request;
  }
  const user = content => manager.appendMessage({ role: "user", content, timestamp: Date.now() });
  const start = () => manager.getBranch().findLast(e => e.type === "custom_message" && e.details?.history?.kind === "objective").id;
  return { manager, session, requests, send, user, start };
}

for (const [order, extensions] of [["goal first", [goal, compact]], ["compact first", [compact, goal]]]) {
  test(`edited instructions stay edited after real compaction and reload (${order})`, async t => {
    const { manager, session, send, user, start } = await setup(t, extensions);
    await send("/goal initial theme");
    const objective = start();
    const a = user("use amber");
    const b = user("hidden note");
    manager.appendMessage(reply("layout report ".repeat(6500)));
    user("check the header");
    manager.appendMessage(reply("header report ".repeat(400)));
    user("check the title");
    manager.appendMessage(reply("title report ".repeat(250)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    assert.ok(manager.getBranch().some(e => e.type === "compaction"));
    assert.ok(!manager.buildContextEntries().some(e => [objective, a, b].includes(e.id)));

    const next = await setup(t, extensions, [manager.getHeader(), ...manager.getEntries()]);
    next.manager.appendContextEdit(objective, { content: "new theme" });
    next.manager.appendContextEdit(a, { content: "use teal" });
    next.manager.appendContextEdit(b, null);
    const plain = await next.send("status?");
    assert.doesNotMatch(plain, /initial theme|use amber|hidden note/);
    const resumed = await next.send("/goal resume");
    assert.match(resumed, /new theme.*use teal/);
    assert.doesNotMatch(resumed, /initial theme|use amber|hidden note/);
    next.manager.appendContextEdit(a, { content: [{ type: "text", text: "use purple" }] });
    const again = await next.send("/goal resume");
    assert.match(again, /new theme.*use purple/);
    assert.doesNotMatch(again, /initial theme|use amber|use teal|hidden note/);
    assert.equal(next.requests.length, 3);
  });
}

test("resume uses the host's history without resending raw input or changing the editor", async t => {
  const { manager, send, session, user, requests } = await setup(t);
  let notice;
  await session.bindExtensions({ mode: "tui", uiContext: {
    setStatus() {}, notify(text) { notice = text; },
    getEditorText: () => "draft", setEditorText() { assert.fail("changed the draft"); },
  } });
  await send("/goal check color");
  user("internal log: " + "z".repeat(120000));
  user([{ type: "image", mimeType: "image/png", data: "AA==" }]);
  manager.appendCustomMessageEntry("chat", "external suggestion", true, { history: { kind: "request" } });
  user("Use green instead.");
  manager.appendCompaction("Check the color. The user now wants green. Preview only.", null, 50000);
  user("Only the header.");
  await send("/goal");
  assert.match(notice, /check color/);
  const request = await send("/goal resume");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].aborted, false);
  assert.match(request, /now wants green.*Preview only.*Only the header/);
  assert.doesNotMatch(request, /internal log|external suggestion|Use green instead|AA==/);
});

test("a hidden start cannot be resumed from raw state, with or without a cut", async t => {
  const { manager, session, send, requests, start } = await setup(t);
  await send("/goal private draft");
  const id = start();
  manager.appendContextEdit(id, null);
  await send("/goal resume");
  assert.equal(requests.length, 1);
  manager.appendCompaction("The original request was hidden.", null, 100);
  await send("/goal resume");
  assert.equal(requests.length, 1);
  manager.appendContextEdit(id, { content: "replacement draft" });
  let notice;
  await session.bindExtensions({ uiContext: { setStatus() {}, notify(text) { notice = text; } } });
  await send("/goal");
  assert.match(notice, /replacement draft/);
  assert.doesNotMatch(notice, /private draft/);
  const request = await send("/goal resume");
  assert.equal(requests.length, 2);
  assert.doesNotMatch(request, /private draft/);
});

test("navigating just before a new start cannot borrow an older goal", async t => {
  const { session, requests, send, start } = await setup(t);
  await send("/goal first task");
  await send("/goal second task");
  await session.navigateTree(start());
  await send("/goal resume");
  assert.equal(requests.length, 2);
  await send("status?");
  const fresh = await send("/goal third task");
  assert.match(fresh, /third task/);
});

for (const extensions of [[goal, compact], [compact, goal]]) {
  test("an ordinary follow-up retains goal constraints, never continuation rights (" + extensions[0].name + " first)", async t => {
    const { manager, send, session, user, start } = await setup(t, extensions);
    const task = "review " + "a".repeat(950) + " 禁止发布或推送到远端。" + "b".repeat(950);
    await send("/goal " + task);
    const id = start();
    for (let i = 0; i < 80; i++) {
      const call = fauxToolCall("read", { path: "file" + i }, { id: "c" + i });
      manager.appendMessage(reply([{ type: "text", text: "reading " + i }, call], { stopReason: "toolUse" }));
      manager.appendMessage({ role: "toolResult", toolCallId: call.id, toolName: "read", isError: false,
        content: [{ type: "text", text: "report ".repeat(200) }], timestamp: Date.now() });
    }
    user("inspect the header");
    manager.appendMessage(reply("details ".repeat(500)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    assert.ok(!manager.buildContextEntries().some(e => e.id === id));
    const next = await setup(t, extensions, [manager.getHeader(), ...manager.getEntries()]);
    const plain = await next.send("what restrictions applied?");
    assert.ok(plain.includes(task));
    next.manager.appendContextEdit(id, { content: "local checks only" });
    const edited = await next.send("status?");
    assert.match(edited, /local checks only/);
    assert.doesNotMatch(edited, /禁止发布/);
    await next.send("/goal clear");
    const cleared = await next.send("status?");
    assert.doesNotMatch(cleared, /local checks only|禁止发布/);
    assert.equal(next.requests.length, 3);
  });

  test("large edits stay available through the history provider, not a second replay (" + extensions[0].name + " first)", async t => {
    const { manager, session, send, user } = await setup(t, extensions);
    await send("/goal review the launch");
    const id = user("obsolete update");
    manager.appendMessage(reply("worklog ".repeat(12000)));
    user("inspect the latest build");
    manager.appendMessage(reply("notes ".repeat(1200)));
    user("check the title");
    manager.appendMessage(reply("output ".repeat(500)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    assert.ok(!manager.buildContextEntries().some(e => e.id === id));
    const next = await setup(t, extensions, [manager.getHeader(), ...manager.getEntries()]);
    const update = "review only " + "x".repeat(60000) + " stay local";
    next.manager.appendContextEdit(id, { content: update });
    const request = await next.send("/goal resume");
    assert.equal(next.requests.length, 1);
    assert.equal(next.requests[0].aborted, false);
    assert.ok(request.includes(id), "the model needs a reference to the omitted instruction");
    assert.ok(!request.includes(update) && !request.includes("obsolete update"));
  });
}
