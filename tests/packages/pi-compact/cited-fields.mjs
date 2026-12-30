import assert from "node:assert/strict";

export const tokens = text => text.match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? [];

// Read facts within each cited source, not across the request or another receipt.
// The index supplies only source boundaries, never the original payload or its target.
export function citedFields(summary, sources) {
  const records = new Map();
  let record;
  for (const token of tokens(summary)) {
    if (sources.has(token)) {
      assert.ok(!records.has(token), "duplicate source: " + token);
      record = [];
      records.set(token, record);
    } else record?.push(token);
  }
  return records;
}
