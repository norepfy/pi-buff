// Frozen test-only intervention: earlier selection of an existing direct HTTP view.
export function prototype(index) {
  const before = "If any needed fact is still unverified, try body for omitted HTML text or mobile for a different representation. Keep mobile: true when switching that view to body or recordId.";
  const after = "For replies or bylines outside the article, start with body: true and a focused match; this can return article and discussion together. Use links when a permalink is needed. If evidence is still missing, try mobile on the same URL; keep mobile: true when switching that view to body or recordId. Verify attribution within the target reply.";
  if (index.split(before).length !== 2) throw Error("Expected the pinned current description.");
  return index.replace(before,after);
}
