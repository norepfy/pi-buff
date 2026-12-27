export function exit(job, code, time) {
  const event = { key: "wake:exit:" + job, state: code ? "failure" : "result", text: job + ": exit_" + code };
  if (time === undefined) return event;
  return { ...event, time, text: event.text + " (seen at " + new Date(time).toISOString() + ")" };
}

export function events(sm, records, type = "pi-wake") {
  const display = type === "wake";
  let content = display ? "📋 " : "🔔 ";
  const items = records.map(({ text, ...item }, i) => {
    if (i) content += " / ";
    const start = content.length;
    content += text;
    return { ...item, start, end: content.length };
  });
  return sm.appendCustomMessageEntry(type, content + " ⏹", display,
    { history: { kind: "events", items } });
}
