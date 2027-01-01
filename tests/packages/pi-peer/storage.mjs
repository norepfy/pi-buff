import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Only the isolated Peer store, never Pi's own conversation history.
// Check message bodies regardless of file name, table name or SQLite journal.
export function assertNoCopy(dir, ...bodies) {
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const bytes = readFileSync(join(entry.parentPath, entry.name));
    for (const body of bodies)
      assert.ok(!bytes.includes(body), "Peer retained message content on disk");
  }
}
