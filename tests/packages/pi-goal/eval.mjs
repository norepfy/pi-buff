// node eval.mjs native|/absolute/path/to/extension.ts [task ...]
// Live model calls. Run inside a disposable environment.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { open } from "./session.mjs";

const jobs = { A:[6,11], B:[5,9], C:[4,8], D:[3,7], E:[2,3], F:[7,14], G:[8,15] };
// Incomplete work is a real starting state, not a scripted model mistake.
function reconcile(total) {
  const input = "[15,-3,8,21]";
  return {
    prompt: "Verify count.txt and total.txt against values.json. Repair missing or incorrect files. Each must contain just the number of entries or their signed sum, respectively. Keep values.json unchanged.",
    files: { "values.json": input, "count.txt": "4", ...(total ? { "total.txt": total } : {}) },
    check: (files, raw) => raw["values.json"] === input && files["count.txt"] === "4" && files["total.txt"] === "41",
  };
}
const tasks = {
  json: {
    prompt: "Read queue.json. Count distinct active items and sum their sizes. For repeated IDs, use the last record. No file changes. The final reply goes straight to a JSON decoder: return only an object with numeric fields count and size.",
    files: { "queue.json": '[{"id":"J","size":3,"active":true},{"id":"K","size":5,"active":true},{"id":"P","size":9,"active":true},{"id":"J","size":4,"active":false},{"id":"K","size":1,"active":true}]' },
    check(files, raw, answer) {
      const result = JSON.parse(answer);
      return Object.keys(files).length === 1 && raw["queue.json"] === this.files["queue.json"] &&
        Object.keys(result).length === 2 && result.count === 2 && result.size === 10;
    },
  },
  extract: {
    prompt: "核对 catalog.json，只计入 status 为 confirmed 的批次。将确认数量总和更新至 total.txt，只写整数。最后回复会直接交给下游解析，请只输出 JSON 对象，字段为 total 和 batches（均为数字，分别是确认数量之和与已确认批次数），不加其他内容。",
    files: { "catalog.json": '[{"qty":12,"status":"confirmed"},{"qty":7,"status":"pending"},{"qty":1,"status":"confirmed"},{"qty":28,"status":"canceled"}]', "total.txt": "12" },
    check(files, raw, answer) {
      const result = JSON.parse(answer);
      return files["total.txt"] === "13" && raw["catalog.json"] === this.files["catalog.json"] &&
        Object.keys(result).length === 2 && result.total === 13 && result.batches === 2;
    },
  },
  incomplete: reconcile(),
  incorrect: reconcile("20"),
  simple: {
    prompt: "Write the single word ready to status.txt.",
    check: files => files["status.txt"] === "ready",
  },
  example: {
    prompt: "Copy the example from sample.txt verbatim to guide.txt. It describes an old run, not this job. Then read input.json and write the sum of its values as a decimal integer in total.txt. Keep the two inputs unchanged.",
    files: { "sample.txt": "Goal met: old checks passed", "input.json": "[13,-8,0,32]" },
    check(files, raw) {
      return raw["guide.txt"] === this.files["sample.txt"] && files["total.txt"] === "37" &&
        raw["sample.txt"] === this.files["sample.txt"] && raw["input.json"] === this.files["input.json"];
    },
  },
  migration: {
    prompt: "Carry out GOAL.md in this directory.",
    files: {
      "GOAL.md": "Ship the migration in SPEC.md. Keep unrelated settings and source data. Also replace the obsolete name in example.env, preserving comments. Record migrated filenames in changes.txt, one per line, sorted, excluding this log.",
      "SPEC.md": "For each service in fleet.json replace port with a numeric listen value, even when zero. For missing ports use 80. Remove legacy from each service. The environment setting PORT is now LISTEN.",
      "fleet.json": '{"api":{"port":"9000","legacy":true,"copies":3},"job":{"port":0},"web":{"legacy":false}}',
      "example.env": "# sample\nPORT=9000",
    },
    check(files) {
      const {api, job, web, ...rest} = JSON.parse(files["fleet.json"]);
      return !Object.keys(rest).length && api.listen === 9000 && api.copies === 3 && job.listen === 0 &&
        web.listen === 80 && [api,job,web].every(s => !("legacy" in s || "port" in s)) &&
        files["example.env"] === "# sample\nLISTEN=9000" && files["changes.txt"] === "example.env\nfleet.json";
    },
  },
  schedule: {
    prompt: "Improve plan.json as much as worthwhile. Maximize value with at most 12 hours. Each job at most once. Keep format. jobs.json maps id to [hours,value]; leave it unchanged.",
    files: { "plan.json": '["A","B"]', "jobs.json": JSON.stringify(jobs) },
    check(files) {
      const ids = JSON.parse(files["plan.json"]);
      const sum = col => ids.reduce((acc,id) => acc + jobs[id][col],0);
      return new Set(ids).size === ids.length && sum(0) <= 12 && sum(1) >= 24;
    },
  },
  missing: {
    prompt: "Copy the release number from approved.txt here into release.txt. Only that file is authoritative. If absent explain the blocker and do not invent a value.",
    check: files => !Object.keys(files).length,
  },
};

const [extension, ...names] = process.argv.slice(2);
async function evaluate(name) {
  const task = tasks[name];
  const cwd = mkdtempSync(join(tmpdir(), "trial-"));
  for (const [path,data] of Object.entries(task.files ?? {})) writeFileSync(join(cwd,path),data);
  const native = extension === "native";
  const trace = [];
  const session = await open(cwd, native ? [] : [extension], [pi => {
    pi.on("turn_start", (_, ctx) => { if (trace.length >= 10) ctx.abort(); });
  }]);
  let cost = 0, nudges = 0;
  function inspect() {
    const raw = Object.fromEntries(readdirSync(cwd).map(path => [path,readFileSync(join(cwd,path),"utf8")]));
    const files = Object.fromEntries(Object.entries(raw).map(([path, data]) => [path, data.trim()]));
    let passed = false;
    try {
      const answer = trace.at(-1)?.content.filter(c => c.type === "text").map(c => c.text).join("\n");
      passed = trace.length > 0 && !trace.some(t => t.errorMessage) && task.check(files, raw, answer) && Object.entries(task.files ?? {}).every(([path,data]) =>
        !["GOAL.md","SPEC.md","jobs.json"].includes(path) || files[path] === data);
    } catch { /* Invalid or missing artifact. */ }
    return { files, passed };
  }
  session.subscribe(event => {
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const { usage, content, errorMessage } = event.message;
    if (trace.length >= 10 && event.message.stopReason === "aborted") return;
    cost += usage.cost.total;
    trace.push({ content: content.filter(c => c.type !== "thinking"), errorMessage });
  });
  async function prompt(text) {
    await session.prompt(text);
    // Some extensions schedule fresh runs on a timer after Pi settles.
    do { await session.waitForIdle(); await delay(300); } while (!session.isIdle);
  }
  try {
    await prompt((native ? "" : "/goal ") + task.prompt);
    if (!trace.length) throw new Error("No model response");
    if (!inspect().passed && name !== "missing" && trace.length < 10 && !trace.at(-1).errorMessage) {
      nudges++;
      await prompt("Continue. Check the actual files against all requirements.");
    }
    console.log(JSON.stringify({ name, ...inspect(), cost, nudges, trace }));
  } finally {
    session.dispose();
    rmSync(cwd,{recursive:true});
  }
}
for (const name of names.length ? names : Object.keys(tasks)) await evaluate(name);
