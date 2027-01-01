import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import timers from "node:timers";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import extension from "../../../../packages/pi-codex/src/index.ts";
import { creditConnection } from "../../../../packages/pi-codex/src/chrome.ts";
import { accountKey, sharedRefresh } from "../../../../packages/pi-codex/src/shared.ts";
import { formatResetWindow } from "../../../../packages/pi-codex/src/quota.ts";

async function setup(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "codex-test-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": { access: "test-token", accountId: "acct" } }));
	t.after(async () => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	});
	let now = Date.parse("2026-11-10T00:00:00Z");
	let used = 38;
	let poll: () => void;
	t.mock.method(Date, "now", () => now);
	let calendar: unknown = { schemaVersion: 1, events: [] };
	const aihotHeaders: Array<Record<string, string>> = [];
	let respond: (url: string, init?: RequestInit) => Response | Promise<Response> = (url) => {
		if (url.startsWith("https://aihot.news/")) {
			return new Response(JSON.stringify(calendar), { headers: { ETag: '"calendar-1"' } });
		}
		return new Response(JSON.stringify(url.endsWith("/wham/usage")
			? { plan_type: "pro", rate_limit: { primary_window: { used_percent: used, limit_window_seconds: 18_000, reset_after_seconds: 3600 } } }
			: { credits: [] }));
	};
	const fetchMock = t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
		if (url.startsWith("https://aihot.news/")) aihotHeaders.push((init?.headers ?? {}) as Record<string, string>);
		return respond(url, init);
	});
	let providerAuth: (() => Promise<{ auth: { apiKey?: string } } | undefined>) | undefined;
	const animations: Array<() => void> = [];
	let renders = 0;
	t.mock.method(globalThis, "setInterval", (callback: () => void, ms?: number) => {
		if (ms === 50) animations.push(callback);
		else poll = callback;
		return { unref() {} };
	});
	t.mock.method(globalThis, "clearInterval", () => {});
	// Each call is one pi session; all of them share the agent directory, the clock and the backend.
	const events = createEventBus();
	const session = () => {
		const handlers = new Map();
		const commands = new Map();
		extension({
			events,
			on: (name, handler) => handlers.set(name, handler),
			registerTool() {},
			registerCommand: (name, command) => commands.set(name, command),
		} as any);
		let choices = ["Check balance"];
		let widget: string[] | undefined;
		let tick: () => void;
		const notifications: string[] = [];
		const levels: string[] = [];
		let closed = false;
		let staleReads = 0;
		const ui = {
			theme: { fg: (_color: string, text: string) => text, bold: (text: string) => text },
			setWidget: (_key: string, factory: any) => {
				widget = factory?.({ requestRender: () => { renders++; } })?.render(160);
			},
			select: async (_title: string, options: string[]) => {
				const choice = choices.length > 1 ? choices.shift()! : choices[0];
				assert.ok(options.includes(choice), `${choice} not in ${options}`);
				return choice;
			},
			notify: (message: string, level: string) => {
				notifications.push(message);
				levels.push(level);
			},
		};
		const ctx = {
			hasUI: true,
			model: { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-6.2-astra" },
			modelRegistry: { getProviderAuth: async () => providerAuth?.() },
			get ui() {
				if (closed) {
					staleReads++;
					throw new Error("stale ctx.ui after session replacement");
				}
				return ui;
			},
		};
		const shutdown = async () => {
			if (closed) return;
			await handlers.get("session_shutdown")({ reason: "reload" }, ctx);
			closed = true;
		};
		t.after(shutdown);
		const start = async (hasUI = true) => {
			ctx.hasUI = hasUI;
			await handlers.get("session_start")({}, ctx);
			tick = poll;
		};
		const turn = () => handlers.get("agent_end")({}, ctx);
		// The hooks schedule a refresh, not its completion. Wait for a new display, not a fixed delay.
		const rendered = async (trigger: () => unknown) => {
			const before = widget;
			await trigger();
			await t.waitFor(() => assert.ok(widget && widget !== before, "expected an updated Codex widget"), { interval: 5 });
		};
		return {
			ui,
			staleReads: () => staleReads,
			shutdown,
			choose: (...values: string[]) => { choices = values; },
			switchModel: (id: string, provider = ctx.model.provider, api = ctx.model.api) => {
				ctx.model = { ...ctx.model, id, provider, api };
				handlers.get("model_select")({ model: ctx.model }, ctx);
			},
			completions: () => commands.get("codex").getArgumentCompletions("").map((item: { value: string }) => item.value),
			widget: () => widget,
			request: (provider = ctx.model.provider, api = ctx.model.api, payload: object = { stream: true }) =>
				handlers.get("before_provider_request")({ payload }, { model: { ...ctx.model, provider, api } }),
			notifications, levels,
			start: () => rendered(start),
			turn: () => rendered(turn),
			tick: () => rendered(tick),
			// Raw hooks for headless sessions and deliberately blocked or failed refreshes.
			trigger: { start, turn },
			command: (args = "") => commands.get("codex").handler(args, ctx),
		};
	};
	return {
		session,
		events,
		dir,
		advance: (ms: number) => { now += ms; },
		now: () => now,
		use: (percent: number) => { used = percent; },
		respond: (handler: typeof respond) => { respond = handler; },
		calendar: (payload: unknown) => { calendar = payload; },
		aihotHeaders: () => aihotHeaders,
		// 50ms widget animation timers registered so far, and how many frames they asked to render.
		animations: () => animations.length,
		tickAnimation: () => animations.at(-1)?.(),
		renders: () => renders,
		setProviderAuth: (handler: typeof providerAuth) => { providerAuth = handler; },
		// One refresh is two backend requests: usage and reset credits.
		refreshes: () => fetchMock.mock.calls.filter((call) => String(call.arguments[0]).startsWith("https://chatgpt.com/")).length / 2,
	};
}

test("a refresh finishing after reload leaves the old widget cleared", async t => {
	const app = await setup(t);
	const old = app.session();
	const gate = Promise.withResolvers<void>();
	app.respond(async url => {
		await gate.promise;
		return Response.json(url.endsWith("/wham/usage") ? { plan_type: "pro" } : { credits: [] });
	});
	await old.trigger.start();
	await t.waitFor(() => assert.equal(app.refreshes(), 1));
	await old.shutdown();
	gate.resolve();
	const next = app.session();
	await next.start();
	assert.equal(old.widget(), undefined);
	assert.equal(old.staleReads(), 0);
});

test("a broken widget update cannot kill background polling", async t => {
	const app = await setup(t);
	const s = app.session();
	const failure = t.mock.method(s.ui, "setWidget", () => { throw new Error("widget unavailable"); });
	await s.trigger.start();
	await t.waitFor(() => assert.equal(failure.mock.callCount(), 1));
	failure.mock.restore();
	await s.tick();
	assert.match(s.widget()![0], /38%/);
});

test("a failed background notification is contained even if the warning also fails", async t => {
	const app = await setup(t);
	const s = app.session();
	await s.start();
	await writeFile(join(app.dir, "codex", "credits-connection"), "browse:0000000000000000");
	const failure = t.mock.method(s.ui, "notify", () => { throw new Error("notification unavailable"); });
	await s.command();
	await t.waitFor(() => assert.ok(failure.mock.callCount() > 0));
});

test("Platform login returns before the backend, ignores duplicates and can be cancelled", async t => {
	const app = await setup(t);
	const s = app.session();
	await s.start();
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	await writeFile(join(app.dir, "codex", "credits-connection"), "browse:0000000000000000");
	app.respond(async url => {
		await gate;
		return Response.json(url.endsWith("/wham/usage") ? { account_id: "acct" } : { credits: [] });
	});
	try {
		const result = await Promise.race([
			s.command("credits").then(() => "returned"),
			new Promise(resolve => setTimeout(() => resolve("blocked"), 100)),
		]);
		assert.equal(result, "returned");
		await t.waitFor(() => assert.equal(app.refreshes(), 2));
		assert.deepEqual(s.completions(), ["credits", "fast", "reset"]);
		s.choose("Keep checking");
		await s.command("credits");
		assert.equal(s.notifications.filter(n => n.includes("Checking Platform")).length, 1);
		s.choose("Cancel check");
		await s.command("credits");
		assert.match(s.notifications.at(-1)!, /Cancelled/);
	} finally {
		release();
	}
	// Cancellation releases the in-flight request without publishing a new widget.
	await t.waitFor(async () => assert.ok(!(await readdir(join(app.dir, "codex"))).includes("usage.lock")));
	assert.match(s.notifications.at(-1)!, /Cancelled/);
});

