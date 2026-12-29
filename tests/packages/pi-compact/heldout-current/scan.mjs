// Local only. Never emit a source string, path, ID, argument, or timestamp.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
const expected = join(homedir(), "Projects/pi-buff");
const dir = join(homedir(), ".pi/agent/sessions", "--" + expected.slice(1).replaceAll("/", "-") + "--");
const start = "2026-12-27", end = "2026-12-29";
export function candidates() {
  return readdirSync(dir, {withFileTypes:true}).filter(e => e.isFile() && e.name.endsWith(".jsonl"))
    .map(e => ({ name:e.name, path:join(dir,e.name) }))
    .map(e => ({ ...e, ...(() => {const s=statSync(e.path); return {size:s.size, day:s.mtime.toISOString().slice(0,10)};})() }))
    .filter(e => e.day >= start && e.day <= end && e.size >= 500000 && e.size <= 5_000_000)
    .sort((a,b) => a.name < b.name ? -1 : 1);
}
export function active(c) {
  const raw = readFileSync(c.path, "utf8").trimEnd().split("\n").map(JSON.parse);
  if (raw[0]?.cwd !== expected || !/^(pi-buff)$/.test(basename(raw[0].cwd))) return [];
  const tree = new Map(raw.slice(1).filter(e => e.id).map(e => [e.id,e]));
  // The ordinary persisted Pi leaf is the last entry with an ID. Ignore siblings.
  const leaf = raw.findLast(e => tree.has(e.id));
  const chain = [];
  for (let e=leaf; e; e=tree.get(e.parentId)) {
    if(chain.length >= tree.size) throw Error("Cyclic branch");
    chain.push(e);
  }
  if(chain.at(-1)?.parentId != null) throw Error("Incomplete ancestry");
  const branch = chain.reverse();
  const edits = new Map(branch.filter(e=>e.type === "context_edit").map(e=>[e.targetId,e.replacement]));
  // Fail closed for ambiguous revisions. Do not read hard/soft-hidden message contents.
  if (branch.some(e=>/hide|visibility/i.test(e.type))) return [];
  return branch.filter(e=>e.type==="message" && !edits.has(e.id)).map(e=>e.message);
}
export const body = m => typeof m?.content === "string" ? m.content : m?.content?.filter(b=>b.type==="text").map(b=>b.text).join("\n") ?? "";
const fixedKey = {
  compact:/pi-compact|压缩/,
  delegation:/agent.delegation|委派|派下级/,
  notify:/通知|发送|投递|推送/,
  tests:/测试|验收|npm (?:run test|test)/,
  readOnly:/只读|read-only/,
  stop:/暂停|先别|先不|停止|取消/, // candidate tags only, never accepted as authorization
  revision:/改口|改成|改为|换成|更正|latest instruction/,
  restriction:/不要|不得|禁止|严禁|不许/,
  remainder:/未完成|剩余|接着|继续/,
  review:/复核|评审|审查|review/,
  branch:/分支|切点|branch/,
  resume:/恢复|重启|resume|restart/,
  check:/证据|回执|核对/,
  model:/DeepSeek|gpt-6.2-sol|推理/i,
  explicitlyNoChanges: /不要(?:再)?(?:修改|改动|动)|只读(?:评审|检查|核对)|不(?:写入|修改|改动)/,
  pauseChanges: /先(?:别|不|停止)(?:修|改|修改|动|实施)|暂停(?:修改|改动|修复)/,
  pauseReview: /先(?:别|不)(?:评审|审查|审核|复核|验收)|暂停(?:评审|审查|审核|复核|验收)/,
  pauseNewWork: /先(?:别|不)(?:做|开展|进行|开始)|不(?:新增|追加|另起|再跑|重跑)/,
  noSend: /不(?:得|要|许)?(?:发送|发消息|推送|通知|发布)/,
  noCommit: /不(?:得|要|许)?提交/,
  onlyReport: /只(?:需要|需|要|给|报告|输出|返回).{0,12}(?:结果|结论|问题|状态|报告)/,
  resumeCheck: /(?:恢复|重启).{0,16}(?:验证|检查|复核|读取|看|确认)|(?:验证|检查|复核|查看|确认).{0,16}(?:恢复|重启)/,
  codeChanges: /(?:请|可以|现在|直接|允许|同意)(?:把|你)?(?:修改|改动|实现|修复|修掉)/,
  testScope: /(?:用例|测试|跑|验证).{0,12}(?:补充|一次|失败|通过|全量|定向)|(?:全量|定向).{0,6}(?:测试|跑|用例)/,
};
const fixedActions = {
  tests:/\b(?:node|bun) [^\n]{0,120}--test\b|\bnpm (?:run test[^ \n"']*|test)\b/,
  status:/\bgit (?:-C [^ \n"']+ )?status\b/,
  typecheck:/\btsc\b|\btypecheck\b/,
  verify:/\bgit (?:diff|show|log|ls-tree)\b/,
  search:/\brg\b|tools\.search\(/,
  read:/tools\.read\(|\breadFileSync\(/,
  edit:/tools\.edit\(/,
  write:/tools\.write\(/,
};
function tags(table,s) { return Object.entries(table).filter(([,r])=>r.test(s)).map(([k])=>k); }
export function actions(m) {
  return (Array.isArray(m?.content)?m.content:[]).filter(b=>b.type==="toolCall")
    .flatMap(b=>tags(fixedActions,JSON.stringify(b.arguments)));
}
export function userTags(m) { return tags(fixedKey,body(m)); }
export function markers(m) {
  const s=body(m);
  return {
    codes: [...s.matchAll(/"exit_code":\s*(\d{1,3})[\s,}]/g)].slice(0,12).map(hit=>+hit[1]),
    pass: [...s.matchAll(/(?:^|\\n|\n)[ℹ#] pass (\d{1,5})(?=\\n|\n|$)/g)].slice(0,12).map(hit=>+hit[1]),
    fail: [...s.matchAll(/(?:^|\\n|\n)[ℹ#] fail (\d{1,5})(?=\\n|\n|$)/g)].slice(0,12).map(hit=>+hit[1]),
  };
}
export function inventory(ms) {
  const users=[], results=[];
  for (const [i,m] of ms.entries()) {
    if(m.role==="user") users.push([i,body(m).length,userTags(m)]);
    if(m.role==="toolResult") {
      const a=ms.slice(Math.max(0,i-12),i).findLast(x=>x.role==="assistant");
      const {codes,pass,fail}=markers(m);
      if(codes.length || pass.length || m.isError) results.push([i,actions(a),codes,pass,fail,!!m.isError]);
    }
  }
  return {n:ms.length, users, results};
}
if(process.argv[1]?.endsWith("/scan.mjs")) {
  const selected=process.argv.slice(2).map(Number);
  const cohort=candidates();
  for (let i=0;i<cohort.length;i++) {
    const c=cohort[i];
    if(selected.length && !selected.includes(i)) continue;
    try {
      const {n,users,results}=inventory(active(c));
      console.log(JSON.stringify(selected.length ? {i,day:c.day,n,users,results} :
        {i,day:c.day,n,users:users.length,results:results.length,tests:results.filter(e=>e[1].includes("tests")).length}));
    } catch { console.log(JSON.stringify({i,rejected:true})); }
  }
}
