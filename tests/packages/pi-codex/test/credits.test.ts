import assert from "node:assert/strict";
import { test } from "node:test";
import { linkedBenefit, parseGrantTables, parseGrants, verifiedSpent } from "../../../../packages/pi-codex/src/credits.ts";
import { apiSegment, renderQuota, type Paint } from "../../../../packages/pi-codex/src/quota.ts";

const now = new Date(2026, 11, 22, 14, 0).getTime();
const benefit = { org: "org-test", expiresAt: new Date(2026, 11, 24, 14, 51, 47).getTime() };
const table = `Credit Grants
USD
US$22.00 / US$122.00
Received	State	Balance	Expires
Nov 24, 2026	Available	US$61.05 / US$100.00	Dec 24, 2026
Nov 17, 2026	Inactive	US$0.00 / US$22.00	-`;
const paint: Paint = { fg: (_, text) => text, bold: text => text };
const tagged: Paint = { ...paint, fg: (c, s) => `<${c}>${s}` };

test("uses remaining cents, not issued credit, spent amount, or historical rows; rejects incomplete data", () => {
	assert.deepEqual(parseGrants(table, benefit, now)?.grants, [{ cents: 6105, issuedCents: 10000, expiresAt: benefit.expiresAt }]);
	for (const invalid of ["", "US$100.00", "Received State Balance Expires",
		table.replace("61.05", "1,001.00"), table.replace("61.05", "6,1.05"), table.replace("Dec 24", "Dec 32"),
		table.replace("Dec 24", "Nov 30"), table.replace("Available", "Unknown")]) {
		assert.equal(parseGrants(invalid, benefit, now), undefined);
	}
	assert.equal(parseGrants(table, benefit, benefit.expiresAt), undefined);
	assert.deepEqual(parseGrants(table.replace("Available", "Expired"), benefit, now)?.grants, []);
});

test("structured rows allow reordered columns and isolate malformed rows without trusting an unrelated table", () => {
	const header = ["Balance", "Expires", "Received", "State"];
	const good = ["US$61.05\n / US$100.00", "2026-12-24", "2026-11-24", "Available"];
	const invalid = ["$71.00 / $90.00", "2026-12-25", "2026-11-24", "Disponible"];
	const unrelated = [["Name", "State", "Balance", "Expires"], good];
	const period = { ...benefit, periodCents: 10000 };
	const complete = parseGrantTables([unrelated, [header, good]], period, now);
	assert.deepEqual(complete?.grants, [{ cents: 6105, issuedCents: 10000, expiresAt: period.expiresAt }]);
	assert.equal(parseGrantTables([unrelated], period, now), undefined);
	assert.equal(parseGrantTables([[header, good], [header, good]], period, now), undefined);
	assert.equal(parseGrantTables([[["Solde", "Expire", "Reçu", "État"], invalid]], period, now), undefined);

	for (const amount of ["61.05", "0.00"]) {
		const row = [good[0].replace("61.05", amount), ...good.slice(1)];
		const report = (snapshot: ReturnType<typeof parseGrants>) => {
			assert.ok(snapshot?.incomplete);
			const credits = { ...period, verified: true, snapshot };
			assert.equal(verifiedSpent(credits), false);
			assert.match(apiSegment(credits, now).plain, amount === "0.00" ? /credits \?/ : /≥\$61\.05/);
		};
		report(parseGrantTables([[header, ["truncated"], row, invalid]], period, now));
		report(parseGrants([header, ["truncated"], [row[0].replace("\n", ""), ...row.slice(1)], invalid]
			.map(cells => cells.join("\t")).join("\n"), period, now));
		report(parseGrants(table.replace("61.05", amount) + "\npartial", period, now));
	}
});

test("date-only expiry today leaves other verified grants visible without claiming a total", () => {
	const text = table + "\nNov 22, 2026 Available $1.00 / $2.00 Dec 22, 2026";
	const previous = now - 86_400_000;
	for (const checkedAt of [previous, now]) {
		const snapshot = parseGrants(text, benefit, checkedAt);
		assert.ok(snapshot);
		const credits = { ...benefit, verified: true, snapshot };
		if (checkedAt === previous) assert.match(apiSegment(credits, previous).plain, /\$62\.05/);
		assert.match(apiSegment(credits, now).plain, /≥\$61\.05.*expiry/i);
		assert.match(renderQuota({ apiCredits: credits }, 90, paint, now)[0], /≥\$61\.05/);
		assert.doesNotMatch(apiSegment(credits, now).plain, /62\.05/);
		assert.doesNotMatch(apiSegment(credits, now + 86_400_000).plain, /≥/);
	}
	const snapshot = parseGrants(text.replace("61.05", "0.00"), benefit, now)!;
	const credits = { ...benefit, verified: true, snapshot };
	assert.equal(verifiedSpent(credits), false);
	assert.match(apiSegment(credits, now).plain, /\?/);
	assert.match(renderQuota({ apiCredits: credits }, 90, paint, now)[0], /Credit \?/);
});