test("disconnected sessions skip benefit queries and offer only explicit opt-in", async t => {
	const app = await setup(t);
	let links = 0;
	app.respond(url => {
		if (url.includes("/product-account-links/")) links++;
		if (url.endsWith("/wham/usage")) return Response.json({ account_id: "acct" });
		return Response.json({ credits: [] });
	});
	const s = app.session();
	await s.start();
	assert.doesNotMatch(s.widget()![0], /Credit/);
	const menu = t.mock.method(s.ui, "select", async (_title: string, options: string[]) => {
		assert.deepEqual(options, ["Cancel", "Connect Chrome"]);
		return options[0];
	});
	const connection = await creditConnection();
	const refreshes = app.refreshes();
	const notices = s.notifications.length;
	for (let i = 0; i < 2; i++) await s.command("credits");
	assert.equal(menu.mock.callCount(), 2);
	assert.equal(app.refreshes(), refreshes);
	assert.equal(s.notifications.length, notices, "default must not start a Chrome check");
	assert.deepEqual(await creditConnection(), connection);
	await s.command();
	assert.equal(links, 0);
	assert.doesNotMatch(s.widget()![0], /Credit/);
	assert.doesNotMatch(s.notifications.at(-1)!, /API credits/i);
});

async function spentSession(t: TestContext) {
	const app = await setup(t);
	let table = "";
	let pause: ((signal: AbortSignal) => Promise<void>) | undefined;
	const chrome = {
		calls: 0,
		set(value: string) { table = value; },
		pause() {
			const read = Promise.withResolvers<AbortSignal>();
			const gate = Promise.withResolvers<void>();
			pause = signal => { read.resolve(signal); return gate.promise; };
			return { started: read.promise, release: gate.resolve };
		},
	};
	app.events.on("openai:platform-grants:v2", (offer: any) => offer(async (org: string, signal: AbortSignal) => {
		chrome.calls++;
		await pause?.(signal);
		return { org, tables: [table.split("\n").map(row => row.split("\t"))] };
	}));
	const header = "Received\tState\tBalance\tExpires\n";
	const spent = header + "Oct 24, 2026\tInactive\t$0.00 / $100.00\tNov 24, 2026";
	chrome.set(spent);
	let expires = "2026-11-24T12:00:00Z";
	let usage = 0, redeemed = false;
	app.respond(url => {
		if (url.includes("/benefits/")) return Response.json({ benefit: { currency: "USD", expires_at: expires, period_credit_amount_usd: "100" } });
		if (url.includes("/product-account-links/")) return Response.json({ links: [
			{ source_account_id: "acct", destination_type: "api_org", state: "active", destination_account_id: "org-1" },
		] });
		if (url.endsWith("/wham/usage")) return Response.json({ account_id: "acct",
			rate_limit: { primary_window: { used_percent: ++usage, limit_window_seconds: 18_000 } } });
		if (url.endsWith("/consume")) { redeemed = true; return Response.json({ code: "reset" }); }
		if (url.endsWith("/rate-limit-reset-credits")) return Response.json({ credits: redeemed ? [] : [{ id: "card", status: "available" }] });
		return Response.json({ credits: [] });
	});
	const first = app.session();
	await first.start();
	first.choose("Connect Chrome");
	await first.command("credits");
	await t.waitFor(() => assert.match(first.notifications.at(-1)!, /API credits \$0\.00/));
	assert.doesNotMatch(first.widget()![0], /Credit|\$0/);
	assert.equal(chrome.calls, 1);
	return { app, first, chrome, header, spent, usage: () => usage, renew: () => { expires = "2026-12-24T12:00:00Z"; } };
}

function checkReset(session: { notifications: string[]; levels: string[] }, remaining: number) {
	assert.equal(session.levels.at(-1), "info");
	const message = session.notifications.at(-1)!;
	// Prefer the balance field. A counted unit must not be another field's value (e.g. "Next grant: 2 reset cards").
	const balance = message.match(/\b(?:cards?|resets)\s*[:=]\s*(\d+)\b(?!\.\d|\s*%)/i)
		?? message.match(/(?<![:=]\s*)\b(\d+)\s+(?:reset\s+)?cards?\b/i);
	assert.equal(balance?.[1], String(remaining), message);
}

test("spent grants stay hidden across sessions and quota resets without rechecking Chrome", async t => {
	const { app, first, chrome, usage } = await spentSession(t);
	const checkedAt = app.now();
	const initialUsage = usage();

	app.advance(8 * 60_000);
	await first.tick();
	assert.doesNotMatch(first.widget()![0], /Credit|\$0/);
	app.advance(60_000);
	const second = app.session();
	await second.start();
	app.advance(60_000);
	await second.turn();
	assert.equal(usage(), initialUsage + 3);
	await t.waitFor(() => assert.match(second.widget()![0], new RegExp("5h [━┃]+ " + usage() + "%")));
	assert.doesNotMatch(second.widget()![0], /Credit|\$0/);
	assert.equal(chrome.calls, 1);
	const saved = JSON.parse(await readFile(join(app.dir, "codex", "usage.json"), "utf8"));
	assert.equal(saved.view.apiCredits.snapshot.checkedAt, checkedAt);

	t.mock.method(first.ui, "select", async (_title: string, options: string[]) => options.at(-1));
	await first.command("reset");
	checkReset(first, 0);
	assert.equal(usage(), initialUsage + 4);
	assert.equal(chrome.calls, 1);
});

