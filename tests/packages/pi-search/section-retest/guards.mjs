// Fixed structural falsifiers. Not model inputs.
import {tasks as earlier,pages as synthetic} from "../heldout-current/tasks.mjs";
import {tasks,pages,manifest} from "./tasks.mjs";
export const guards=[];
function add(id,html,expected=false) {
  const url="https://scope.test/"+id;
  const task={id,mode:"fixture",urls:[url],prompts:[]};
  pages[url]="<!doctype html><html><body><main>"+html+"</main></body></html>";
  tasks.push(task);
  guards.push({task,expected});
}
const start='<h2 id="x">Desk</h2><p>Local 19</p>', other='<p>Foreign 83</p>', stop='<h2>West</h2>'+other;
for(const [name,wrapper] of Object.entries({
  aside:'aside',article:'article',nestedSection:'section',main:'main',complement:'div role="complementary"',
  region:'div role="region"',roleHeading:'div role="heading" aria-level="2"',body:'body',
  label:'div aria-label="Elsewhere"',separate:'div id="other"',heading:'h2',sub:'h3',
  invisible:'div style="display:none"',aria:'div aria-hidden="true"'
})) {
  const embedded='<div><div><'+wrapper+'>'+other+'</'+wrapper.split(" ")[0]+'></div></div>';
  add("range-"+name,start+embedded+stop);
  add("owner-"+name,'<section id="x"><h2>Desk</h2><p>Local 19</p>'+embedded+'</section>');
  add("term-"+name,'<dl><dt id="x">Desk</dt><dd>Local 19'+embedded+'</dd></dl>');
}
add("adjacent-section",start+'<section>'+other+'</section>');
add("adjacent-article",start+'<article>'+other+'</article>');
add("adjacent-body",start+'</main></body><body>'+other);
add("hidden-split",start+'<h2 hidden>West</h2>'+other);
add("nested-anchor",'<h2>Group <span id="x">Desk</span></h2>'+other);
add("empty-anchor",'<a id="x"></a>'+other+start.replace(' id="x"',''));
add("anchor-gap",'<a id="x"></a>Foreign 83<h2>Desk</h2><p>Local 19</p>');
add("ambiguous-name",'<a name="x">Elsewhere</a>'+start+stop);
add("ambiguous-hidden",start+'<div hidden><a id="x"></a></div>');
add("duplicate-after",start+stop+'<p id="x">Foreign 83</p>');
add("summary",'<details><summary><section id="x">Desk</section></summary>'+other+'</details>');
add("wrapper",'<section><header><h2 id="x">Desk</h2></header>'+other+'</section>');
add("inner",'<article>'+other+'<p id="x">Local 19</p></article>');
add("double-dd",'<dl><dt id="x">Desk</dt><dd>Local 19</dd><dd>Foreign 83</dd></dl>');
add("wrapped-dt",'<dl><dt id="x">Desk</dt><dd>Local 19</dd><div><dt>Other</dt><dd>Foreign 83</dd></div></dl>');
add("inner-dt",'<dl><dt>Desk <code id="x">Local 19</code></dt><dd>Foreign 83</dd></dl>');
add("nested-dl",'<dl><dt id="x">Desk</dt><dd>Local 19<dl><dt>Other</dt><dd>Foreign 83</dd></dl></dd></dl>');
add("empty",'<section id="x"><h2>Desk</h2></section>'+other);
add("partial-owner",'<section id="x">'+start.replace(' id="x"','')+stop+'</section>');
add("simple",start+stop,true);
add("end-container",'<div>'+start+'</div>'+other,true);
add("own",'<article id="x"><h2>Desk</h2><p>Local 19</p></article><article>'+other+'</article>',true);
add("pair",'<dl><dt id="x">Desk</dt><dd>Local 19</dd></dl>'+other,true);
for (const id of ["scopes","board","observatory","harbor"]) {
  const task=earlier.find(t=>t.id===id);
  tasks.push({...task,prompts:[]});
  pages[task.urls[0]]=synthetic[task.urls[0]];
}
for(const id of ["temp","node"]) tasks.push({id,mode:"fixture",urls:[manifest[id][0]],prompts:[]});
