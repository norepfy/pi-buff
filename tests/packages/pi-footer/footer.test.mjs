import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import footer from "../../../packages/pi-footer/extensions/index.ts";

function setup() {
	const colors = { dim: 2, warning: 33, error: 31 };
	const statuses = new Map([
		["wake", "wake in 10m"],
		["build", "\x1b[32m构建成功 build-1234567890\x1b[0m"],
	]);
	const data = {
		onBranchChange: () => () => {},
		getGitBranch: () => "feature/long-branch-name",
		getExtensionStatuses: () => statuses,
		getAvailableProviderCount: () => 2,
	};
	let component;
	const ctx = {
		mode: "tui",
		model: { provider: "one", id: "test-llm", reasoning: true },
		modelRegistry: { isUsingOAuth: () => false },
		thinkingLevel: "high",
		getContextUsage: () => ({ percent: 50, contextWindow: 128000 }),
		sessionManager: {
			getCwd: () => "/workspace/项目/long-directory",
			getSessionName: () => "review-session-with-long-name",
			getLeafId: () => "same-leaf",
			getEntries: () => [],
		},
		ui: {
			theme: { fg: (color, s) => `\x1b[${colors[color]}m${s}\x1b[0m` },
			setFooter: create => { component = create({}, ctx.ui.theme, data); },
		},
	};
	footer({
		on: (event, start) => { if (event === "session_start") start({}, ctx); },
		getSettings: () => ({}),
	});
	return { ctx, render: width => component.render(width).map(plain) };
}

test("resizing keeps the fields readable and restores model and usage on the same row", () => {
	const { render } = setup();
	for (const width of [100, ...Array.from({ length: 98 }, (_, i) => i + 2), 100]) {
		const rows = render(width);
		assert.ok(rows.every(row => visibleWidth(row) <= width));
		const text = rows.join("").replaceAll(" ", "");
		for (const field of ["/workspace/项目/long-directory", "feature/long-branch-name",
			"review-session-with-long-name", "128k", "auto", "one", "test-llm", "high",
			"构建成功", "build-1234567890", "wakein10m"]) {
			assert.ok(text.includes(field), `width ${width}: missing ${field}`);
		}
		assert.match(text, /50(?:\.0+)?%/);
		if (width === 100) assert.ok(rows.some(row => row.includes("test-llm") && row.includes("128k")));
	}
});

test("context, model provider and thinking level follow the current session", () => {
	const { ctx, render } = setup();
	const display = () => render(100).join(" ");
	assert.match(display(), /\bone\b/);
	ctx.model = { ...ctx.model, provider: "two" };
	ctx.thinkingLevel = "off";
	ctx.getContextUsage = () => ({ percent: 92, contextWindow: 64000 });
	const updated = display();
	for (const field of ["two", "test-llm", "off", "64k"]) assert.ok(updated.includes(field));
	assert.match(updated, /92(?:\.0+)?%/);
	assert.doesNotMatch(updated, /\bone\b|high|128k/);
	ctx.getContextUsage = () => ({ percent: null, contextWindow: 64000 });
	const selected = new Set(display().split(/\s+/));
	ctx.model = undefined;
	const empty = display();
	assert.doesNotMatch(empty, /\bone\b|\btwo\b|test-llm|\d%/);
	assert.match(empty, /\bmodel\b/i);
	// Clearing the selection must add a visible status, not just leave a bare label.
	const added = empty.split(/\s+/).filter(word => !selected.has(word)).join(" ");
	assert.match(added.replace(/\bmodel\b/i, ""), /\w/);
});
