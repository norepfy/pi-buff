import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import footer from "../../../packages/pi-footer/extensions/index.ts";

function usageEntry(input, output, cacheRead, cacheWrite, cost) {
	return {
		type: "message",
		message: {
			role: "assistant",
			usage: { input, output, cacheRead, cacheWrite, cost: { total: cost } },
		},
	};
}

function setup(overrides = {}) {
	const colors = { dim: 2, warning: 33, error: 31 };
	let entries = overrides.entries ?? [];
	let leafId = overrides.leafId ?? "leaf-1";
	let sessionId = overrides.sessionId ?? "session-1";
	let providerCount = overrides.providerCount ?? 2;
	let autoCompact = overrides.autoCompact ?? true;
	const statuses = overrides.statuses ?? new Map([
		["wake", "wake in 10m"],
		["build", "\x1b[32m构建成功 build-1234567890\x1b[0m"],
	]);
	const data = {
		onBranchChange: () => () => {},
		getGitBranch: () => overrides.branch ?? "feature/long-branch-name",
		getExtensionStatuses: () => statuses,
		getAvailableProviderCount: () => providerCount,
	};
	let component;
	const ctx = {
		mode: "tui",
		model: overrides.model ?? { provider: "one", id: "test-llm", reasoning: true },
		modelRegistry: { isUsingOAuth: () => false },
		thinkingLevel: overrides.thinkingLevel ?? "high",
		getContextUsage: () => ({ percent: 50, contextWindow: 128000 }),
		sessionManager: {
			getCwd: () => overrides.cwd ?? "/workspace/项目/long-directory",
			getSessionName: () => overrides.sessionName ?? "review-session-with-long-name",
			getLeafId: () => leafId,
			getSessionId: () => sessionId,
			getEntries: () => entries,
		},
		ui: {
			theme: { fg: (color, s) => `\x1b[${colors[color]}m${s}\x1b[0m` },
			setFooter: create => { component = create({}, ctx.ui.theme, data); },
		},
	};
	footer({
		on: (event, start) => { if (event === "session_start") start({}, ctx); },
		getSettings: () => ({ compaction: { enabled: autoCompact } }),
	});
	return {
		ctx,
		statuses,
		setEntries: next => { entries = next; },
		setLeafId: next => { leafId = next; },
		setSessionId: next => { sessionId = next; },
		setProviderCount: next => { providerCount = next; },
		setAutoCompact: next => { autoCompact = next; },
		renderRaw: width => component.render(width),
		render: width => component.render(width).map(plain),
	};
}

test("wide screen keeps stats and model on one line; narrow truncates stats to one line with ellipsis and never hides model", () => {
	const entries = [usageEntry(12000, 4000, 15000, 3000, 0.42)];
	const { render, renderRaw } = setup({ entries });
	const fullStats = "↑12k ↓4.0k R15k W3.0k CH50.0% $0.420 50.0%/128k (auto)";
	const modelBase = "test-llm • high";
	const modelWithProvider = "(one) test-llm • high";
	const statsLen = visibleWidth(fullStats);
	const withProviderLen = visibleWidth(modelWithProvider);
	const baseLen = visibleWidth(modelBase);

	// Exact boundary: stats + 2 spaces + (provider) model
	const wideExact = statsLen + 2 + withProviderLen;
	const wideRows = render(wideExact);
	assert.ok(wideRows.some(row => row === `${fullStats}  ${modelWithProvider}`));

	// One column tighter: omit provider to keep stats and model on the same line (Pi 1.12 semantics)
	const dropProviderWidth = wideExact - 1;
	const dropProviderRows = render(dropProviderWidth);
	assert.ok(dropProviderRows.some(row => row.startsWith(fullStats) && row.endsWith(modelBase) && !row.includes("(one)")));

	// Exact boundary for same-line without provider
	const baseExact = statsLen + 2 + baseLen;
	assert.ok(render(baseExact).some(row => row === `${fullStats}  ${modelBase}`));

	// One column tighter: model moves to its own full-width line and regains provider because full width fits it
	const splitRows = render(baseExact - 1);
	const statsIdx = splitRows.findIndex(row => row === fullStats);
	assert.ok(statsIdx >= 0, `expected untruncated stats line at width ${baseExact - 1}`);
	assert.equal(splitRows[statsIdx + 1], modelWithProvider);

	// Stats overflow: strictly ONE stats line truncated with "...", model on ONE separate line
	const narrowStatsWidth = 20;
	const narrowRows = render(narrowStatsWidth);
	const truncatedIdx = narrowRows.findIndex(row => row.startsWith("↑12k") && row.endsWith("..."));
	assert.ok(truncatedIdx >= 0, `expected stats line truncated with ...: ${JSON.stringify(narrowRows)}`);
	assert.equal(visibleWidth(narrowRows[truncatedIdx]), narrowStatsWidth);
	assert.equal(narrowRows[truncatedIdx + 1], modelBase, "model omits provider when full width cannot fit provider");
	assert.equal(narrowRows.filter((row, idx) => idx !== truncatedIdx &&
		(row.includes("↓4.0k") || row.includes("R15k") || row.includes("W3.0k") || row.includes("128k"))).length, 0,
		"usage must never expand into extra lines");

	// Even when model itself exceeds width, omit provider and truncate right WITHOUT ellipsis
	const tinyModelWidth = 10;
	const tinyRows = render(tinyModelWidth);
	const tinyStatsIdx = tinyRows.findIndex(row => row.startsWith("↑12k") && row.endsWith("..."));
	assert.ok(tinyStatsIdx >= 0);
	assert.equal(tinyRows[tinyStatsIdx + 1], modelBase.slice(0, tinyModelWidth));
	assert.ok(!tinyRows[tinyStatsIdx + 1].endsWith("...") && !tinyRows[tinyStatsIdx + 1].endsWith("…"));

	// Extreme widths down to 1: never crash, never exceed width, never hide model, ANSI preserved
	for (const width of [1, 2, 3, 4, 5, 10, 20, 40, 60, 80, 100, 120]) {
		const raw = renderRaw(width);
		const rows = raw.map(plain);
		assert.ok(rows.every(row => visibleWidth(row) <= width), `width ${width}: line overflow ${JSON.stringify(rows)}`);
		assert.ok(rows.some(row => row.includes("t".slice(0, Math.min(1, width)))), `width ${width}: model missing`);
	}
	assert.deepEqual(render(0), []);

	// Resizing back to wide restores same-line stats and model with provider
	assert.ok(render(100).some(row => row.includes(fullStats) && row.includes(modelWithProvider)));
});

