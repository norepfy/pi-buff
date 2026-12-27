import assert from "node:assert/strict";
import test from "node:test";
import { resolveManagement } from "../../../../packages/pi-lark/src/management.ts";
import type { IncomingMessage } from "../../../../packages/pi-lark/src/types.ts";

const alice = "ou_Alice-123";
const bob = "ou_bob456";
function resolve(operation: string, managementText?: string, mentionedUsers: string[] = [], chatType: "group" | "p2p" = "group") {
  const message: IncomingMessage = {
    id: "m1", userId: "ou_sender", chatId: "oc_here", chatType,
    text: "other content ou_other123", managementText, mentionedUsers,
  };
  return resolveManagement(message, operation);
}

test("a user operation needs a single verified mention or complete open_id in eligible text", () => {
  assert.deepEqual(resolve("allow-user", "@user", [alice]), { action: "allow", scope: "user", id: alice });
  assert.deepEqual(resolve("deny-user", "@user", [bob]), { action: "deny", scope: "user", id: bob });
  for (const users of [[], [alice, bob], [alice, alice], ["oc_group"]]) {
    assert.equal(resolve("allow-user", "@user", users), undefined);
  }
  for (const input of [undefined, "", "@user @user", "@Alice", "@user " + bob, "no placeholder"]) {
    assert.equal(resolve("allow-user", input, [alice]), undefined, input);
  }
  assert.deepEqual(resolve("allow-user", `Grant access to ${alice}`, [], "p2p"), { action: "allow", scope: "user", id: alice });
  assert.deepEqual(resolve("deny-user", `deny ${bob} access`), { action: "deny", scope: "user", id: bob });
  for (const id of ["oc_other123", "on_other123", "OU_other123", "ou_", "ou_a", "ou_abcdef/def",
    "ou_" + "a".repeat(121), alice + " " + bob, "https://example.org/" + bob]) {
    assert.equal(resolve("allow-user", `allow ${id}`), undefined, id);
  }
});

test("only a group can be granted or revoked as a whole", () => {
  assert.deepEqual(resolve("allow-group", "request"), { action: "allow", scope: "group", id: "oc_here" });
  assert.deepEqual(resolve("deny-group", "request"), { action: "deny", scope: "group", id: "oc_here" });
  assert.equal(resolve("allow-group", "request", [], "p2p"), undefined);
});

test("read-only queries never use a mentioned person or ID as a target", () => {
  for (const operation of ["target-status", "help"]) {
    assert.equal(resolve(operation), undefined);
    assert.deepEqual(resolve(operation, "oc_other123"), { action: operation });
    assert.deepEqual(resolve(operation, "@user", [alice]), { action: operation });
  }
});

test("chat and project changes never accept a supplied destination or user", () => {
  for (const operation of ["allow-group", "deny-group", "set-here", "stop-here", "clear-target"]) {
    assert.equal(resolve(operation), undefined);
    assert.equal(resolve(operation, "oc_other123"), undefined);
    assert.equal(resolve(operation, "@user", [alice]), undefined);
    assert.equal(resolve(operation, bob), undefined);
  }
  assert.equal(resolve("unknown", "request"), undefined);
});
