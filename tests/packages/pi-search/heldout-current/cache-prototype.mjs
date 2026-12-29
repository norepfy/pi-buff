// Test-only patch: return a short exact URL section when literal excerpts miss evidence.
function replace(text, before, after) {
  if (text.split(before).length !== 2) throw Error("Expected the pinned pi-search source.");
  return text.replace(before,after);
}
export function patchSemantic(text) {
  text=replace(text,"function section(target) {","function section(target, resolved) {");
  text=replace(text,
`    if (rest?.trim()) return content(h) + rest;
  }
  const parent = closest(target, ["dl", "article", "section"]);
  if (parent) return content(parent);
}`,
`    if (rest?.trim()) {
      if (resolved) resolved.bounded = true;
      return content(h) + rest;
    }
  }
  const parent = closest(target, ["dl", "article", "section"]);
  if (parent) {
    if (resolved) resolved.bounded = parent === target && parent.name !== "dl" ||
      parent.name === "dl" && closest(target, ["dt"])?.parent === parent &&
      parent.children.filter(node => node.name === "dt").length === 1;
    return content(parent);
  }
}

function hasAnotherId(node, id) {
  for (let cursor = node.children?.[0] ?? next(node); cursor;) {
    if (hidden(cursor)) {
      cursor = next(cursor);
      continue;
    }
    if (cursor.attribs?.id === id) return true;
    cursor = cursor.children?.[0] ?? next(cursor);
  }
  return false;
}`);
  return replace(text,
`        const result = section(node);
        if (result?.trim()) {
          focus.section = true;
          return result;`,
`        const resolved = {};
        const result = section(node, resolved);
        if (result?.trim()) {
          focus.section = true;
          focus.exactScoped = resolved.bounded === true && !hasAnotherId(node, id);
          return result;`);
}
export function patchPage(text) {
  return replace(text,
`      text = view ? view.text : select(extracted).filter(Boolean).join(gap);
      const { start, next } = pageWindow(text, offset, size, output);
      const notes = [];`,
`      text = view ? view.text : select(extracted).filter(Boolean).join(gap);
      const notes = [];
      if (id === "http" && focus.exactScoped && !offset && literals.some(term => !seen.has(term))) {
        const section = extracted.replace(/[ \\t]+/g, " ").replace(/ *\\r?\\n[ \\r\\n]*/g, "\\n");
        // Never substitute a partial or out-of-scope preview. Honor the same output budget.
        const full = section.length <= Math.min(2500, size) && pageWindow(section, 0, size, output).next === section.length;
        if (full) {
          text = section;
          notes.push("Some or all literals did not match. Showing the bounded section identified by the URL.");
        }
      }
      const { start, next } = pageWindow(text, offset, size, output);`);
}
