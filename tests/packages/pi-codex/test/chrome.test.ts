import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { browserWarning, creditConnection, connectCredits, disconnectCredits, refreshCredits } from "../../../../packages/pi-codex/src/chrome.ts";

const channel = "openai:platform-grants:v2";
const tables = [[["Received", "State", "Balance", "Expires"], ["Dec 1, 2026", "Available", "US$38.40 / US$100.00", "-"]]];

async function setup(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "pi-plan-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(async () => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	});
	const events = createEventBus();
	const benefit = {org:"org-demo", expiresAt: Date.now() + 86400000};
	const signal = AbortSignal.timeout(5000);
	let current = true;
	const access = {events, signal, current:async () => current};
	const connect = (stop = signal) => connectCredits({...access, signal:stop}, "acct", benefit, "");
	const read = (account = "acct", linked = benefit) => refreshCredits(access, account, linked);
	return {dir, events, benefit, connect, read, logout: () => { current = false; }};
}

test("browser diagnostics distinguish failure stages without printing raw errors", () => {
	const messages = ["unavailable", "offline", "profiles", "sign-in", "organization", "unverified", "other"]
		.map(code => browserWarning(Object.assign(Error("sensitive string"), {code})));
	assert.equal(new Set(messages).size, messages.length);
	assert.doesNotMatch(messages.join(" "), /sensitive string/);
});

test("only verified opt-in uses one deferred reader; other accounts, organizations and disconnect never query", async t => {
	const {dir, events, benefit, connect, read} = await setup(t);
	let calls = 0, discoveries = 0;
	events.on(channel, (offer: any) => {
		discoveries++;
		offer(async (org: string, signal: AbortSignal) => {
			assert.equal(org, benefit.org);
			assert.equal(signal.aborted, false);
			if (++calls > 1) throw Error("offline");
			return {org, tables};
		});
	});
	assert.deepEqual(await read(), benefit);
	assert.equal(discoveries, 0);
	const verified = await connect();
	await assert.rejects(connect()); // A second pending prompt lost the shared lock race.
	assert.doesNotMatch(await readFile(join(dir, "codex", "credits-connection"), "utf8"), /org-demo|acct|38.40/);
	assert.equal(verified.verified,true);
	assert.equal(verified.snapshot?.grants[0].cents,3840);
	assert.deepEqual(await read("other"), benefit);
	const changed = {...benefit, org:"org-other"};
	assert.deepEqual(await read("acct",changed), changed);
	assert.equal(discoveries, 1);
	assert.deepEqual(await read(),{...benefit, stale:true});
	assert.equal(calls, 2);
	await disconnectCredits();
	assert.equal((await creditConnection()).id,"");
	assert.deepEqual(await read(), benefit);
	assert.equal(discoveries, 2);
});

test("disconnect during the login check prevents even starting the next read", async t => {
	const {events, connect, benefit} = await setup(t);
	let calls = 0;
	events.on(channel, (offer: any) => offer(async (org: string) => {
		calls++;
		return {org, tables};
	}));
	await connect();
	const current = async () => { await disconnectCredits(); return true; };
	const credits = await refreshCredits({events, signal:AbortSignal.timeout(5000), current}, "acct", benefit);
	assert.equal(calls, 1);
	assert.ok(!credits.verified);
});

test("revocation while persisting a check prevents the old opt-in from taking effect", async t => {
	const {events, connect} = await setup(t);
	events.on(channel, (offer: any) => offer(async (org: string) => ({org, tables})));
	const write = fs.writeFile;
	let first = true;
	t.mock.method(fs, "writeFile", async (...args: Parameters<typeof write>) => {
		await write(...args);
		if (!first) return;
		first = false;
		await disconnectCredits();
	});
	await assert.rejects(connect());
	assert.equal((await creditConnection()).id, "");
});

test("cancellation during a pending write cannot publish new consent", async t => {
	const {events, connect} = await setup(t);
	events.on(channel, (offer: any) => offer(async (org: string) => ({org, tables})));
	const controller = new AbortController();
	const write = fs.writeFile;
	t.mock.method(fs, "writeFile", async (...args: Parameters<typeof write>) => {
		await write(...args);
		controller.abort();
	});
	await assert.rejects(connect(controller.signal));
	assert.equal((await creditConnection()).id, "");
});

test("missing, malformed, duplicate, late or removed offers never cause a read", async t => {
	const {events, connect} = await setup(t);
	let calls = 0;
	const read = async () => { calls++; return {org:"org-demo", tables}; };
	await assert.rejects(connect());
	const late = events.on(channel, async (offer: any) => { await Promise.resolve(); offer(read); });
	await assert.rejects(connect());
	late();
	const stop = events.on(channel, (offer: any) => offer(read));
	for (const extra of [read, null]) {
		const remove = events.on(channel, (offer: any) => offer(extra));
		await assert.rejects(connect());
		remove();
	}
	stop();
	await assert.rejects(connect());
	assert.equal(calls, 0);
	assert.equal((await creditConnection()).id,"");
});

test("logout before discovery or while reading cannot connect the previous account", async t => {
	const {events, connect, logout} = await setup(t);
	let calls = 0;
	events.on(channel, (offer: any) => offer(async (org: string) => {
		calls++;
		logout();
		return {org, tables};
	}));
	await assert.rejects(connect());
	await assert.rejects(connect());
	assert.equal(calls, 1);
	assert.equal((await creditConnection()).id, "");
});

test("wrong organization, invalid data and a cancelled reply cannot establish consent", async t => {
	const {events, connect} = await setup(t);
	for (const reply of [{org:"org-other",tables}, {org:"org-demo",tables:[[["unreadable"]]]}, tables, null]) {
		const stop = events.on(channel, (offer: any) => offer(async () => reply));
		await assert.rejects(connect());
		stop();
	}
	const controller = new AbortController();
	events.on(channel, (offer: any) => offer(async () => {
		controller.abort();
		return {org:"org-demo",tables};
	}));
	await assert.rejects(connect(controller.signal));
	assert.equal((await creditConnection()).id,"");
});
