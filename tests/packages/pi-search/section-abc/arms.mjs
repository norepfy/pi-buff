import {patchSemantic} from "../heldout-current/cache-prototype.mjs";

function replace(src, from, to) {
  if (src.split(from).length !== 2) throw Error("Source pin does not match.");
  return src.replace(from,to);
}
export function semanticABC(src) {
  // Reuse the previous candidate's bounded cases, but count all IDs, including
  // hidden IDs before the target, and reject wrapped peer headings.
  let result=patchSemantic(src);
  result=replace(result,
`function hasAnotherId(node, id) {
  for (let cursor = node.children?.[0] ?? next(node); cursor;) {
    if (hidden(cursor)) {
      cursor = next(cursor);
      continue;
    }
    if (cursor.attribs?.id === id) return true;
    cursor = cursor.children?.[0] ?? next(cursor);
  }
  return false;
}`,
`function uniqueId(document, id) {
  let count = 0;
  for (let cursor = document.children[0]; cursor; cursor = cursor.children?.[0] ?? next(cursor)) {
    if (cursor.attribs?.id === id && ++count === 2) return false;
  }
  return count === 1;
}

function includesPeer(first, end, rank) {
  for (let cursor = first; cursor && cursor !== end;) {
    if (!hidden(cursor) &&
        (heading.test(cursor.name) && cursor.name <= rank ||
         cursor.parent === first.parent && ["section", "article", "aside"].includes(cursor.name))) return true;
    cursor = (!hidden(cursor) && cursor.children?.[0]) || next(cursor);
    // At the end of the parent the extracted heading range ends, too.
    if (!end && cursor && !isWithin(cursor, first.parent)) break;
  }
  return false;
}

function isWithin(node, parent) {
  for (; node; node = node.parent) if (node === parent) return true;
  return false;
}`);
  result=replace(result,"if (resolved) resolved.bounded = true;",
    "if (resolved) resolved.bounded = !includesPeer(h.next, end, h.name);");
  return replace(result,"!hasAnotherId(node, id)","uniqueId(document, id)");
}
export const prefix = {
  B:"The exact URL section exists (",
  C:"Some or all literals did not match. Showing the complete bounded URL section.",
};
export function pageABC(src,arm) {
  if (!["B","C"].includes(arm)) throw Error("Unexpected arm.");
  const before=`      const { start, next } = pageWindow(text, offset, size, output);
      const notes = [];`;
  return replace(src,before,`      let sectionNote;
      if (id === "http" && !offset && focus.exactScoped && literals.some(term => !seen.has(term))) {
        // Same normalization as a fresh, unfiltered read of the exact anchor.
        const section = extracted.replace(/[ \\t]+/g, " ").replace(/ *\\r?\\n[ \\r\\n]*/g, "\\n");
        const hint = "The exact URL section exists (" + section.length +
          " characters). Omit match to read it.";
        const fullNote = "Some or all literals did not match. Showing the complete bounded URL section.";
        const fits = value => pageWindow(value, 0, Infinity, output).next === value.length;
        if (section.length <= Math.min(2500, size) &&
            pageWindow(section, 0, size, output).next === section.length &&
            fits(section + "\\n" + fullNote) && fits(text + "\\n" + hint)) {
          ${arm==="B" ? "sectionNote = hint;" : "text = section; sectionNote = fullNote;"}
        }
      }
      const { start, next } = pageWindow(text, offset, size, output);
      const notes = sectionNote ? [sectionNote] : [];`);
}
