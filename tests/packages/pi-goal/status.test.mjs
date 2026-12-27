import assert from "node:assert/strict";
import test from "node:test";
import { Type } from "typebox";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

async function setup(t, responses, manager, job) {
  const cwd = mkdtempSync(join(tmpdir(), "goal-status-"));
  manager ??= SessionManager.inMemory(cwd);
  const fake = createFauxCore({});
  fake.setResponses(responses.map(r => typeof r === "function" ? r : () => typeof r === "string" ? reply(r) : r));
  const session = await open(cwd, [], job ? [goal, job] : [goal], { fake, manager, tools: ["goal_job"] });
  let notice, status;
  await session.bindExtensions({
    mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify(text) { notice = text; },
      setStatus(key, text) { if (key === "goal") status = text; },
    },
  });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true });
  });
  async function send(text) {
    await session.prompt(text);
    await session.waitForIdle();
  }
  async function inspect() {
    const leaf = manager.getLeafId(), calls = fake.state.callCount;
    notice = undefined;
    await session.prompt("/goal");
    assert.equal(manager.getLeafId(), leaf);
    assert.equal(fake.state.callCount, calls);
    assert.ok(notice?.includes("audit"));
    assert.ok(!notice.includes("PRIVATE"));
    return notice;
  }
  return { send, inspect, manager, session, fake, status: () => status };
}

test("status distinguishes return, error and abort without classifying or echoing private replies", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { send, inspect, session, fake } = await setup(t, [
    "PRIVATE: deployed", "PRIVATE: cannot deploy without approval",
    reply("", { stopReason: "error", errorMessage: "PRIVATE" }),
    async () => { started.resolve(); await release.promise; return reply("PRIVATE"); },
  ]);
  await send("/goal audit");
  const ended = await inspect();
  await send("/goal resume");
  assert.equal(await inspect(), ended);
  await send("/goal resume");
  const error = await inspect();
  const running = send("/goal resume");
  await started.promise;
  const abort = session.abort();
  release.resolve();
  await Promise.all([running, abort]);
  assert.equal(new Set([ended, error, await inspect()]).size, 3);
  assert.equal(fake.state.callCount, 4);
});

test("the actual stop survives reload; ordinary replies and siblings cannot replace it", async t => {
  const original = await setup(t, ["PRIVATE"]);
  await original.send("/goal audit");
  const reported = await original.inspect();
  const branch = original.manager.getBranch();
  const start = branch.find(e => e.customType === "goal" && e.type === "custom_message").id;
  const end = original.manager.getLeafId();
  const manager = SessionManager.inMemory(process.cwd(), undefined,
    structuredClone([original.manager.getHeader(), ...original.manager.getEntries()]));
  const reopened = await setup(t, ["PRIVATE"], manager);
  assert.equal(await reopened.inspect(), reported);
  await reopened.send("PRIVATE question");
  assert.equal(await reopened.inspect(), reported);
  assert.equal(reopened.fake.state.callCount, 1);
  const question = manager.getBranch().findLast(e => e.type === "message" && e.message.role === "user");
  manager.appendContextEdit(question.id, null);
  assert.equal(await reopened.inspect(), reported, "editing ordinary chat must not change the goal's status");
  manager.branch(start);
  manager.appendMessage(reply("PRIVATE"));
  assert.notEqual(await reopened.inspect(), reported);
  manager.branch(end);
  assert.equal(await reopened.inspect(), reported);
  manager.appendContextEdit(start, { content: "audit instead" });
  assert.notEqual(await reopened.inspect(), reported);
});

const id = "_build-Q42_";
const update = "Build submitted.";
const launch = () => reply(fauxToolCall("goal_job", {}), { stopReason: "toolUse" });

async function build(t, ...responses) {
  const manager = SessionManager.inMemory(process.cwd());
  let notify, launched;
  const job = pi => {
    notify = customType => pi.sendMessage({
      customType, details: { sessionId: manager.getSessionId(), id }, content: "Build done", display: false,
    }, { triggerTurn: true, deliverAs: "followUp" });
    pi.registerTool({
      name: "goal_job", label: "Job", description: "Start a background job.",
      parameters: Type.Object({}),
      async execute() {
        if (launched) throw new Error("Duplicate launch");
        launched = true;
        return {
          content: [{ type: "text", text: "Build launched." }],
          details: { status: "submitted", id, payload: "PRIVATE" },
        };
      },
    });
  };
  const ctx = await setup(t, [launch, ...responses], manager, job);
  return { ...ctx, notify };
}

for (const order of [["result"], ["user", "result"], ["result", "user"]]) {
  test("Pi drains ordinary follow-ups once: " + order.join(" then "), async t => {
    const { send, session, notify, fake, status } = await build(t, async () => {
      for (const item of order) {
        if (item === "user") await session.followUp("Include the build time");
        else notify("job-finished");
      }
      return reply(update);
    }, "Build verified.");
    session.setFollowUpMode("all");
    await send("/goal audit");
    const delivered = session.messages.filter(m => m.role === "user" || m.customType === "job-finished");
    assert.deepEqual(delivered.map(m => m.role === "user" ? "user" : "result"), order);
    assert.equal(fake.state.callCount, 3);
    assert.ok(!status());
  });
}
