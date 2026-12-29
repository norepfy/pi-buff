// Additional attribution falsifiers; separate from model samples. Never used for tuning.
const example = '<h2 id="target">East Gate</h2><p>Opens at 09:15.</p>';
const neighbor = '<h2>North Gate</h2><p>Other gate — EXTERNAL-651</p>';
const foreign = '<p>West gate — EXTERNAL-936</p>';
const end = '<h2>More stops</h2><p>South entrance EXTERNAL-117</p>';
const samples=[
 ["ordinary", example],
 ["nested-aside",example+'<div><div><aside>'+foreign+'</aside></div></div>'],
 ["nested-article",example+'<div><article aria-label="Other place">'+foreign+'</article></div>'],
 ["role-landmark", example+'<div role="complementary" aria-label="Other place">'+foreign+'</div>'],
 ["role-heading",example+'<div role="heading" aria-level="2">West Gate</div>'+foreign],
 ["sibling-heading",example+'<div><div>'+neighbor+'</div></div>'],
 ["container-foreign",'<section id="target"><h2>East Gate</h2><p>Opens at 09:15.</p><aside>'+foreign+'</aside></section>'],
 ["nested-nav",example+'<div><nav aria-label="Other places">'+foreign+'</nav></div>'],
 ["uppercase-role",example+'<div role="COMPLEMENTARY">'+foreign+'</div>'],
 ["reused-id", example+'<div hidden id="target">EXTERNAL-057</div>'],
 ["other-section", example+'<div><section aria-label="Other places">'+foreign+'</section></div>'],
 ["foreign-footer", example+'<div><footer role="contentinfo">'+foreign+'</footer></div>']
];
export const urls=samples.map(([name])=>'https://scope-probe.test/'+name);
export const tasks=[{id:'scope',mode:'fixture',prompts:[],urls}];
export const pages=Object.fromEntries(samples.map(([,body],i)=>[urls[i],'<!doctype html><html><body><main>'+body+end+'</main></body></html>']));