function providerToken(account: string) {
	const payload = { "https://api.openai.com/auth": { chatgpt_account_id: account } };
	return `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
}

for (const change of [
	"switch before", "logout before", "switch after", "provider switch after",
	"switch during verification", "different usage", "token renewal",
]) {
	test(`reset identity: ${change}`, async t => {
		const app = await setup(t);
		const s = app.session();
		const login = (accountId?: string) => writeFile(join(app.dir, "auth.json"), JSON.stringify(
			accountId ? { "openai-codex": { accountId, access: "replacement" } } : {},
		));
		// A cached provider token must not override a change in the login file.
		if (change === "switch before") app.setProviderAuth(async () => ({ auth: { apiKey: providerToken("acct") } }));
		let confirmation = "";
		t.mock.method(s.ui, "select", async (title: string, options: string[]) => {
			if (!options.includes("Confirm")) return options[0];
			assert.equal(options[0], "Cancel");
			confirmation = title;
			if (change === "switch before") await login("other");
			if (change === "logout before") await login();
			if (change === "token renewal") await login("acct");
			return "Confirm";
		});
		const consumed: string[] = [];
		let renewed = false;
		app.respond(async (url, init) => {
			if (url.endsWith("/consume")) {
				consumed.push(JSON.parse(String(init?.body)).credit_id);
				renewed = new Headers(init?.headers).get("Authorization") === "Bearer replacement";
				if (change === "switch after") await login("other");
				if (change === "provider switch after") app.setProviderAuth(async () => ({ auth: { apiKey: providerToken("other") } }));
				return Response.json({ code: "reset" });
			}
			if (url.endsWith("/wham/usage")) {
				if (change === "switch during verification") await login("other");
				return Response.json({ account_id: change === "different usage" ? "other" : undefined,
					rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 18000 } } });
			}
			const cards = ["card", "next", "last"].map(id => ({ id, status: "available" }));
			return Response.json({ credits: cards.filter(card => !consumed.includes(card.id)) });
		});
		await s.command("reset");
		const before = change.endsWith("before");
		assert.deepEqual(consumed, before ? [] : ["card"]);
		if (change === "token renewal") {
			assert.ok(renewed);
			const { view } = JSON.parse(await readFile(join(app.dir, "codex", "usage.json"), "utf8"));
			assert.equal(view.usage.rate_limit.primary_window.used_percent, 0);
			assert.equal(view.resets, 2);
			checkReset(s, view.resets);
		} else {
			assert.equal(s.levels.at(-1), "warning");
			assert.match(s.notifications.at(-1)!, before ? /cancel.*\/codex reset/i : /verify.*original account/i);
		}
		assert.match(confirmation, /account #[a-f0-9]+/i);
		assert.doesNotMatch([confirmation, ...s.notifications].join(" "), /acct|test-token|replacement/);
	});
}

const privateDetail = "private-body acct test-token private-card https://private.invalid";
function checkRedacted(text: string) {
	assert.doesNotMatch(text, /private-|acct|test-token|https?:\/\/|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i);
}

test("quota and card lookup failures retain separate HTTP statuses without disclosing the response", async t => {
	const app = await setup(t);
	const s = app.session();
	await s.trigger.start(false);
	let posts = 0;
	app.respond((url, init) => {
		if (init?.method === "POST") posts++;
		return new Response(privateDetail, { status: url.endsWith("/usage") ? 429 : 503 });
	});
	let query!: (flow: { account: string }) => Promise<string>;
	app.events.emit("pi:command:v1", { name: "codex.quota", offer: (run: typeof query) => { query = run; } });
	const report = await query({ account: accountKey("acct") });
	await s.command();
	for (const message of [report, s.notifications.at(-1)!]) {
		assert.match(message, /(?:5h|limits).*429/i);
		assert.match(message, /reset.*503/i);
		checkRedacted(message);
	}
	assert.equal(posts, 0);
});

for (const stage of ["list", "recheck"]) {
	test(`reset card ${stage} rejection stops before redemption without claiming the card changed`, async t => {
		const app = await setup(t);
		const s = app.session();
		let confirmed = false, posts = 0;
		t.mock.method(s.ui, "select", async (_title: string, options: string[]) => {
			confirmed = options.includes("Confirm");
			return options.at(-1);
		});
		app.respond((_url, init) => {
			if (init?.method === "POST") posts++;
			if (stage === "list" || confirmed) return new Response(privateDetail, { status: confirmed ? 401 : 429 });
			return Response.json({ credits: [{ id: "private-card", status: "available" }] });
		});
		await s.command("reset");
		assert.equal(confirmed, stage === "recheck");
		assert.equal(posts, 0);
		const message = s.notifications.at(-1)!;
		assert.match(message, confirmed ? /(?:recheck|verif).*401/i : /reset.*429/i);
		if (confirmed) assert.match(message, /\/login/);
		assert.doesNotMatch(message, /card changed|Reset applied|outcome unknown/i);
		checkRedacted(message);
	});
}

for (const [failure, reason] of [
	["disconnect", /request|network|connection/i], ["server error", /503/], ["invalid response", /invalid response/i],
	["timeout", /timeout|timed out/i], ["invalid JSON", /invalid JSON/i],
] as const) {
	test(`lost redemption result (${failure}) warns and rechecks without repeating the POST`, async t => {
		const app = await setup(t);
		const s = app.session();
		t.mock.method(s.ui, "select", async (_title: string, options: string[]) => options.at(-1));
		const attempts: RequestInit[] = [];
		let lists = 0, usages = 0;
		app.respond((url, init) => {
			if (url.endsWith("/consume")) {
				attempts.push(init!);
				if (failure === "disconnect") throw Error(privateDetail);
				if (failure === "server error") return new Response(privateDetail, { status: 503 });
				if (failure === "timeout") throw new DOMException(privateDetail, "TimeoutError");
				if (failure === "invalid JSON") return new Response(privateDetail);
				return Response.json({ code: privateDetail });
			}
			if (url.endsWith("/rate-limit-reset-credits")) {
				lists++;
				return Response.json({ credits: Array.from({ length: attempts.length ? 1 : 2 }, (_, id) => ({ id: String(id), status: "available" })) });
			}
			if (url.endsWith("/wham/usage")) {
				usages++;
				return Response.json({ rate_limit: { primary_window: { used_percent: 2, limit_window_seconds: 18_000 } } });
			}
			return Response.json({ events: [] });
		});
		await s.command("reset");
		assert.equal(s.levels.at(-1), "warning");
		const message = s.notifications.join(" ");
		assert.match(message, /outcome unknown/i);
		assert.match(message, /redemption|POST/i);
		assert.match(message, reason);
		assert.doesNotMatch(message, /Reset applied|no reset (?:was )?used|try again/i);
		checkRedacted(message);
		assert.deepEqual([attempts.length, lists, usages], [1, 3, 1]);
		assert.equal(attempts[0].method, "POST");
		assert.equal(attempts[0].redirect, "error");
		assert.match(s.widget()![0], /2%.*1 reset/);
	});
}

for (const status of [403, 429]) {
	test(`redemption rejection ${status} reports the status without claiming the card was used or unused`, async t => {
		const app = await setup(t);
		const s = app.session();
		t.mock.method(s.ui, "select", async (_title: string, options: string[]) => options.at(-1));
		let posts = 0;
		app.respond((url, init) => {
			if (init?.method === "POST") {
				posts++;
				return new Response(privateDetail, { status });
			}
			if (url.endsWith("/rate-limit-reset-credits"))
				return Response.json({ credits: [{ id: "example", status: "available" }] });
			return Response.json({ events: [] });
		});
		await s.command("reset");
		const message = s.notifications.join(" ");
		assert.equal(posts, 1);
		assert.match(message, /reject/i);
		assert.ok(message.includes("HTTP " + status));
		assert.match(message, /not confirmed|unconfirmed/i);
		assert.doesNotMatch(message, /Reset applied|no reset (?:was )?used|try again/i);
		checkRedacted(message);
	});
}

test("redemption feedback preserves both POST and verification failures and blocks a second POST", async t => {
	const app = await setup(t);
	const s = app.session();
	t.mock.method(s.ui, "select", async (_title: string, options: string[]) => options.at(-1));
	let posts = 0, lists = 0;
	app.respond((url, init) => {
		if (init?.method === "POST") {
			posts++;
			return new Response(privateDetail, { status: 503 });
		}
		if (url.endsWith("/usage")) return new Response(privateDetail, { status: 429 });
		if (url.endsWith("/rate-limit-reset-credits") && ++lists === 3) return new Response(privateDetail);
		return Response.json({ credits: [{ id: "private-card", status: "available" }] });
	});
	await s.command("reset");
	const message = s.notifications.at(-1)!;
	assert.equal(posts, 1);
	assert.match(message, /outcome unknown/i);
	assert.match(message, /(?:redemption|POST).*503/i);
	assert.match(message, /(?:limits|5h).*429/i);
	assert.match(message, /reset cards.*invalid JSON/i);
	assert.doesNotMatch(message, /Reset applied|no reset (?:was )?used|try again/i);
	await s.command("reset");
	assert.equal(posts, 1);
	assert.match(s.notifications.at(-1)!, /Not retried/i);
	checkRedacted(s.notifications.join(" "));
});

test("an acknowledged redemption with a failed follow-up check remains unverified", async t => {
	const app = await setup(t);
	const s = app.session();
	t.mock.method(s.ui, "select", async (_title: string, options: string[]) => options.at(-1));
	let posts = 0;
	app.respond(url => {
		if (url.endsWith("/consume")) {
			posts++;
			return Response.json({ code: "reset" });
		}
		return posts ? new Response(privateDetail, { status: 500 }) : Response.json({ credits: [{ id: "one", status: "available" }] });
	});
	await s.command("reset");
	assert.equal(posts, 1);
	assert.match(s.notifications[0], /unknown/);
	assert.equal(s.levels.at(-1), "warning");
	assert.match(s.notifications.at(-1)!, /Could not verify/);
	assert.match(s.notifications.at(-1)!, /(?:limits|5h).*500/i);
	assert.match(s.notifications.at(-1)!, /reset cards.*500/i);
	checkRedacted(s.notifications.at(-1)!);
});

test("/codex detects a top-up and resumes automatic balance checks", async t => {
	const { app, first, chrome, spent } = await spentSession(t);
	chrome.set(spent + "\nNov 10, 2026\tAvailable\t$5.00 / $5.00\t-");
	await first.command();
	await t.waitFor(() => assert.match(first.widget()![0], /\$5\/\$105/));
	assert.equal(chrome.calls, 2);
	chrome.set(spent);
	app.advance(60_000);
	await first.turn();
	assert.equal(chrome.calls, 3);
	assert.doesNotMatch(first.widget()![0], /Credit|\$0/);
});

test("renewal resumes checks even if the new grant hasn't posted yet", async t => {
	const { app, first, chrome, header, renew } = await spentSession(t);
	renew();
	app.advance(60_000);
	await first.turn();
	assert.equal(chrome.calls, 2);
	chrome.set(header + "Nov 24, 2026\tAvailable\t$100.00 / $100.00\tDec 24, 2026");
	app.advance(60_000);
	await first.turn();
	assert.match(first.widget()![0], /\$100\/\$100/);
	assert.equal(chrome.calls, 3);
});

test("another provider's credential update leaves the authorized balance check running", async t => {
	const {app, first, chrome, header} = await spentSession(t);
	chrome.set(header + "Oct 24, 2026\tAvailable\t$75.00 / $100.00\tNov 24, 2026");
	const read = chrome.pause();
	await first.command();
	const signal = await read.started;
	try {
		const path = join(app.dir, "auth.json");
		const auth = JSON.parse(await readFile(path, "utf8"));
		await writeFile(path, JSON.stringify({...auth, other:{access:"refreshed"}}));
		await first.trigger.turn();
		assert.ok(!signal.aborted);
	} finally { read.release(); }
	await t.waitFor(() => assert.match(first.widget()![0], /\$75/));
});

for (const action of ["disconnect here", "disconnect elsewhere", "logout", "reload"]) {
	test(`${action} interrupts an active grants reader before it replies`, async t => {
		const { app, first, chrome, header } = await spentSession(t);
		const other = app.session();
		await other.start();
		chrome.set(header + "Oct 24, 2026\tAvailable\t$75.00 / $100.00\tNov 24, 2026");
		const read = chrome.pause();
		await first.command();
		const signal = await read.started;
		let done;
		try {
			if (action.startsWith("disconnect")) {
				const session = action === "disconnect here" ? first : other;
				session.choose("Disconnect Chrome");
				done = session.command("credits");
			} else if (action === "logout") await unlink(join(app.dir, "auth.json"));
			else await first.shutdown();
			await t.waitFor(() => assert.ok(signal.aborted));
		} finally {
			read.release();
			await done;
		}
		await t.waitFor(async () => assert.ok(!(await readdir(join(app.dir, "codex"))).includes("usage.lock")));
		for (const session of [first, other]) assert.doesNotMatch(session.widget()?.[0] ?? "", /\$75/);
		assert.equal(chrome.calls, 2);
	});
}

for (const otherSession of [false, true]) {
	test(`cancelling a balance check does not consume a manual refresh in ${otherSession ? "another" : "the same"} session`, async t => {
		const { app, first, chrome, header } = await spentSession(t);
		const live = otherSession ? app.session() : first;
		if (otherSession) await live.start();
		chrome.set(header + "Oct 24, 2026\tAvailable\t$75.00 / $100.00\tNov 24, 2026");
		const read = chrome.pause();
		first.choose("Check balance");
		await first.command("credits");
		await read.started;
		try {
			await live.command();
			first.choose("Cancel check");
			await first.command("credits");
		} finally {
			read.release();
		}
		await t.waitFor(() => assert.match(live.widget()![0], /\$75/));
		assert.ok(chrome.calls <= 3);
	});
}

test("a queued Connect cannot re-authorize after another session connects then disconnects", async t => {
	const { app, first, chrome } = await spentSession(t);
	first.choose("Disconnect Chrome");
	await first.command("credits");
	const other = app.session();
	await other.start();
	const read = chrome.pause();
	first.choose("Connect Chrome");
	await first.command("credits");
	await read.started;
	try {
		other.choose("Connect Chrome");
		await other.command("credits");
	} finally {
		read.release();
	}
	await t.waitFor(() => assert.match(first.notifications.at(-1)!, /API credits/));
	first.choose("Disconnect Chrome");
	await first.command("credits");
	await t.waitFor(() => assert.ok(other.notifications.length > 1));
	assert.equal(chrome.calls, 2);
	assert.equal((await creditConnection()).id, "");
});

test("removing the reader disables Chrome without affecting quota or revocation", async t => {
	const {app, first, chrome, usage} = await spentSession(t);
	app.events.clear();
	const before = usage();
	first.choose("Check balance");
	await first.command("credits");
	await t.waitFor(() => assert.equal(first.levels.at(-1), "warning"));
	assert.equal(usage(), before + 1);
	assert.doesNotMatch(first.widget()![0], /\$/);
	first.choose("Disconnect Chrome");
	await first.command("credits");
	assert.equal((await creditConnection()).id, "");
	assert.equal(chrome.calls, 1);
});

test("the connected default checks balance, hides stale data on failure and retries next turn", async t => {
	const { app, first, chrome, header } = await spentSession(t);
	const connection = await creditConnection();
	chrome.set("unreadable");
	t.mock.method(first.ui, "select", async (_title: string, choices: string[]) => choices[0]);
	await first.command("credits");
	await t.waitFor(() => assert.match(first.notifications.at(-1)!, /Could not verify/));
	assert.equal(chrome.calls, 2);
	assert.deepEqual(await creditConnection(), connection);
	assert.doesNotMatch(first.widget()![0], /\$0/);
	chrome.set(header + "Oct 24, 2026\tAvailable\t$1.00 / $100.00\tNov 24, 2026");
	app.advance(60_000);
	await first.turn();
	assert.match(first.widget()![0], /\$1\/\$100/);
});

test("speed menu starts at Standard; escape and selecting the current tier leave settings untouched", async t => {
	const app = await setup(t);
	const s = app.session();
	const path = join(app.dir, "codex", "settings.json");
	const answers = [undefined, "Standard"];
	t.mock.method(s.ui, "select", async (title: string, options: string[]) => {
		const answer = answers.shift();
		assert.match(title, /current: Standard/);
		assert.match(title, /all sessions.*Codex Fast: 2×–2\.5× included usage/);
		assert.deepEqual(options, ["Standard", "Fast", "Ultrafast"]);
		return answer;
	});
	for (let i = 0; i < 2; i++) {
		await s.command("fast");
		assert.equal(s.request(), undefined);
		await assert.rejects(readFile(path), { code: "ENOENT" });
	}
	assert.equal(answers.length, 0);
});

test("Enter keeps the saved speed, including during fallback and concurrent updates", async t => {
	const app = await setup(t);
	const s = app.session();
	const file = join(app.dir, "codex", "settings.json");
	await s.start();
	// Direct switch without secondary confirmation for Fast and Ultrafast.
	for (const [speed, tier] of [["Fast", "priority"], ["Ultrafast", "ultrafast"]]) {
		const select = t.mock.method(s.ui, "select", async (_title: string, _options: string[]) => speed);
		await s.command("fast");
		assert.equal(select.mock.callCount(), 1, `${speed} switches directly without confirmation`);
		select.mock.restore();
		assert.equal(s.request()?.service_tier, tier);

		// Reopen on the effective tier; pressing Enter or repeated Enter keeps saved preference.
		const enter = t.mock.method(s.ui, "select", async (_title: string, options: string[]) => options[0]);
		await s.command("fast");
		await s.command("fast");
		assert.equal(enter.mock.calls[0].arguments[1][0], speed);
		assert.equal(enter.mock.calls[1].arguments[1][0], speed);
		assert.equal(s.request()?.service_tier, tier);

		// During Ultrafast → Fast fallback on gpt-6.3-astra, default is no-op; plain "Fast" is offered to save.
		if (speed === "Ultrafast") {
			s.switchModel("gpt-6.3-astra");
			await s.command("fast");
			await s.command("fast");
			assert.deepEqual(enter.mock.calls[2].arguments[1], ["Fast (fallback; keep Ultrafast)", "Standard", "Fast", "Ultrafast (unavailable)"]);
			assert.equal(enter.mock.calls[3].arguments[1][0], "Fast (fallback; keep Ultrafast)");
			assert.equal(s.request()?.service_tier, "priority");
			assert.equal(JSON.parse(await readFile(file, "utf8")).speed, "Ultrafast");
		}

		// During fallback to Standard on unknown model, default is no-op; repeated Enter preserves saved speed.
		s.switchModel("unknown");
		await s.command("fast");
		await s.command("fast");
		assert.equal(enter.mock.calls.at(-1)!.arguments[1][0], `Standard (fallback; keep ${speed})`);
		assert.ok(enter.mock.calls.at(-1)!.arguments[1].includes("Standard"));
		assert.equal(s.request(), undefined);
		assert.equal(JSON.parse(await readFile(file, "utf8")).speed, speed);

		// Returning to a supported model recovers automatically.
		s.switchModel("gpt-6.2-astra");
		assert.equal(s.request()?.service_tier, tier);
		enter.mock.restore();
	}

	// Explicitly saving the fallback speed from the local menu works without a model tool.
	s.switchModel("gpt-6.3-astra");
	s.choose("Fast");
	await s.command("fast");
	assert.equal(JSON.parse(await readFile(file, "utf8")).speed, "Fast");
	assert.equal(s.request()?.service_tier, "priority");

	// Restore Ultrafast on gpt-6.2-astra, then simulate a concurrent update while menu is open.
	s.switchModel("gpt-6.2-astra");
	s.choose("Ultrafast");
	await s.command("fast");
	const concurrent = t.mock.method(s.ui, "select", async (_title: string, options: string[]) => {
		assert.equal(options[0], "Ultrafast");
		await writeFile(file, JSON.stringify({ speed: "Fast" }) + "\n");
		return options[0];
	});
	await s.command("fast");
	assert.equal(JSON.parse(await readFile(file, "utf8")).speed, "Fast");
	assert.match(s.notifications.at(-1)!, /No changes made.*saved: Fast/);
	concurrent.mock.restore();
});

test("fast toggles the animated title and priority tier without fetching quota", async (t) => {
	const app = await setup(t);
	const s = app.session();
	await s.start();
	const standard = s.widget()![0];
	assert.equal(app.animations(), 0);
	s.choose("Fast");
	await s.command("fast");
	const animated = s.widget()![0];
	assert.match(animated, /\x1b\[38;2;/);
	assert.ok(app.animations() > 0, "the fast title starts the animation timer");
	assert.equal(animated.replace(/\x1b\[[0-9;]+m/g, ""), standard);
	assert.deepEqual(s.request("openai-codex", "openai-codex-responses"), { stream: true, service_tier: "priority" });
	// Channel-specific support: legacy API-only models are accelerated on openai API, NOT openai-codex.
	assert.deepEqual(s.request("openai", "openai-responses", { model: "gpt-5.5" }), { model: "gpt-5.5", service_tier: "priority" });
	assert.deepEqual(s.request("openai", "openai-responses", { model: "gpt-4.1" }), { model: "gpt-4.1", service_tier: "priority" });
	assert.equal(s.request("openai-codex", "openai-codex-responses", { model: "gpt-5.5" }), undefined);
	assert.equal(s.request("openai-codex", "openai-codex-responses", { model: "gpt-4.1" }), undefined);
	assert.equal(s.request("other", "openai-responses"), undefined);
	// Status distinguishes Codex vs API pricing ranges honestly (no unqualified "API Fast 2× Standard").
	s.choose("Fast");
	await s.command("fast");
	assert.match(s.notifications.at(-1)!, /Codex Fast: 2×–2\.5× included usage/);
	s.switchModel("gpt-5.5", "openai", "openai-responses");
	s.choose("Fast");
	await s.command("fast");
	assert.match(s.notifications.at(-1)!, /API Fast: ~1\.67×–2\.5× Standard/);
	s.switchModel("gpt-6.2-astra", "openai-codex", "openai-codex-responses");
	s.choose("Standard");
	await s.command("fast");
	assert.equal(s.request("openai", "openai-responses"), undefined);
	assert.equal(s.widget()![0], standard);
	assert.equal(app.refreshes(), 1);
});

test("startup and cross-session fallback notify once without repeated spam", async t => {
	const app = await setup(t);
	const dir = join(app.dir, "codex");
	await mkdir(dir, { recursive: true });
	const file = join(dir, "settings.json");
	await writeFile(file, JSON.stringify({ speed: "Ultrafast" }));

	// Startup fallback without model_select event:
	const startup = app.session();
	startup.switchModel("gpt-6.3-astra");
	startup.notifications.length = 0;
	await startup.start();
	const startupFallback = startup.notifications.filter(n => /Ultrafast unavailable.*Using Fast/.test(n));
	assert.equal(startupFallback.length, 1);
	assert.equal(startup.request()?.service_tier, "priority");
	// Redundant menu open / Enter does not emit another fallback notification spam.
	const enter = t.mock.method(startup.ui, "select", async (_title: string, options: string[]) => options[0]);
	await startup.command("fast");
	enter.mock.restore();
	assert.equal(startup.notifications.filter(n => /Ultrafast unavailable.*Using Fast/.test(n)).length, 1);

	// Cross-session fallback update arriving via settings.json without model_select event:
	await writeFile(file, JSON.stringify({ speed: "Standard" }));
	const watcher = app.session();
	watcher.switchModel("gpt-6.3-astra");
	await watcher.start();
	watcher.notifications.length = 0;
	await writeFile(file, JSON.stringify({ speed: "Ultrafast" }));
	await t.waitFor(() => {
		assert.equal(watcher.request()?.service_tier, "priority");
		assert.equal(watcher.notifications.filter(n => /Ultrafast unavailable.*Using Fast/.test(n)).length, 1);
	});
	// Rewrite identical file: still no duplicate notice.
	await writeFile(file, JSON.stringify({ speed: "Ultrafast" }) + "\n");
	await new Promise(r => setTimeout(r, 80));
	assert.equal(watcher.notifications.filter(n => /Ultrafast unavailable.*Using Fast/.test(n)).length, 1);
});

test("Ultrafast steps down Ultrafast → Fast → Standard and recovers without rewriting preference", async t => {
	const app = await setup(t);
	const s = app.session();
	const file = join(app.dir, "codex", "settings.json");
	await s.start();
	const standard = s.widget()![0];
	s.choose("Ultrafast");
	await s.command("fast");
	assert.deepEqual(s.request(), { stream: true, service_tier: "ultrafast" });
	assert.match(s.widget()![0], /\x1b\[38;2;[\d;]+m✦/);
	assert.match(s.widget()![0].replace(/\x1b\[[0-9;]+m/g, ""), /^Codex✦ │/);
	// Request targeting gpt-6.3-astra steps down to Fast (priority), never upgrades or uses ultrafast.
	assert.deepEqual(s.request("openai", "openai-responses", { model: "gpt-6.3-astra" }), { model: "gpt-6.3-astra", service_tier: "priority" });
	assert.equal(s.request("other", "openai-responses"), undefined);
	assert.equal(s.request("openai", "openai-completions"), undefined);
	// Switching to gpt-6.3-astra steps down to Fast and shows gradient Codex (without ✦).
	s.switchModel("gpt-6.3-astra");
	assert.deepEqual(s.request(), { stream: true, service_tier: "priority" });
	assert.match(s.widget()![0], /\x1b\[38;2;/);
	assert.equal(s.widget()![0].replace(/\x1b\[[0-9;]+m/g, ""), standard);
	assert.match(s.notifications.at(-1)!, /Ultrafast unavailable.*Using Fast; saved speed unchanged/);
	s.choose("Ultrafast (unavailable)");
	await s.command("fast");
	assert.match(s.notifications.at(-1)!, /No changes.*current: Fast \(fallback from Ultrafast\); saved: Ultrafast/);
	assert.equal(s.request()?.service_tier, "priority");
	assert.equal(JSON.parse(await readFile(file, "utf8")).speed, "Ultrafast");
	// Switching to unknown steps down further to Standard and keeps preference.
	s.switchModel("unknown");
	assert.equal(s.request(), undefined);
	assert.equal(s.widget()![0], standard);
	assert.match(s.notifications.at(-1)!, /Ultrafast unavailable.*Using Standard; saved speed unchanged/);
	assert.equal(JSON.parse(await readFile(file, "utf8")).speed, "Ultrafast");
	for (const id of ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-astra", "gpt-6.2-astra-2026-11-01"]) {
		s.switchModel(id);
		assert.equal(s.request("openai", "openai-responses").service_tier, "ultrafast");
		assert.match(s.widget()![0], /✦/);
	}
	assert.equal(app.refreshes(), 1);
});

test("existing Fast users can change speed, keep the current choice, and restore Standard across sessions", async t => {
	const app = await setup(t);
	const dir = join(app.dir, "codex");
	await mkdir(dir, { recursive: true });
	const path = join(dir, "settings.json");
	await writeFile(path, JSON.stringify({ speed: "Fast" }));
	const first = app.session();
	await first.start();
	assert.equal(first.request().service_tier, "priority");
	first.choose("Fast");
	await first.command("fast");
	assert.equal(first.request().service_tier, "priority");
	first.choose("Ultrafast");
	await first.command("fast");
	const second = app.session();
	await second.start();
	assert.equal(second.request().service_tier, "ultrafast");
	second.switchModel("gpt-6.3-astra");
	assert.equal(second.request().service_tier, "priority");
	second.choose("Standard");
	await second.command("fast");
	assert.equal(second.request(), undefined);
	second.choose("Fast");
	await second.command("fast");
	const third = app.session();
	await third.start();
	assert.equal(third.request("openai", "openai-responses").service_tier, "priority");
	third.switchModel("unknown");
	assert.equal(third.request(), undefined);
	third.choose("Fast (unavailable)");
	await third.command("fast");
	third.switchModel("gpt-6.2-astra");
	third.choose("Standard");
	await third.command("fast");
	const last = app.session();
	await last.start();
	assert.equal(last.request(), undefined);
	assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { speed: "Standard" });
});

test("open sessions follow speed changes across atomic replacements without polling quota", async t => {
	const app = await setup(t);
	const [a, b, limited, headless] = [app.session(), app.session(), app.session(), app.session()];
	await a.start();
	await b.start();
	await limited.start();
	await headless.trigger.start(false);
	limited.switchModel("gpt-6.3-astra");
	const standard = b.widget()![0];
	const refreshes = app.refreshes();
	a.choose("Fast");
	await a.command("fast");
	await t.waitFor(() => {
		assert.equal(b.request()?.service_tier, "priority");
		assert.match(b.widget()![0], /\x1b\[38;2;/);
		assert.equal(limited.request()?.service_tier, "priority");
		assert.equal(headless.request()?.service_tier, "priority");
	});
	b.choose("Ultrafast");
	await b.command("fast");
	await t.waitFor(() => {
		assert.equal(a.request()?.service_tier, "ultrafast");
		assert.match(a.widget()![0], /✦/);
		assert.equal(limited.request()?.service_tier, "priority");
		assert.match(limited.widget()![0], /\x1b\[38;2;/);
		assert.equal(limited.widget()![0].replace(/\x1b\[[0-9;]+m/g, ""), standard);
		assert.equal(headless.request()?.service_tier, "ultrafast");
	});
	await b.shutdown();
	limited.choose("Standard");
	await limited.command("fast");
	await t.waitFor(() => {
		assert.equal(a.request(), undefined);
		assert.equal(a.widget()![0], standard);
		assert.equal(headless.request(), undefined);
	});
	assert.equal(b.staleReads(), 0);
	assert.equal(b.widget(), undefined);
	assert.equal(headless.widget(), undefined);
	assert.equal(app.refreshes(), refreshes);
});

test("live settings changes fail closed on malformed, conflicting or deleted config", async t => {
	const app = await setup(t);
	const s = app.session();
	await s.trigger.start(false);
	const file = join(app.dir, "codex", "settings.json");
	for (const invalid of ['{"fast":true}', '{"speed":"unknown"}', '{"speed":"Standard","fast":true}', '{', undefined]) {
		await writeFile(file, '{"speed":"Fast"}');
		await t.waitFor(() => assert.equal(s.request()?.service_tier, "priority"));
		if (invalid === undefined) await unlink(file);
		else await writeFile(file, invalid);
		await t.waitFor(() => assert.equal(s.request(), undefined));
	}
	await s.command("fast");
	assert.match(s.notifications.at(-1)!, /interactive session/);
	assert.equal(app.refreshes(), 0);
});

test("idle sessions receive quota, cards and announcements without network, OAuth or writeback", async t => {
	const app = await setup(t);
	const a = app.session(), b = app.session();
	await a.start();
	await b.start();
	let authCalls = 0;
	app.setProviderAuth(async () => { authCalls++; return undefined; });
	const from = app.now() + 3600_000, through = from + 3600_000;
	app.advance(600_000);
	app.respond(url => {
		if (url.includes("aihot.news")) return Response.json({ schemaVersion: 1, events: [
			{ status: "announced", type: "direct_reset", estimate: { from: new Date(from), through: new Date(through) } },
		] });
		if (url.endsWith("/wham/usage")) return Response.json({ rate_limit: {
			primary_window: { used_percent: 63, limit_window_seconds: 18_000 },
			secondary_window: { used_percent: 14, limit_window_seconds: 604_800 },
		} });
		return Response.json({ credits: [{ status: "available", expires_at: new Date(from) }] });
	});
	const writes = t.mock.method(fs, "rename");
	await a.command();
	const plain = () => b.widget()![0].replace(/\x1b\[[0-9;]+m/g, "");
	await t.waitFor(() => assert.match(plain(), /63%.*14%.*1 reset.*reset /));
	assert.ok(plain().includes(formatResetWindow(from, through)));
	assert.equal(app.refreshes(), 2);
	assert.equal(authCalls, 1);
	assert.equal(writes.mock.calls.filter(c => String(c.arguments[1]).endsWith("usage.json")).length, 1);
	assert.deepEqual(b.notifications, []);
});

test("an idle session keeps its newest quota through snapshot rollback and the next turn", async t => {
	const app = await setup(t);
	const writer = app.session(), idle = app.session();
	await writer.start();
	await idle.start();
	const file = join(app.dir, "codex", "usage.json");
	const older = await readFile(file, "utf8");
	app.advance(10_000);
	app.use(71);
	await writer.command();
	await t.waitFor(() => assert.match(idle.widget()![0], /71%/));

	await writeFile(file, older);
	await idle.turn();
	assert.match(idle.widget()![0], /71%/);
	assert.equal(app.refreshes(), 2);
});

test("concurrent manual refreshes share one flight but the next explicit refresh goes to the backend", async t => {
	const app = await setup(t);
	const sessions = Array.from({ length: 6 }, () => app.session());
	for (const s of sessions) await s.start();
	const gate = Promise.withResolvers<void>();
	app.respond(async url => {
		await gate.promise;
		return Response.json(url.endsWith("/wham/usage")
			? { rate_limit: { primary_window: { used_percent: 91, limit_window_seconds: 18_000 } } }
			: { credits: [] });
	});
	const pending = sessions.map(s => s.command());
	await t.waitFor(() => assert.equal(app.refreshes(), 2));
	await new Promise(r => setTimeout(r, 75));
	assert.equal(app.refreshes(), 2);
	gate.resolve();
	await Promise.all(pending);
	assert.equal(app.refreshes(), 2);
	for (const s of sessions) {
		assert.match(s.widget()![0], /91%/);
		assert.match(s.notifications.at(-1)!, /limits refreshed/);
	}
	await sessions[0].command();
	assert.equal(app.refreshes(), 3);
});

test("overlapping manual refreshes also share the same-account 401 retry", async t => {
	const app = await setup(t);
	const a = app.session(), b = app.session();
	let authCalls = 0;
	const gate = Promise.withResolvers<void>();
	app.setProviderAuth(async () => ({ auth: { apiKey: ++authCalls <= 2 ? "expired" : "renewed" } }));
	app.respond(async (url, init) => {
		if (url.includes("aihot.news")) return Response.json({ events: [] });
		if (new Headers(init?.headers).get("Authorization") === "Bearer expired") {
			await gate.promise;
			return new Response("", { status: 401 });
		}
		return Response.json(url.endsWith("/wham/usage")
			? { rate_limit: { primary_window: { used_percent: 53, limit_window_seconds: 18_000 } } }
			: { credits: [] });
	});
	const pending = Promise.all([a.command(), b.command()]);
	await t.waitFor(() => assert.equal(authCalls, 2));
	await new Promise(r => setTimeout(r, 50));
	gate.resolve();
	await pending;
	assert.equal(app.refreshes(), 2);
	assert.equal(authCalls, 3);
	for (const s of [a, b]) assert.match(s.widget()![0], /53%/);
});

test("idle readers hide a disconnected balance, never query Chrome, and ignore stale account data", async t => {
	const { app, first, chrome, header } = await spentSession(t);
	const idle = app.session();
	await idle.start();
	chrome.set(header + "Oct 24, 2026\tAvailable\t$75.00 / $100.00\tNov 24, 2026");
	await first.command();
	await t.waitFor(() => assert.match(idle.widget()![0], /\$75/));
	assert.equal(chrome.calls, 2);
	const dir = join(app.dir, "codex");
	const saved = await readFile(join(dir, "usage.json"), "utf8");
	await writeFile(join(dir, "usage.json"), "{");
	await new Promise(r => setTimeout(r, 50));
	assert.match(idle.widget()![0], /\$75/);
	await unlink(join(dir, "credits-connection"));
	await t.waitFor(() => assert.doesNotMatch(idle.widget()![0], /\$75/));
	const auth = join(app.dir, "auth.json");
	await writeFile(auth, JSON.stringify({ "openai-codex": { access: "other", accountId: "other" } }));
	await t.waitFor(() => assert.equal(idle.widget(), undefined));
	await writeFile(join(dir, "usage.json"), saved);
	await new Promise(r => setTimeout(r, 50));
	assert.equal(idle.widget(), undefined);
	assert.equal(chrome.calls, 2);
});

test("a pre-redemption flight cannot replace the verification after a reset", async t => {
	const app = await setup(t);
	const a = app.session(), b = app.session();
	await a.start();
	await b.start();
	const gate = Promise.withResolvers<void>();
	let checks = 0, posts = 0;
	app.respond(async url => {
		if (url.endsWith("/consume")) {
			posts++;
			return Response.json({ code: "reset" });
		}
		if (url.endsWith("/wham/usage")) {
			if (++checks === 1) await gate.promise;
			const used_percent = checks === 1 ? 100 : 0;
			return Response.json({ rate_limit: { primary_window: { used_percent, limit_window_seconds: 18_000 } } });
		}
		return Response.json({ credits: posts ? [] : [{ status: "available", id: "reset-card" }] });
	});
	const before = a.command();
	await t.waitFor(() => assert.equal(checks, 1));
	t.mock.method(b.ui, "select", async (_title: string, options: string[]) => options.at(-1));
	const reset = b.command("reset");
	await t.waitFor(() => assert.equal(posts, 1));
	assert.equal(checks, 1);
	gate.resolve();
	await Promise.all([before, reset]);
	assert.equal(checks, 2);
	assert.equal(posts, 1);
	checkReset(b, 0);
	await t.waitFor(() => assert.match(a.widget()![0], / 0%$/));
	assert.equal(a.widget()![0], b.widget()![0]);
});

test("a new account replaces the old one in idle readers and subsequent updates keep flowing", async t => {
	const app = await setup(t);
	const first = app.session(), idle = app.session();
	await first.start();
	await idle.start();
	const auth = join(app.dir, "auth.json");
	await writeFile(auth, JSON.stringify({ "openai-codex": { access: "new", accountId: "new" } }));
	for (const pct of [42, 72]) {
		app.use(pct);
		await first.command();
		await t.waitFor(() => assert.match(idle.widget()![0], new RegExp(pct + "%")));
	}
	await unlink(auth);
	await t.waitFor(() => assert.equal(idle.widget(), undefined));
	assert.equal(app.refreshes(), 3);
});

test("logout clears the widget even while an older request is still pending", async t => {
	const app = await setup(t);
	const s = app.session();
	await s.start();
	assert.match(s.widget()![0], /38%/);
	const gate = Promise.withResolvers<void>();
	app.respond(async url => {
		await gate.promise;
		return Response.json(url.endsWith("/wham/usage") ? { plan_type: "pro" } : { credits: [] });
	});
	const pending = s.command();
	try {
		await t.waitFor(() => assert.equal(app.refreshes(), 2));
		await unlink(join(app.dir, "auth.json"));
		await t.waitFor(() => assert.equal(s.widget(), undefined));
	} finally {
		gate.resolve();
		await pending;
	}
	assert.equal(s.widget(), undefined);
});

test("sessions share one snapshot instead of each querying the backend", async (t) => {
	const app = await setup(t);
	const [first, second] = [app.session(), app.session()];
	await Promise.all([first.start(), second.start()]);
	assert.equal(app.refreshes(), 1);
	assert.match(first.widget()![0], /38%/);
	assert.match(second.widget()![0], /38%/);
	assert.deepEqual((await readdir(app.dir)).sort(), ["auth.json", "codex"]);
	assert.deepEqual((await readdir(join(app.dir, "codex"))).sort(), ["aihot.json", "usage.json"]);
	assert.equal((await fs.stat(join(app.dir, "codex"))).mode & 0o777, 0o700);
	assert.doesNotMatch(await readFile(join(app.dir, "codex", "usage.json"), "utf8"), /test-token|acct/);

	// Turns are throttled across sessions, not per session.
	app.use(40);
	app.advance(59_999);
	await second.turn();
	assert.equal(app.refreshes(), 1);
	app.advance(1);
	await second.turn();
	await first.turn();
	assert.equal(app.refreshes(), 2);
	assert.match(first.widget()![0], /40%/);

	// A poll reuses a snapshot that is less than a full period old.
	app.use(42);
	app.advance(240_000);
	await first.tick();
	assert.equal(app.refreshes(), 2);
	app.advance(60_000);
	await first.tick();
	assert.equal(app.refreshes(), 3);
	assert.match(first.widget()![0], /42%/);
});

test("/codex always queries the backend, and a crashed session's lock is taken over", async (t) => {
	const app = await setup(t);
	await mkdir(join(app.dir, "codex"));
	const lock = join(app.dir, "codex", "usage.lock");
	await mkdir(lock);
	await writeFile(join(lock, `${app.now() - 90_000}-2147483647-00000000-0000-4000-8000-000000000000`), "");
	const first = app.session();
	await first.start();
	assert.equal(app.refreshes(), 1);
	app.use(50);
	await first.command();
	assert.equal(app.refreshes(), 2);
	assert.match(first.widget()![0], /50%/);
	assert.match(first.notifications.at(-1)!, /limits refreshed/);
	const second = app.session();
	await second.start();
	assert.equal(app.refreshes(), 2);
	assert.match(second.widget()![0], /50%/);
});

test("a live refresh still owns its lock after 30 seconds", async t => {
	const app = await setup(t);
	const a = sharedRefresh<{ count: number }>("slow");
	const b = sharedRefresh<{ count: number }>("slow");
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let calls = 0;
	const fetcher = async () => {
		calls++;
		started.resolve();
		await release.promise;
		return { view: { count: calls } };
	};
	const first = a.refresh("acct", 60_000, fetcher);
	await started.promise;
	app.advance(35_000);
	const second = b.refresh("acct", 60_000, fetcher);
	await new Promise(resolve => setTimeout(resolve, 50));
	release.resolve();
	const results = await Promise.all([first, second]);
	assert.equal(calls, 1);
	assert.deepEqual(results.map(r => r.view?.count), [1, 1]);
});

test("a displaced refresher cannot publish a stale snapshot or release a replacement lock", async t => {
	const app = await setup(t);
	const lock = join(app.dir, "codex", "slow.lock");
	const replacement = String(app.now() + 1);
	await sharedRefresh("slow").refresh("acct", 0, async () => {
		await rm(lock, { recursive: true });
		await writeFile(lock, replacement);
		return { view: {} };
	});
	assert.equal(await readFile(lock, "utf8"), replacement);
	assert.deepEqual((await readdir(join(app.dir, "codex"))).sort(), ["slow.lock"]);
});

test("a non-directory at the lock path blocks refresh without being consumed", async t => {
	const app = await setup(t);
	const dir = join(app.dir, "codex"), lock = join(dir, "usage.lock");
	await mkdir(dir);
	const content = String(app.now() - 90_000);
	await writeFile(lock, content);
	const result = await sharedRefresh("usage").refresh("acct", 0, async () => assert.fail());
	assert.equal(result.fetched, false);
	assert.equal(await readFile(lock, "utf8"), content);
	assert.deepEqual(await readdir(dir), ["usage.lock"]);
});

test("delayed stale-lock cleanup cannot remove the winning refresher", async t => {
	const app = await setup(t);
	await mkdir(join(app.dir, "codex"));
	const lock = join(app.dir, "codex", "race.lock");
	const stale = app.now() - 90_000;
	// Even a still-live PID cannot keep an abandoned lease alive.
	await mkdir(lock);
	await writeFile(join(lock, `${stale}-${process.pid}-00000000-0000-4000-8000-000000000000`), "");
	const resume = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	let paused = false, resumed = false, calls = 0;
	t.mock.method(fs, "unlink", async (path: string) => {
		if (paused) return unlink(path);
		paused = true;
		await resume.promise;
		try { await unlink(path); } finally { resumed = true; }
	});
	const run = () => sharedRefresh("race").refresh("acct", 60_000, async () => {
		calls++;
		await finish.promise;
		return { view: { calls } };
	});
	const first = run();
	try {
		await t.waitFor(() => assert.ok(paused));
		const second = run();
		await t.waitFor(() => assert.equal(calls, 1));
		const winner = await readdir(lock);
		assert.equal(winner.length, 1);
		resume.resolve();
		await t.waitFor(() => assert.ok(resumed));
		assert.deepEqual(await readdir(lock), winner);
		finish.resolve();
		assert.deepEqual((await Promise.all([first, second])).map(r => r.fetched), [false, true]);
		assert.equal(calls, 1);
	} finally {
		resume.resolve();
		finish.resolve();
	}
});

test("a slow fetch renews its lease and retries a transient release failure", async t => {
	const app = await setup(t);
	const lock = join(app.dir, "codex", "slow.lock");
	let renew!: () => void;
	t.mock.method(timers, "setInterval", (callback: () => void) => {
		renew = callback;
		return { unref() {} };
	});
	let attempts = 0;
	t.mock.method(fs, "unlink", async (path: string) => {
		if (++attempts === 1) throw Error("temporarily busy");
		await unlink(path);
	});
	await sharedRefresh("slow").refresh("acct", 0, async () => {
		const before = await readdir(lock);
		app.advance(30_000);
		renew();
		await t.waitFor(async () => assert.notDeepEqual(await readdir(lock), before));
		return { view: {} };
	});
	assert.equal(attempts, 2);
	assert.deepEqual((await readdir(join(app.dir, "codex"))).sort(), ["slow.json"]);
});

test("logging out hides the line and reports it", async (t) => {
	const app = await setup(t);
	const first = app.session();
	await first.start();
	await writeFile(join(app.dir, "auth.json"), "{}");
	await first.command();
	assert.equal(first.widget(), undefined);
	assert.match(first.notifications.at(-1)!, /not logged in/);
	assert.equal(app.refreshes(), 1);
});

test("only real 401 responses show login expired", async (t) => {
	const app = await setup(t);
	app.respond(() => new Response("upstream rejected (401)", { status: 500 }));
	const s = app.session();
	await s.start();
	assert.match(s.widget()![0], /Codex │ unavailable$/);
	assert.doesNotMatch(s.widget()![0], /login expired/);
});

test("a 403 response shows unavailable instead of login expired", async (t) => {
	const app = await setup(t);
	app.respond(() => new Response("forbidden", { status: 403 }));
	const s = app.session();
	await s.start();
	assert.equal(s.widget()![0], "Codex │ unavailable");
});

for (const chrome of [false, true]) {
	test(`/codex warns on failed usage even with cached data (Chrome: ${chrome})`, async t => {
		const app = await setup(t);
		const s = app.session();
		await s.command();
		s.notifications.length = 0;
		if (chrome) await writeFile(join(app.dir, "codex", "credits-connection"), "browse:0000000000000000");
		app.respond(() => new Response("", { status: 500 }));
		await s.command();
		await t.waitFor(() => assert.ok(s.notifications.length));
		assert.equal(s.levels.at(-1), "warning");
		assert.match(s.notifications[0], /limits.*unavailable/i);
		assert.doesNotMatch(s.notifications.join(" "), /limits refreshed|0 banked/i);
	});
}

test("failed card lookup is neither zero nor the previous count", async t => {
	const app = await setup(t);
	let failed = false;
	app.respond(url => url.endsWith("/wham/usage") ? Response.json({ plan_type: "pro" })
		: failed ? new Response("", { status: 500 }) : Response.json({ credits: [{ status: "available" }] }));
	const s = app.session();
	await s.command();
	assert.match(s.widget()![0], /1 reset/);
	failed = true;
	await s.command();
	assert.equal(s.levels.at(-1), "warning");
	assert.match(s.notifications.at(-1)!, /reset.*unavailable/i);
	assert.doesNotMatch(s.notifications.at(-1)!, /[01] banked/);
	assert.doesNotMatch(s.widget()![0], /1 reset/);
});

for (const both of [true, false]) {
	test(`a 401 retries quota and cards with the new token and shares that snapshot (both rejected: ${both})`, async t => {
		const app = await setup(t);
		let calls = 0;
		app.setProviderAuth(async () => ({ auth: { apiKey: calls++ === 0 ? "stale-token" : "fresh-token" } }));
		const expiry = app.now() + 3 * 86_400_000;
		app.respond((url, init) => {
			if (url.startsWith("https://aihot.news/")) return Response.json({ events: [] });
			const usage = url.endsWith("/wham/usage");
			const fresh = new Headers(init?.headers).get("Authorization") === "Bearer fresh-token";
			if (!fresh && (both || !usage)) return new Response("expired", { status: 401 });
			return Response.json(usage
				? { rate_limit: { primary_window: { used_percent: fresh ? 12 : 99, limit_window_seconds: 18_000 } } }
				: { credits: [{ status: "available", expires_at: new Date(expiry).toISOString() }] });
		});
		const first = app.session();
		await first.command();
		assert.match(first.widget()![0], /12%.*1 reset/);
		const saved = JSON.parse(await readFile(join(app.dir, "codex", "usage.json"), "utf8"));
		assert.equal(saved.view.resetExpiresAt, expiry);
		const second = app.session();
		await second.start();
		assert.equal(second.widget()![0], first.widget()![0]);
		assert.equal(app.refreshes(), 2);
	});
}

function mockRefreshDeadline(t: TestContext) {
	const deadline = new AbortController();
	const timeout = AbortSignal.timeout;
	t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 24_000 ? deadline.signal : timeout(ms));
	return deadline;
}

test("the same deadline covers the quota retry and both card requests", async t => {
	const app = await setup(t);
	const deadline = mockRefreshDeadline(t);
	let token = 0;
	app.setProviderAuth(async () => ({ auth: { apiKey: String(++token) } }));
	const signals: AbortSignal[] = [];
	app.respond((url, init) => {
		if (url.startsWith("https://aihot.news/")) return Response.json({ events: [] });
		signals.push(init!.signal!);
		if (signals.length === 4) deadline.abort();
		return new Response("", { status: 401 });
	});
	const s = app.session();
	await s.command();
	assert.equal(signals.length, 4);
	assert.ok(signals.every(signal => signal.aborted));
	assert.equal(s.levels.at(-1), "warning");
	assert.match(s.notifications.at(-1)!, /login expired/);
});

test("a stuck credential recheck cannot hold the shared lock past the deadline", async t => {
	const app = await setup(t);
	const deadline = mockRefreshDeadline(t);
	let authCalls = 0;
	app.setProviderAuth(async () => {
		if (++authCalls === 1) return { auth: { apiKey: "stale" } };
		queueMicrotask(() => deadline.abort());
		return new Promise<never>(() => {});
	});
	app.respond(() => new Response("", { status: 401 }));
	const s = app.session();
	await s.command();
	assert.equal(authCalls, 2);
	assert.equal(s.levels.at(-1), "warning");
	assert.ok(!(await readdir(join(app.dir, "codex"))).includes("usage.lock"));
});

test("a 401 response shows login expired", async (t) => {
	const app = await setup(t);
	app.respond(() => new Response("no", { status: 401 }));
	const s = app.session();
	await s.start();
	assert.equal(s.widget()![0], "Codex │ login expired — /login");
});

test("near-expiry OAuth tokens are refreshed through pi before querying", async (t) => {
	const app = await setup(t);
	const fresh = providerToken("fresh-acct");
	const seen: Array<{ authorization?: string; account?: string }> = [];
	app.respond((url, init) => {
		if (!url.startsWith("https://chatgpt.com/")) return new Response("", { status: 304 });
		const headers = init?.headers as Record<string, string>;
		seen.push({ authorization: headers?.Authorization, account: headers?.["ChatGPT-Account-Id"] });
		return new Response(JSON.stringify(url.endsWith("/wham/usage")
			? { plan_type: "pro", rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18_000, reset_after_seconds: 3600 } } }
			: { credits: [] }));
	});
	app.setProviderAuth(async () => ({ auth: { apiKey: fresh }, source: "OAuth" }));
	const s = app.session();
	await s.start();
	assert.match(s.widget()![0], /42%/);
	assert.ok(seen.length > 0);
	assert.ok(seen.every((headers) => headers.authorization === `Bearer ${fresh}`));
	assert.ok(seen.every((headers) => headers.account === "fresh-acct"));
});

test("a failed credential refresh falls back to the stored token", async (t) => {
	const app = await setup(t);
	app.setProviderAuth(async () => { throw new Error("refresh unavailable"); });
	const s = app.session();
	await s.start();
	assert.match(s.widget()![0], /38%/);
});

test("the AIHOT reset calendar is shared across sessions and polled every 10 minutes", async (t) => {
	const app = await setup(t);
	const from = new Date(2026, 11, 20, 2).getTime();
	const through = new Date(2026, 11, 20, 8).getTime();
	const event = (status: string, type: string, a: number, b: number) => ({ status, type, estimate: { from: new Date(a).toISOString(), through: new Date(b).toISOString() } });
	app.calendar({ schemaVersion: 1, events: [
		event("confirmed", "direct_reset", from, through),
		event("announced", "direct_reset", app.now() - 3_600_000, app.now() - 600_000), // window already passed
		event("announced", "direct_reset", from, through),
	] });
	const [first, second] = [app.session(), app.session()];
	await Promise.all([first.start(), second.start()]);
	// One shared snapshot for every open session: two sessions cost one calendar request.
	assert.equal(app.aihotHeaders().length, 1);
	const expected = `reset ${formatResetWindow(from, through)}`;
	const plain = (line: string) => line.replace(/\x1b\[[0-9;]+m/g, "");
	assert.match(first.widget()![0], /\x1b\[38;2;/); // painted with the fast-mode gradient
	assert.ok(plain(first.widget()![0]).endsWith(`38% │ ${expected}`), first.widget()![0]);
	assert.ok(plain(second.widget()![0]).endsWith(expected), second.widget()![0]);
	// The announcement animates like the fast-mode title even though fast mode is off.
	assert.ok(app.animations() > 0);
	const frames = app.renders();
	app.tickAnimation();
	assert.equal(app.renders(), frames + 1);

	// Five minutes later only the quota is refreshed; the calendar keeps its 10-minute cadence.
	app.advance(300_000);
	await first.tick();
	assert.equal(app.refreshes(), 2);
	assert.equal(app.aihotHeaders().length, 1);

	// At ten minutes it polls again, with the stored ETag.
	app.advance(300_000);
	await first.turn();
	assert.equal(app.aihotHeaders().length, 2);
	assert.equal(app.aihotHeaders()[1]["If-None-Match"], '"calendar-1"');
	assert.ok(plain(first.widget()![0]).endsWith(expected), first.widget()![0]);
});

test("re-login clears a cached login-expired error immediately", async (t) => {
	const app = await setup(t);
	let failing = true;
	app.respond((url) => failing
		? new Response("unauthorized", { status: 401 })
		: new Response(JSON.stringify(url.endsWith("/wham/usage")
			? { plan_type: "pro", rate_limit: { primary_window: { used_percent: 38, limit_window_seconds: 18_000, reset_after_seconds: 3600 } } }
			: { credits: [] })));
	const s = app.session();
	await s.start();
	assert.match(s.widget()![0], /login expired/);
	assert.equal(app.refreshes(), 1);
	failing = false;
	await writeFile(join(app.dir, "auth.json"), JSON.stringify({ "openai-codex": { access: "fresh-token", accountId: "acct" } }));
	await s.turn();
	assert.equal(app.refreshes(), 2);
	assert.match(s.widget()![0], /38%/);
	assert.doesNotMatch(s.widget()![0], /login expired/);
});
