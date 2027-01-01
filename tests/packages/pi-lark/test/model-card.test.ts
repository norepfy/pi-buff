import assert from "node:assert/strict";
import test from "node:test";
import { modelPickerCard, parseModelCardAction } from "../../../../packages/pi-lark/src/model-card.ts";

test("model picker emits callback buttons and parses only valid actions", () => {
  const card = modelPickerCard([{ provider: "openai", id: "fast" }], { provider: "openai", id: "fast" }) as any;
  assert.equal(card.schema, "2.0");
  assert.match(card.header.title.content, /选择模型/);
  const models = Array.from({ length: 9 }, (_, id) => ({ provider: "demo", id: String(id) }));
  const chinese = modelPickerCard(models, undefined, "demo") as any;
  const english = modelPickerCard(models, undefined, "demo", 0, "en") as any;
  const buttons = (c: any) => c.body.elements.filter((e: any) => e.tag === "button");
  assert.equal(buttons(chinese).at(-2).text.content, "下一页");
  assert.equal(buttons(english).at(-2).text.content, "Next");
  assert.deepEqual(buttons(chinese).map((b: any) => b.behaviors), buttons(english).map((b: any) => b.behaviors));
  assert.equal(parseModelCardAction({ action: "set_model", key: "openai/fast" })?.action, "set_model");
  assert.equal(parseModelCardAction({ action: "models", provider: "openai", page: 0 })?.action, "models");
  assert.equal(parseModelCardAction({ action: "set_model" }), undefined);
  for (const page of [null, "", undefined, true, false, {}, [], "00", "0.5", "-1", " 0", "1e2", "9007199254740992"])
    assert.equal(parseModelCardAction({ action: "models", provider:"demo", page }), undefined);
});