test("long CJK model, ANSI statuses, thinking level, provider count and no-model behave cleanly", () => {
	const { ctx, render, setProviderCount, statuses } = setup({
		model: { provider: "very-long-provider-name", id: "模型测试-ultra-long-identifier", reasoning: true },
		thinkingLevel: "high",
	});
	// CJK truncation on model line must not exceed width and must not add ellipsis
	const rows = render(10);
	const modelRow = rows.find(row => row.startsWith("模型"));
	assert.ok(modelRow, `expected CJK model row: ${JSON.stringify(rows)}`);
	assert.ok(visibleWidth(modelRow) <= 10);
	assert.ok(!modelRow.includes("...") && !modelRow.includes("…"));

	// Blank statuses are omitted; non-empty ANSI/CJK statuses remain visible
	statuses.set("blank", "   \n\t  ");
	const wide = render(120);
	assert.ok(wide.some(row => row.includes("构建成功 build-1234567890")));
	assert.ok(wide.some(row => row.includes("wake in 10m")));
	assert.ok(wide.every(row => row.trim().length > 0));

	// Single provider suppresses provider disambiguation
	setProviderCount(1);
	assert.ok(!render(120).join(" ").includes("very-long-provider-name"));
	setProviderCount(2);
	assert.ok(render(120).join(" ").includes("(very-long-provider-name)"));

	// Thinking off and non-reasoning models
	ctx.thinkingLevel = "off";
	assert.ok(render(120).join(" ").includes("• thinking off"));
	ctx.model = { provider: "two", id: "plain-llm", reasoning: false };
	const plainModelText = render(120).join(" ");
	assert.ok(plainModelText.includes("(two) plain-llm"));
	assert.ok(!plainModelText.includes("thinking") && !plainModelText.includes("• off"));

	// No-model state stays visible even when narrow
	ctx.model = undefined;
	ctx.getContextUsage = () => ({ percent: null, contextWindow: 64000 });
	const noModelWide = render(100).join(" ");
	assert.match(noModelWide, /\bno-model\b/);
	assert.ok(noModelWide.includes("?/64k"));
	assert.ok(render(12).some(row => row === "no-model"));
});

test("usage stats refresh on leaf, sessionId and context changes", () => {
	const { ctx, render, setEntries, setLeafId, setSessionId } = setup({
		entries: [usageEntry(1000, 500, 0, 0, 0.01)],
	});
	const line = () => render(120).find(row => row.includes("%/"));
	assert.match(line(), /↑1\.0k ↓500 \$0\.010 50\.0%\/128k/);

	// Context usage updates even when leaf/sessionId stay identical
	ctx.getContextUsage = () => ({ percent: 92, contextWindow: 64000 });
	assert.match(line(), /92\.0%\/64k/);

	// Appending a message advances the leaf.
	setLeafId("new-message");
	setEntries([usageEntry(1000, 500, 0, 0, 0.01), usageEntry(2000, 500, 1000, 0, 0.02)]);
	assert.match(line(), /↑3\.0k ↓1\.0k R1\.0k CH33\.3% \$0\.030/);

	// Leaf change updates totals
	setLeafId("leaf-2");
	setEntries([usageEntry(5000, 1000, 0, 0, 0.05)]);
	assert.match(line(), /↑5\.0k ↓1\.0k \$0\.050/);

	// Session change updates totals even if leaf and entry count match
	setSessionId("session-2");
	setEntries([usageEntry(8000, 2000, 0, 0, 0.08)]);
	assert.match(line(), /↑8\.0k ↓2\.0k \$0\.080/);
});