test("unrecognized states neither erase verified grants nor count toward the total", () => {
	for (const state of ["Pending", "Unknown", "In review", "待生效"]) {
		const extra = "\nNov 10, 2026 " + state + " $71.00 / $90.00 Dec 25, 2026";
		for (const value of ["50.00", "0.00"]) {
			const snapshot = parseGrants(table.replace("61.05", value) + extra, benefit, now);
			assert.ok(snapshot);
			const credits = { ...benefit, verified: true, snapshot };
			assert.equal(verifiedSpent(credits), false);
			assert.match(apiSegment(credits, now).plain, value === "50.00" ? /≥\$50\.00/ : /\?/);
			assert.doesNotMatch(apiSegment(credits, now).plain, /71\.00|121\.00/);
			assert.match(renderQuota({apiCredits: credits}, 90, paint, now)[0], value === "50.00" ? /≥\$50/ : /Credit \?/);
		}
	}
});

test("a contradictory grant row cannot hide verified money or certify exhaustion", () => {
	const known = table.replace("61.05", "50.00");
	for (const bad of ["$1.00 / $2.00 Dec 21, 2026", "$1.00 / $2.00 Dec 32, 2026", "$3.00 / $2.00 Dec 23, 2026",
		"$1.00 / $2.00 unknown", "$1,0.00 / $2.00 Dec 23, 2026"]) {
		const extra = "\nNov 10, 2026 Available " + bad;
		for (const remaining of ["50.00", "0.00"]) {
			const snapshot = parseGrants(known.replace("50.00", remaining) + extra, benefit, now);
			assert.ok(snapshot);
			const credits = { ...benefit, verified: true, snapshot };
			assert.equal(verifiedSpent(credits), false);
			const label = remaining === "50.00" ? /≥\$50/ : /\?/;
			assert.match(apiSegment(credits, now).plain, label);
			assert.match(renderQuota({ apiCredits: credits }, 90, paint, now)[0], label);
		}
	}
});

test("a matching calendar date alone cannot assign the subscription's exact time to other grants", () => {
	const period = { ...benefit, periodCents: 10000 };
	const day = new Date(2026, 11, 24, 10).getTime();
	const extra = "\nNov 10, 2026 Available $1.00 / $2.00 Dec 24, 2026";
	const snapshot = parseGrants(table + extra, period, day);
	assert.ok(snapshot);
	assert.match(apiSegment({ ...period, snapshot }, day).plain, /≥\$61\.05/);
	const ambiguous = parseGrants(table + extra.replace("2.00", "100.00"), period, day);
	assert.ok(ambiguous);
	assert.match(apiSegment({ ...period, snapshot: ambiguous }, day).plain, /\?/);
});

test("Credit shares the 5h and Week bars and shows used percent beside remaining / issued dollars", () => {
	const snapshot = parseGrants(table.replace("61.05", "96.58"), benefit, now)!;
	const apiCredits = { ...benefit, snapshot };
	const usage = { rate_limit: {
		primary_window: { used_percent: 12, limit_window_seconds: 18_000 },
		secondary_window: { used_percent: 59, limit_window_seconds: 604_800 },
	} };
	const view = { usage, apiCredits };
	const [line] = renderQuota(view, 150, paint, now);
	assert.match(line, /^Codex │ 5h (━+) 12% │ Week \1 59% │ Credit 2d \1 3% \$96\.58\/\$100$/);
	assert.match(renderQuota(view, 150, tagged, now)[0], /<muted>Credit <muted>2d <muted>━<dim>━+ <muted>3%/);
	for (let width = 1; width <= 160; width++) {
		const [narrow] = renderQuota(view, width, paint, now);
		assert.ok(narrow.length <= width);
		if (width >= 26) assert.match(narrow, /\$96\.58/);
		if (width >= 5) assert.match(narrow, /\bW(?:eek)? (━+ )?59%/);
	}
});

test("Credit uses the same color as Week for the label, countdown, fill and usage at every threshold", () => {
	const expiresAt = now + 3600_000;
	for (const [cents, used, color] of [[5000, 50, "muted"], [4900, 51, "warning"], [2500, 75, "warning"], [2400, 76, "error"]] as const) {
		const grants = [{ cents, issuedCents: 10000, expiresAt }];
		const apiCredits = { ...benefit, expiresAt, snapshot: { checkedAt: now, grants } };
		const usage = { rate_limit: { primary_window: { used_percent: used, limit_window_seconds: 604_800, reset_at: expiresAt / 1000 } } };
		const [line] = renderQuota({ usage, apiCredits }, 120, tagged, now);
		const [, week, credits] = line.split("<dim> │ ");
		assert.ok(week.startsWith(`<${color}>Week`));
		assert.equal(credits.split(" $")[0], week.replace("Week", "Credit").replace(`<text>┃<${color}>`, "━").replace("<text>┃", "━"));
	}
});

