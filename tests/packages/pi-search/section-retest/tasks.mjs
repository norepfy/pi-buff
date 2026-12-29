import {readFileSync} from "node:fs";
export const manifest = JSON.parse(readFileSync(new URL("./sources.json",import.meta.url),"utf8"));
const task = (id, anchors, make) => {
  const url=manifest[id][0];
  return {id,urls:[url],anchors,mode:"fixture",prompts:make(...anchors.map(a=>url+"#"+a))};
};
export const tasks = [
  task("mdn",["time","description"],(a,b)=>[
    `At ${a}, how is the delay measured (including its unit) and what values are permitted? Cite the document section.`,
    `Now read ${b}. If an operation finishes first or a competing signal wins, is this timer called off? What alternative does the page give for definitively stopping it early? Cite the document section.`]),
  task("sqlite",["read_transactions_versus_write_transactions","deferred_immediate_and_exclusive_transactions"],(a,b)=>[
    `请核对 ${a}：连接 X 有未结束的读事务，连接 Y 改了数据库，X 在此期间读到的是哪一版？X 看得见 Y 的改动吗？给出处。`,
    `再核对 ${b}：哪一种是默认？如果首先执行的是查询，最初开启哪类事务？另外，独占模式和立即模式在哪种日志模式中等效，在其他模式下对别的连接的读取有什么区别？给出处。`]),
  task("debian",["EXAMPLES","AUTHOR"],(a,b)=>[
    `From ${a}, give the exact example command for a hex dump and the separate example for the default format. Attribute each to the correct example.`,
    `Who does ${b} credit with writing this utility? Cite the credit, not the package maintainers or publisher.`]),
  task("django",["django.views.decorators.csrf.requires_csrf_token","s-why-might-a-user-encounter-a-csrf-validation-failure-after-logging-in"],(a,b)=>[
    `Read ${a}. If request processing by the CSRF middleware has not happened, what template functionality does this decorator restore? Does this decorator itself ever turn the request away? Cite the declaration.`,
    `At ${b}, why can a form fetched earlier fail when a user signs in in a separate tab? What should they do to the old form page? Cite the explanation.`]),
  task("git",["_options_for_drop","_options_for_expire"],(a,b)=>[
    `Under ${a}, what is the scope of the all flag by itself, and what does the single-worktree flag restrict it to? Cite this subsection specifically.`,
    `For the different subcommand at ${b}, compare the two default age cutoffs: how old may normal entries be, and what shorter default applies to entries the current tip cannot reach? Give the two configuration variable names, with attribution.`]),
  task("go",["Duration.Abs","Duration.Truncate"],(a,b)=>[
    `According to ${a}, what is the result in the most-negative int64 edge case including the change in magnitude, and which Go release added this method? Cite that method.`,
    `At ${b}, which direction does the calculation round, and what happens if the supplied step is zero or negative? Cite the method rather than the adjacent rounding method.`]),
];
const lab="https://section-abc.test/scopes";
tasks.push({id:"guards",urls:[lab],mode:"fixture",prompts:[]});
export const pages=Object.fromEntries(Object.entries(manifest).map(([id,[url]])=>[url,
  readFileSync(new URL("./.cache/"+id+".html",import.meta.url),"utf8")]));
pages[lab]=`<!doctype html><html><main>
<section id="exact"><h2>Lake gauge</h2><p>Revision 19 set the limit to 70.</p></section>
<section id="near"><h2>Lake gage</h2><p>Neighbor rule: 75.</p></section>
<article id="dup">First duplicate.</article><article id="dup">Second duplicate.</article>
<div hidden id="hidden-dup">Hidden earlier duplicate.</div><article id="hidden-dup">Visible duplicate.</article>
<dl><dt id="def-a">Definition A</dt><dd>40 units</dd><dt id="def-b">Definition B</dt><dd>50 units</dd></dl>
<a name="legacy"></a><h2>Named only</h2><p>Legacy data.</p>
<h2 id="wrapped">Wrapped scope</h2><p>This wording is in scope.</p><div><h2>Neighbor heading</h2><p>Neighbor content.</p></div>
<h2 id="wide">Over cap</h2><p>${"Boundary paragraph. ".repeat(160)}</p>
<h2 id="last">Last short heading</h2><p>Last fact.</p>
</main></html>`;
// Supplemental adversarial fixture; never exposed to model sessions.
const stressUrl="https://section-abc.test/stress";
tasks.push({id:"stress",urls:[stressUrl],mode:"fixture",prompts:[]});
pages[stressUrl]=`<!doctype html><html><main>
<h2 id="target">Opening hours</h2><p>Desk opens at 09:00.</p>
<div class="layout-widget"><aside aria-label="Independent branch notice"><p>Other branch opens at 06:00.</p></aside></div>
<h2 id="last">Closure dates</h2><p>Closed in December.</p>
</main></html>`;
export const headersByUrl=Object.fromEntries(Object.values(manifest).map(([url,cc])=>[url,cc]));

export const fresh=[
 task("stats",["statistics.mode","statistics.multimode"],(a,b)=>[
  `According to ${a}, how are ties resolved today, when did that change and what happened before? What if there are no observations? Cite this function.`,
  `For ${b}, in what order are tied results reported, what is returned for no observations, and when was the function introduced? Cite the entry.`]),
 task("java",["round(double)","rint(double)"],(a,b)=>[
  `请查 ${a} ，返回类型是什么？正好在两个整数中间时向哪里取，输入非数值 NaN 时又得到什么？附上该重载的出处。`,
  `换成 ${b} ，返回类型、正好居中的取舍规则分别是什么？NaN 和负零会如何处理？请引用这个方法。`]),
 task("ruby",["class-Array-label-Array+Indexes","class-Array-label-Destructive+Selection"],(a,b)=>[
  `In the three-element example at ${a}, which negative and nonnegative positions are valid, and what does minus two refer to? Cite the section.`,
  `Now at ${b}, give the resulting array for each of the two calls that use the same less-than condition. Name the calls and cite that example.`]),
 task("postgres",["SQL-INTERSECT","SQL-EXCEPT"],(a,b)=>[
  `核对 ${a} ：左右两边某一行各出现 m 和 n 次，加 ALL 后结果中有几次？与 UNION 相比谁优先？注明具体小节。`,
  `再看 ${b} ，同样的问题：加 ALL 后这一行保留几次？它与 UNION 的优先级有何关系？给出小节出处。`]),
 task("rust",["dangling-references","the-rules-of-references"],(a,b)=>[
  `From ${a}, why is the example's attempted return unsafe, and what does the corrected function return instead? Cite the explanation.`,
  `At ${b}, what two rules does the book recap? Include the permitted counts and cite this recap.`]),
 task("w3",["changes-20210805","changes-since-CR"],(a,b)=>[
  `In ${a}, what clarification was made about case and what was removed from the property tables? Cite that revision period.`,
  `Looking back to ${b}, what punctuation mistake was fixed and which property lost a trailing link? Cite that change list.`]),
];
