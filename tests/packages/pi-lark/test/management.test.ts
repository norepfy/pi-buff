import assert from "node:assert/strict";
import test from "node:test";
import { resolveManagement } from "../../../../packages/pi-lark/src/management.ts";
import type { IncomingMessage } from "../../../../packages/pi-lark/src/types.ts";

const alice = "ou_Alice-123";
const bob = "ou_bob456";
const projectNames = ["python_tools", "version_control", "on_hold", "on_hold_long", "oc_ex", "oc_example",
  "@scope/pkg", "ops@team.example.org", "ou_example", "ou_bob456@team.example.org"];

function resolve(operation: string, managementText?: string, mentionedUsers: string[] = [], chatType: "group" | "p2p" = "group") {
  const message: IncomingMessage = {
    id: "m1", userId: "ou_sender", chatId: "oc_here", chatType,
    text: "other content ou_other123", managementText, mentionedUsers,
  };
  return resolveManagement(message, operation);
}

test("a mention-based user operation uses all and only the verified identities", () => {
  for (const name of projectNames) {
    assert.deepEqual(resolve("allow-user", name + " 授权 @_user_2 和 @_user_3", [alice, bob]),
      { action: "allow", scope: "user", ids: [alice, bob] });
    assert.deepEqual(resolve("deny-user", name + " 撤销 @_user_2", [alice]),
      { action: "deny", scope: "user", ids: [alice] });
  }
  assert.equal(resolve("allow-user", "@user"), undefined);
  assert.equal(resolve("allow-user", "@_user_2"), undefined);
  assert.equal(resolve("allow-user", undefined, [alice]), undefined);
  assert.equal(resolve("allow-user", "request", [alice, alice]), undefined);
  assert.equal(resolve("allow-user", "request", [alice, "oc_group"]), undefined);
});

test("literal user ID input accepts a complete unique list, never names, addresses or partial entries", () => {
  assert.deepEqual(resolve("allow-user", `Grant access to ${alice}, ${bob}.`, [], "p2p"),
    { action: "allow", scope: "user", ids: [alice, bob] });
  assert.deepEqual(resolve("deny-user", `撤销（${bob}）的授权`), { action: "deny", scope: "user", ids: [bob] });
  assert.equal(resolve("deny-user", `${alice} ${alice}`), undefined);
  for (const nonId of ["oc_elsewhere", "on_other123", "OU_other123", "ou_", "ou_a", "ou_abcdef/def",
    "ou_" + "a".repeat(121), `https://example.org/${bob}`, `@${bob}`, `${bob}@example.org`,
    `${bob}+ops@example.org`, `${bob}!ops@example.org`]) {
    assert.equal(resolve("allow-user", `allow ${nonId}`), undefined, nonId);
  }
  for (const invalid of ["OU_other123", "ou_short", `https://example.org/${bob}`, `@${bob}`, `${bob}@example.org`]) {
    assert.equal(resolve("allow-user", `allow ${alice} and ${invalid}`), undefined, invalid);
  }
});

test("chat and project operations bind to their actual scope, regardless of text", () => {
  const expected = [
    ["allow-group", { action: "allow", scope: "group", id: "oc_here" }],
    ["deny-group", { action: "deny", scope: "group", id: "oc_here" }],
    ["set-here", { action: "set-target" }], ["stop-here", { action: "stop-here" }],
    ["clear-target", { action: "clear-target" }],
  ] as const;
  for (const [operation, change] of expected) {
    assert.equal(resolve(operation), undefined);
    for (const context of [...projectNames, "oc_elsewhere", alice, "@user"]) {
      assert.deepEqual(resolve(operation, context), change);
      assert.equal(resolve(operation, context + " @_user_2", [alice]), undefined);
    }
  }
  assert.equal(resolve("allow-group", "request", [], "p2p"), undefined);
  assert.equal(resolve("deny-group", "request", [], "p2p"), undefined);
  assert.equal(resolve("unknown", "request"), undefined);
});

test("read-only queries never use a mentioned person or ID as a target", () => {
  for (const operation of ["target-status", "help"]) {
    assert.equal(resolve(operation), undefined);
    assert.deepEqual(resolve(operation, "oc_elsewhere"), { action: operation });
    assert.deepEqual(resolve(operation, "@_user_2", [alice]), { action: operation });
  }
});