test("short labels preserve the credit bar, issued amount and resets before dropping bars", () => {
	const expiresAt = now + 13 * 86_400_000 + 7 * 3_600_000;
	const grants = [{ cents: 9658, issuedCents: 10000, expiresAt }];
	const apiCredits = { ...benefit, expiresAt, snapshot: { checkedAt: now, grants } };
	const usage = { rate_limit: {
		primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: now / 1000 + 9000 },
		secondary_window: { used_percent: 59, limit_window_seconds: 604_800, reset_at: now / 1000 + 273600 },
	} };
	const view = { usage, apiCredits, resets: 2 };
	for (const width of [70, 80]) {
		const [line] = renderQuota(view, width, paint, now);
		assert.ok((line.match(/[━┃]{4,}/g)?.length ?? 0) >= 3);
		assert.match(line, /3% \$96\.58\/\$100/);
	}
	// Gaining padding or longer labels shouldn't cost a pace marker.
	for (const width of [54, 55, 56, 59, 60, 83, 84]) {
		const [line] = renderQuota(view, width, paint, now);
		assert.equal(line.match(/┃/g)?.length, 2, `${width}: ${line}`);
	}
	// No room for dollars or both periods: use the space for the next useful field.
	assert.match(renderQuota(view, 16, paint, now)[0], /R×2|2 resets/);
	assert.match(renderQuota(view, 10, paint, now)[0], /3d4h/);

	const nextReset = { from: now + 3_600_000, through: now + 7_200_000, kind: "reset" as const };
	for (const announcement of [undefined, nextReset]) {
		const announced = { ...view, nextReset: announcement };
		for (let width = 1; width <= 150; width++) {
			const [line] = renderQuota(announced, width, paint, now);
			assert.ok([...line].length <= width, `${width}: ${line}`);
			if (width >= 5) assert.match(line, /\bW(?:eek)?\b.*59%/);
			if (width >= 12) assert.match(line, /5h .*12%.*\bW/);
			if (width >= 19) assert.match(line, /\$96\.58/);
			if (width >= 23) assert.match(line, /2 resets|R×2/);
			if (width >= 28) assert.match(line, /3d4h/);
			if (width >= 34) assert.match(line, /2h30m/);
			if (width >= 40) assert.match(line, /13d7h/);
		}
	}
});

test("a non-expiring grant has no countdown, and the bar uses its actual issued amount", () => {
	const grants = [{ cents: 500, issuedCents: 2500, expiresAt: null }];
	const apiCredits = { ...benefit, snapshot: { checkedAt: now, grants } };
	assert.match(renderQuota({ apiCredits }, 80, tagged, now)[0], /<error>Credit <error>━+<dim>━+ <error>80% \$5\/\$25$/);
});

test("a fully spent current grant is hidden from the bar, not an unknown balance or an expired grant", () => {
	for (const state of ["Available", "Inactive", "Exhausted", "Used"]) {
		const snapshot = parseGrants(table.replace("Available", state).replace("61.05", "0.00"), benefit, now)!;
		const apiCredits = { ...benefit, snapshot };
		assert.doesNotMatch(renderQuota({ apiCredits }, 90, paint, now)[0], /Credit|\$0/);
		assert.match(apiSegment(apiCredits, now).plain, /API credits \$0\.00 as of/);
		assert.equal(apiSegment(apiCredits, benefit.expiresAt).plain, "Credit expired");
	}
});

test("pausing needs a verified spent period grant and no other balance", () => {
	const grant = { cents: 0, issuedCents: 10000, expiresAt: benefit.expiresAt };
	const other = { ...grant, issuedCents: 500, expiresAt: now + 3600_000 };
	const credits = { ...benefit, verified: true, periodCents: 10000, snapshot: { checkedAt: now, grants: [other, grant] } };
	assert.equal(verifiedSpent(credits), true);
	assert.doesNotMatch(renderQuota({ apiCredits: credits }, 90, paint, now)[0], /Credit|\$0/);
	assert.equal(verifiedSpent({ ...credits, stale: true }), false);
	assert.equal(verifiedSpent({ ...credits, verified: undefined }), false);
	for (const grants of [[], [other], [{ ...other, expiresAt: grant.expiresAt }], [grant, { ...other, cents: 1 }]]) {
		assert.equal(verifiedSpent({ ...credits, snapshot: { checkedAt: now, grants } }), false);
	}
});

