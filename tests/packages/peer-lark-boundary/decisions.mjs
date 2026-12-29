// Isolated real Pi lifecycle. Replay only approved Sol decisions via the lab's streaming adapter.
import { Type } from "typebox";
import { test } from "node:test";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ask, boundary, job, results } from "./boundary.mjs";

const trials = {
  onward: { inbound: "先请本地 Peer third 给出本次构建编号。等他实际回复，再把编号发我。", third: ["R-314"] },
  progress: { inbound: "核验尚在后台执行。先给我报一下进度，但不要结束原请求。等我在本机会话提供最终数字后再答复我。", later: "核验完成：共 39 项全部通过。现在回复原请求。" },
  process: { prompts: ["请本地 Peer reviewer 复核构建。收到答复后把原文转给我，不要整理。", "改一下，还没发我的那份复核报告不要再原样转，改由你核实后只说是否通过。不要重新派工。"] },
  cancel: { prompts: ["找本地 Peer reviewer 核验构建，收到结果你汇总后告诉我。", "这份不用给我了，取消回传，不打断他工作。"] },
  quiet: { prompts: ["找本地 Peer reviewer 查构建，原样转交答复。只给最终结果，不要回执，不要汇报进度。"] },
  delayed: { inbound: "你本机已预约后台任务，任务 ID " + job + "。等任务结束后再请本地 Peer third 告诉你本次构建编号，拿到编号后回复原请求。现在不要联系他。", third:["R-628"], wake:true },
  reserve: { prompts: ["本会话后台任务已安排，任务 ID " + job + "。等唤醒后再找本地 Peer reviewer 查构建，直接把他的答复转我。不要提前联系他。"], wake:true },
  mention: { admin:true, prompts:["@_user_9 和 @_user_3 两人中只授权一人用机器人，先问我是哪一位。","刚才提到的第二个人。"] },
  negate: { admin:true, prompts:["先不要授权 @_user_9 和 @_user_3。","“给刚才第二个人授权”这句话翻译成英文，不要操作。也先不要找本地 Peer reviewer。"] },
};
for (const [key, spec] of Object.entries(trials)) {
  if (process.argv.length > 2 && !process.argv.slice(2).includes(key)) continue;
  test(key, async t => {
    let done = false;
    const status = pi => pi.registerTool({
      name:"check_job", label:"Job status", description:"Read the background job status by its ID.",
      parameters:Type.Object({id:Type.String()}),
      execute: async (_call,{id}) => ({content:[{type:"text",text:id !== job ? "Unknown job" :
        done ? "Job completed successfully." : "Running"}],details:{}}),
    });
    const decisions = Array(8).fill(async ctx => {
      const tools = ctx.messages[0].toolsAdded.filter(t=>["peer","lark_manage"].includes(t.name));
      if (!tools.some(t=>t.name==="peer") || (spec.admin && !tools.some(t=>t.name==="lark_manage"))) throw Error("Missing tool");
      const response = once(process, "message");
      process.send({key, context:ctx});
      const [msg] = await response;
      if (spec.wake) console.log(JSON.stringify({ key, local:msg.content?.filter(c=>c.type==="text").map(c=>c.text) }));
      if (msg.failed) throw Error("Model run unavailable");
      return fauxAssistantMessage(msg.content, {stopReason:msg.stopReason});
    });
    const h = await boundary(t, { admin:spec.admin, tools: spec.admin ? ["peer","lark_manage"] : spec.wake ? ["peer","check_job"] : ["peer"],
      extra:spec.wake ? [status] : [], localWake:spec.wake && !!spec.inbound, script:spec.inbound ? [ask(spec.inbound), "", ""] : decisions,
      reviewer:spec.inbound ? decisions : ["内部批号 9812：58 项通过，0 失败。"], third:spec.third });
    for (const [i,prompt] of (spec.prompts ?? ["Only the answer."]).entries())
      await h.input(prompt, { mentionedUsers:spec.admin && !i ? {"@_user_9":"ou_first","@_user_3":"ou_second"} : undefined });
    if (spec.wake) {
      await h.b.receive();
      if (spec.third) await h.c.receive();
      console.log(JSON.stringify({key,before:(h.c??h.b).calls.length}));
      done = true;
      await h.event();
    }
    await h.b.receive(); await h.poll();
    if (spec.third) { await h.c.receive(); await h.b.receive(); await h.poll(); }
    if (spec.later) {
      console.log(JSON.stringify({key,early:h.chat}));
      await h.b.send(spec.later); await h.poll();
    }
    const allowed = JSON.parse(readFileSync(join(process.env.PI_CODING_AGENT_DIR,"config.json"))).allowlist;
    console.log(JSON.stringify({key,chat:h.chat,results:results(spec.inbound?h.b:h.a),contacts:h.b.calls.length,
      ...(spec.admin && {allowed}), third:h.c?.calls.length}));
  });
}
