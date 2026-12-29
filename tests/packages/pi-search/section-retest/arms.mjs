// Generate the isolated variant from stock source. No production imports or writes.
function replace(src, from, to) {
  if (src.split(from).length!==2) throw Error("Source pin mismatch");
  return src.replace(from,to);
}
export function semanticABC(src) {
  src=replace(src,"function section(target) {",`
// Only promote ranges whose actual extraction has one identifiable owner.
// A normal read can be more permissive; do not change what it returns.
const flow = new Set("a abbr b blockquote br button code dd details div dl dt em i kbd li ol p pre samp small span strong sub summary sup table tbody td th thead tr ul var".split(" "));

function pair(dl, term) {
  const parts = dl.children.filter(n => n.name || n.type === "text" && n.data.trim());
  return parts.length === 2 && parts[0] === term && parts[1].name === "dd" && content(parts[1]).trim();
}

function bounded(target, first, stop) {
  const id = target.attribs.id;
  let root = target, bodies = 0;
  for (; root.parent; root = root.parent) {
    if (root.name === "aside" || root.attribs?.role && root.attribs.role !== "main" || root.attribs?.["aria-hidden"] === "true") return false;
  }
  for (let n = root.children[0]; n; n = n.children?.[0] ?? next(n)) {
    if (n.name === "body" && ++bodies > 1) return false;
    if (n !== target && n.attribs?.id === id || n.name === "a" && n.attribs.name === id) return false;
  }

  const term = target.name === "dt";
  const owner = first === target && ["section", "article"].includes(target.name);
  if (term) {
    if (first.name !== "dl" || !pair(first, target)) return false;
  } else if (owner) {
    if (!first.children.some(n => n.name && !heading.test(n.name) && content(n).trim())) return false;
  } else if (!heading.test(first.name) || target !== first || !content(first).trim()) return false;

  let titled = false;
  const after = stop || next(first.parent);
  for (let n = first; n && n !== after; n = n.children?.[0] ?? next(n)) {
    if (!n.name) continue;
    const a = n.attribs;
    if (hidden(n) || a.style || a.role && n.children.length ||
        a["aria-hidden"] === "true" || (a["aria-label"] || a["aria-labelledby"]) &&
        !["a", "button"].includes(n.name)) return false;
    if (owner && n === first) continue;
    // An anonymous layout block can contain another body. Only accept
    // structured blocks (e.g. a listing or a definition list) in this position.
    if (n.name === "div" && n.parent === (owner ? first : first.parent) &&
        !n.children.every(c => ["dl", "pre", "details"].includes(c.name) ||
          !c.name && !c.data?.trim())) return false;
    if (heading.test(n.name)) {
      if (titled || !(n === first || owner && n.parent === first)) return false;
      titled = true;
    } else if (!flow.has(n.name)) return false;
    if (n !== target && a.id && !["dt", "a", "details"].includes(n.name) &&
        !(n.name === "span" && !n.children.length)) return false;
    if (term && n.name === "dl" && n !== first) {
      const child = n.children.find(c => c.name === "dt");
      if (!child?.attribs.id?.startsWith(id + ".") || !pair(n, child)) return false;
    }
  }
  return true;
}

function section(target, focus) {`);
  src=replace(src,"if (rest?.trim()) return content(h) + rest;",`if (rest?.trim()) {
      if (focus) focus.exactScoped = bounded(target, h, end);
      return content(h) + rest;
    }`);
  src=replace(src,"if (parent) return content(parent);",`if (parent) {
    if (focus) focus.exactScoped = bounded(target, parent, next(parent));
    return content(parent);
  }`);
  return replace(src,"const result = section(node);","const result = section(node, focus);");
}
export const prefix = {
  B:"The exact URL section exists (",
  C:"Some or all literals did not match. Showing the complete bounded URL section.",
};
export function pageABC(src,arm) {
  if (!["B","C"].includes(arm)) throw Error("Unexpected arm.");
  src=replace(src,'      return "[" +','      const receipt = "[" +');
  const end='        (notes.length ? "\\n" + notes.join("\\n") : "");';
  return replace(src,end,end+`
      if (id === "http" && !offset && !missing && !screenAlternate && !policy.secrets.size &&
          focus.exactScoped && literals.some(term => !seen.has(term))) {
        const section = extracted.replace(/[ \\t]+/g, " ").replace(/ *\\r?\\n[ \\r\\n]*/g, "\\n");
        const hint = receipt + "\\nThe exact URL section exists (" + section.length +
          " characters). Omit match to read it.";
        const full = receipt.slice(0, receipt.indexOf("\\n") + 1) + section +
          "\\nSome or all literals did not match. Showing the complete bounded URL section." +
          notes.filter(note => note.startsWith("No match in extracted text for:")).map(note => "\\n" + note).join("");
        const fits = value => pageWindow(value, 0, Infinity, output).next === value.length;
        if (section.length <= Math.min(2500, size) && fits(hint) && fits(full)) return ${arm==="B"?"hint":"full"};
      }
      return receipt;`);
}
