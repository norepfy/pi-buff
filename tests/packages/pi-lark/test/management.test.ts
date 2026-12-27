import assert from "node:assert/strict";
import test from "node:test";
import { parseManagement, resolveChange } from "../../../../packages/pi-lark/src/management.ts";
import type { IncomingMessage } from "../../../../packages/pi-lark/src/types.ts";

const alice = "ou_Alice-123";
const bob = "ou_bob456";
function parse(managementText: string | undefined, mentionedUsers: string[] = [], chatType: "group" | "p2p" = "group", operation?: string) {
  const message: IncomingMessage = {
    id: "m1", userId: "ou_sender", chatId: "oc_here", chatType,
    text: "授权 ou_other123 使用你", managementText, mentionedUsers,
  };
  return operation ? resolveChange(message, operation) : parseManagement(message);
}

test("only transport-eligible text and a single real mention identify a mentioned user", () => {
  assert.equal(parse(undefined, [alice]), undefined);
  assert.equal(parse(""), undefined);
  assert.deepEqual(parse("授权 @user 使用你", [alice]), { action: "allow", scope: "user", id: alice });
  assert.deepEqual(parse("撤销 @user 的授权", [bob]), { action: "deny", scope: "user", id: bob });
  for (const users of [[], [alice, bob], [alice, alice], ["oc_group"]]) {
    assert.equal(parse("授权 @user 使用你", users), undefined);
    assert.equal(parse("开通 @user", users, "group", "allow-user"), undefined);
  }
  for (const input of ["授权 @user @user", "授权 @Alice", "授权 @user 和 " + bob, "授权本群", "清除推送目标"]) {
    assert.equal(parse(input, [alice]), undefined, input);
  }
});

test("typed open_ids require confirmation, retain case and cannot be combined with mentions", () => {
  const proposal = (input: string, users: string[] = []) => parse(input, users, "p2p", "allow-user");
  assert.equal(parse(`授权 ${alice} 使用你`), undefined);
  assert.deepEqual(proposal(`授权 ${alice} 使用你`), { action: "allow", scope: "user", id: alice });
  assert.deepEqual(proposal(`Grant access to ${alice}`), { action: "allow", scope: "user", id: alice });
  assert.deepEqual(parse(`deny ${bob} access`, [], "group", "deny-user"), { action: "deny", scope: "user", id: bob });
  assert.equal(proposal(`allow ${alice}`, [bob]), undefined);
  for (const id of ["oc_other123", "on_other123", "OU_other123", "ou_", "ou_a", "ou_abcdef/def",
    "ou_" + "a".repeat(121), alice + " " + bob, "https://example.org/" + bob]) {
    assert.equal(proposal(`allow ${id}`), undefined, id);
  }
});

// These are boundaries of the documented standalone commands, not tests
// of which operation the agent will infer from chat.
test("embedded or modified commands cannot bypass confirmation", () => {
  const grant = "授权 @user 使用你";
  for (const text of ["不要" + grant, "“" + grant + "”", grant + "！", "请允许@user使用机器人。"]) {
    assert.equal(parse(text, [alice]), undefined, text);
  }
  for (const text of ["> 清除推送目标", "撤销本群授权？", "允许本群使用你\n清除推送目标", "Set this chat as the push target"]) {
    assert.equal(parse(text), undefined, text);
  }
});

test("group grants and revocations target only the current group", () => {
  assert.deepEqual(parse("允许本群使用你"), { action: "allow", scope: "group", id: "oc_here" });
  assert.deepEqual(parse("撤销本群授权"), { action: "deny", scope: "group", id: "oc_here" });
  assert.equal(parse("允许本群使用你", [], "p2p"), undefined);
  assert.equal(parse("给本群授权", [], "p2p", "allow-group"), undefined);
  assert.equal(parse("oc_other123", [], "group", "allow-group"), undefined);
  assert.equal(parse("@user", [alice], "group", "deny-group"), undefined);
});

test("push settings and help are distinct direct requests", () => {
  assert.deepEqual(parse("以后把消息推送到这里", [], "p2p"), { action: "set-target" });
  assert.deepEqual(parse("清除推送目标"), { action: "clear-target" });
  for (const input of ["查看当前推送目标", "推送目标是哪里？", "push target status"]) {
    assert.deepEqual(parse(input), { action: "target-status" });
  }
  for (const input of ["管理帮助", "admin help"]) assert.deepEqual(parse(input), { action: "help" });
});
