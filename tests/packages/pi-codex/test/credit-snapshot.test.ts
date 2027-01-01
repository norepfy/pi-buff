import assert from "node:assert/strict";
import test from "node:test";
import { creditReport } from "../../../../packages/pi-codex/src/report.ts";
import { apiSegment } from "../../../../packages/pi-codex/src/quota.ts";

const benefit = { org: "org-ok", expiresAt: Date.now() + 86400000 };

test("a snapshot without a verified source is not a balance", () => {
	const snapshot = { checkedAt: Date.now(), grants: [{ cents: 5000, issuedCents: 10000, expiresAt: benefit.expiresAt }] };
	assert.match(creditReport({ apiCredits: { ...benefit, snapshot } }), /unknown/);
	assert.match(creditReport({ apiCredits: { ...benefit, verified: true, snapshot } }), /\$50\.00.*OpenAI Credit Grants/);
});

test("failed verification never presents an old balance as current, including on narrow screens", () => {
	const now = Date.now();
	const credits = { ...benefit, stale: true, snapshot: { checkedAt: now - 60000, grants: [{ cents: 9658, issuedCents: 10000, expiresAt: null }] } };
	for (const mode of ["bar", "balance", "summary", "brief", "compact"] as const)
		assert.equal(apiSegment(credits, now, mode).plain, "Credit ?");
	assert.match(apiSegment(credits, now).plain, /\$96\.58 as of .* \(stale\)/);
});