test("inactive grants with a positive balance or a different expiry stay excluded", () => {
	const inactive = table.replace("Available", "Inactive");
	assert.deepEqual(parseGrants(inactive, benefit, now)?.grants, []);
	assert.deepEqual(parseGrants(inactive.replace("61.05", "0.00").replace("Dec 24", "Dec 25"), benefit, now)?.grants, []);
});

test("zero, unknown, expiring and expired are distinct, including on a cached view", () => {
	const snapshot = parseGrants(table, benefit, now)!;
	const credits = { ...benefit, snapshot };
	assert.equal(apiSegment(benefit, now).plain, "API credits ? exp 12-24 14:51");
	assert.match(apiSegment({ ...benefit, snapshot: { checkedAt: now, grants: [] } }, now).plain, /API credits \$0.00 as of/);
	const color = (at: number) => apiSegment(credits, at).paint({ ...paint, fg: c => c }, 0);
	assert.equal(color(now), "warning");
	assert.equal(color(benefit.expiresAt - 86_400_000), "error");
	assert.equal(apiSegment(credits, now).plain, "API credits $61.05 as of 12-22 14:00 exp 12-24 14:51");
	assert.equal(apiSegment(credits, benefit.expiresAt).plain, "Credit expired");
});

test("the credit countdown follows quota durations and disappears on narrow screens", () => {
	const grants = [{ cents: 10000, expiresAt: benefit.expiresAt }];
	const apiCredits = { ...benefit, snapshot: { checkedAt: now, grants } };
	const line = (remaining: number) => renderQuota({ apiCredits }, 120, paint, benefit.expiresAt - remaining)[0];
	assert.equal(renderQuota({ apiCredits }, 120, paint, now)[0], "Codex │ $100 (2d)");
	assert.equal(line(46 * 3600_000), "Codex │ $100 (1d22h)");
	assert.equal(line(150 * 60_000), "Codex │ $100 (2h30m)");
	assert.equal(line(60_000), "Codex │ $100 (1m)");
	assert.equal(line(59_999), "Codex │ $100 (<1m)");
	assert.equal(line(0), "Codex │ Credit expired");
	assert.equal(renderQuota({ apiCredits }, 4, paint, now)[0], "$100");
});

test("only the expiration is highlighted, and a partial amount is never mistaken for the total", () => {
	const grants = [{ cents: 10000, expiresAt: benefit.expiresAt }, { cents: 5000, expiresAt: null }];
	const apiCredits = { ...benefit, snapshot: { checkedAt: now, grants } };
	assert.match(renderQuota({ apiCredits }, 90, tagged, now)[0], /<muted>\$150 <warning>\(\$100 in 2d\)$/);
	grants.shift();
	assert.equal(renderQuota({ apiCredits }, 90, paint, now)[0], "Codex │ $50");
});

test("groups the next expiry and omits expired grants without dropping later grants", () => {
	const snapshot = parseGrants(table + "\nNov 24, 2026 Available $0.05 / $2.00 Dec 23, 2026\nNov 24, 2026 Available $1.00 / $1.00 Dec 23, 2026", benefit, now)!;
	const apiCredits = { ...benefit, snapshot };
	assert.match(renderQuota({ apiCredits }, 90, paint, now)[0], /Credit \$1\.05 exp 12\/23 ━+ 40% \$62\.10\/\$103$/);
	assert.match(renderQuota({ apiCredits }, 90, paint, now + 86_400_000)[0], /≥\$61\.05$/);
	assert.equal(apiSegment(apiCredits, now).plain, "API credits $62.10 as of 12-22 14:00 $1.05 exp 12-23");
	assert.equal(apiSegment(apiCredits, now + 86_400_000).plain, "API credits ≥$61.05 as of 12-22 14:00 (expiry time unknown)");
	const usage = { rate_limit: { primary_window: { used_percent: 66, limit_window_seconds: 604_800 } } };
	for (let width = 1; width <= 145; width++) {
		const [line] = renderQuota({ apiCredits, usage, resets: 1 }, width, paint, now);
		assert.ok([...line].length <= width);
		if (width >= 5) assert.match(line, /\bW(?:eek)? (━+ )?66%/);
	}
});

test("requires one active link from the current account, not just a benefit amount", async () => {
	const link = { state: "active", destination_type: "api_org", source_account_id: "a", destination_account_id: benefit.org };
	const promo = { benefit: { currency: "USD", expires_at: new Date(benefit.expiresAt).toISOString(), period_credit_amount_usd: "100.00" } };
	const get = (links: unknown[]) => linkedBenefit("a", async path => path.includes("/benefits/") ? promo : { links });
	assert.deepEqual(await get([link]), { ...benefit, periodCents: 10000 });
	for (const links of [[], [link, link], [{ ...link, source_account_id: "b" }], [{ ...link, state: "inactive" }]]) {
		assert.equal(await get(links), undefined);
	}
});
