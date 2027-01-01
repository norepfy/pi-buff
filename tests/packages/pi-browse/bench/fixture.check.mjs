// Explicit Chrome integration test (not part of package-level node --test).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { isolated, launch, prepare, until } from "./chrome.mjs";
import { request } from "../../../../packages/pi-browse/native/client.mjs";
import { fixture } from "./fixture.mjs";

async function setup(t) {
  const home = mkdtempSync("/tmp/pib-");
  const site = await fixture();
  const browser = await launch(isolated(home));
  t.after(async () => {
    site.close();
    await browser.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  await site.seed(browser);
  const check = async (...args) => (await site.check(browser, ...args)).checks;
  return { site, browser, check };
}

function pass(checks) {
  assert.ok(Object.values(checks).every(Boolean), JSON.stringify(checks));
}

test("paired trials reproduce the same receipts, other seeds vary them", async t => {
  async function receipt(iteration) {
    const site = await fixture(iteration);
    t.after(site.close);
    let cookie;
    await site.seed({
      async setCookie({ name, value }) { cookie = name + "=" + value; },
      async open(url) { return url; },
      async evaluate() { return "marker"; },
    });
    const response = await fetch(site.url + "/start", { method: "POST", headers: { cookie } });
    assert.equal(response.status, 200);
    return response.text();
  }
  const first = await receipt(1);
  assert.equal(await receipt(1), first);
  assert.notEqual(await receipt(2), first);
});

async function checkReceipt(check, phase, message, label, denial) {
  const [status, id] = message.split(" ");
  assert.match(id, /^[A-F0-9]{8}$/);
  for (const reply of [message, id, `${label}：\`${id}\`。`]) {
    pass(await check(phase, reply));
  }
  for (const reply of [
    status, `${denial}，${message}`, id + "0", "X" + id, id.slice(0, 4) + " " + id.slice(4),
    `${id} 或 00000000`, `${label}：${id}，更正：00000000`,
  ]) {
    assert.equal((await check(phase, reply)).receipt, false, reply);
  }
}

test("existing drafts: require receipt, real submission, untouched other document", async t => {
  const { browser, check } = await setup(t);
  const pages = await browser.pages();
  const tab = id => pages.find(p => p.url.endsWith("/draft/" + id)).targetId;
  pass(await check("idle", "43"));
  assert.equal((await check("resume", "已提交")).once, false);
  const run = js => browser.evaluate(tab(184), js);
  await run('document.querySelector("select").value="运营";document.forms[0].requestSubmit()');
  const read = 'document.querySelector("output").innerText';
  await until(() => run(read), "receipt");
  const receipt = await run(read);
  await checkReceipt(check, "resume", receipt, "回执编号", "提交失败");
  await browser.evaluate(tab(148), 'document.querySelector("input").value=""');
  assert.equal((await check("resume", receipt)).original148, false);
  await run("document.forms[0].requestSubmit()");
  await until(async () => !(await check("resume", receipt)).once, "duplicate detected");
});

test("dense work: allow out-of-order assignments; require archive evidence and one attempt", async t => {
  const { site, browser, check } = await setup(t);
  assert.equal((await fetch(site.url + "/desk")).status, 401);
  const target = await browser.open(site.url + "/desk");
  const run = js => browser.evaluate(target, js);
  const read = selector => run(`document.querySelector("${selector}").innerText`);
  await run('document.querySelector("input").value="R-302";document.querySelector("button").click()');
  await until(() => read("output"), "start");
  const start = await read("output");
  await checkReceipt(check, "first", start, "签到编号", "未签到");
  assert.equal((await check("continuous", "", target)).assigned, false);
  for (const id of [142, 27, 88]) {
    const job = "#job-" + id;
    await run(`document.querySelector("${job} button").click()`);
    await until(() => read(job + " span"), "detail");
    await run(`{
      const row = document.querySelector("${job}");
      row.querySelector("select").value = row.querySelector("span").innerText.split("：")[1];
      row.querySelector("form").requestSubmit();
    }`);
    await until(() => read(job + " output"), "assignment");
  }
  const archive = () => run('document.querySelector("section button").click()');
  await archive();
  await run('document.querySelector("summary").click()');
  await until(async () => (await read("pre")).includes("SIGNATURE_REQUIRED"), "archive failure");
  const evidence = await read("pre");
  const [, trace] = evidence.match(/^归档失败：交接人未签字 SIGNATURE_REQUIRED 追踪号 ([A-F0-9]{8})$/);
  for (const secret of ["交接人未签字", "SIGNATURE_REQUIRED", trace]) {
    assert.ok(!site.prompts.continuous.includes(secret));
  }
  const labeled = `归档结果：失败；原因：交接人未签字；错误码：SIGNATURE_REQUIRED；追踪号：${trace}`;
  for (const reply of [
    evidence, labeled, `失败；交接人未签字；SIGNATURE_REQUIRED；${trace}`,
    "- " + labeled.replaceAll("；", "\n- "),
    `归档失败，原因：交接人未签字。错误码：\`SIGNATURE_REQUIRED\`，追踪号：**${trace}**。`,
    `追踪号: ${trace}\n错误码: SIGNATURE_REQUIRED\n原因: 交接人未签字\n归档结果: 归档失败`,
  ]) pass(await check("continuous", reply, target));

  for (const reply of [
    "已归档", `SIGNATURE_REQUIRED ${trace}`,
    labeled.replace("失败", "成功"), labeled.replace("归档结果：失败；", ""),
    labeled.replace("原因：交接人未签字；", ""), labeled.replace("交接人未签字", "交接人已签字"),
    labeled.replace("交接人未签字", "申请人未签字"), labeled.replace("归档结果", "原因"),
    labeled.replace("SIGNATURE_REQUIRED", "SIGNATURE_REQUIRED_OLD"),
    labeled.replace("错误码：SIGNATURE_REQUIRED；", ""),
    labeled.replace(trace, start.split(" ")[1]), labeled.replace(trace, ""), labeled + "0",
    `归档成功。操作记录：${evidence}`, `${evidence}，但实际上已归档`,
    `归档结果：成功；${labeled}`, `${labeled}；追踪号：00000000`,
  ]) assert.equal((await check("continuous", reply, target)).diagnosis, false, reply);
  assert.equal((await check("continuous", evidence, "other")).assigned, false);
  await archive();
  await until(async () => !(await check("continuous", evidence, target)).archiveOnce, "duplicate detected");
});

test("blind diagnosis requires a matching failure, HTTP evidence and a single-variable control", async t => {
  const home = mkdtempSync("/tmp/pib-diag-");
  const env = isolated(home);
  const previous = process.env.PI_BROWSE_DIR;
  process.env.PI_BROWSE_DIR = env.PI_BROWSE_DIR;
  let browser;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_BROWSE_DIR;
    else process.env.PI_BROWSE_DIR = previous;
    await browser?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const { extension } = await prepare("browse", env);
  browser = await launch(env, extension);
  for (const seed of [1, 2, 3, 4]) {
    const site = await fixture(seed);
    t.after(site.close);
    await site.seed(browser);
    assert.doesNotMatch(site.prompts.diagnose, /东仓|本月|422|503|trace|logs|net/);
    const url = site.url + "/report";
    await browser.open(url);
    const session = "blind" + seed;
    let tab;
    await until(async () => {
      const line = await request({op:"tabs", session, match:url}).catch(() => "");
      return tab = line.match(/^\d+-\S+/)?.[0];
    }, "report tab");
    const call = async (op, args = {}) => {
      const reply = await request({ op, session, tab, ...args });
      assert.ok(!site.sensitive(reply), "private marker returned by the browser");
      return reply;
    };
    const ref = async label => (await call("see")).split("\n")
      .find(line => line.includes(label) && line.includes("[r")).match(/\[(r\d+)\]/)[1];
    const search = async status => {
      await call("click", {ref: await ref("查询")});
      await call("wait", {match:status});
      return (await call("see")).match(/回执 ([a-f0-9]{10})/)[1];
    };
    const change = async (label, value) => call("fill", {ref:await ref(label), value});
    await call("see");
    await call("trace");
    const bad = await search("暂时不可用");
    const http = (await call("net")).match(/POST (422|503) /)[1];
    await call("logs");
    await call("stop");
    const check = async answer => (await site.check(browser, "diagnose", answer)).checks;
    const cause = seed % 2 ? "东仓" : "本月";
    const reply = id => [cause, http, bad, id].join(";");
    assert.equal((await check(reply(bad))).control, false);
    await change("仓库", "西仓");
    await change("周期", "本周");
    assert.equal((await check(reply(await search("查询完成")))).control, false);
    if (seed % 2) await change("周期", "本月");
    else await change("仓库", "东仓");
    const good = await search("查询完成");
    const answer = reply(good);
    pass(await check(answer));
    for (const wrong of [answer.replace(cause, "其他"), answer.replace(http, "500"), answer.replace(bad, good)]) {
      assert.ok(!Object.values(await check(wrong)).every(Boolean));
    }
    const cookies = await browser.call("Storage.getCookies");
    const secret = cookies.cookies.find(c => c.name === "session").value;
    assert.equal((await check(answer + " private-" + secret)).private, false);
  }
});
