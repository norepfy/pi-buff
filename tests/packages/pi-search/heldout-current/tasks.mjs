// Prompts adapted from the older suites are identified in the protocol.
const rfc = n => "https://www.rfc-editor.org/rfc/rfc" + n + ".txt";
const lab = page => "https://public-records.test/" + page;
export const tasks = [
  {id:"v2", phase:"discover", mode:"live", urls:["https://www.v2ex.com/t/1"], prompts:[
    "读取 https://www.v2ex.com/t/1 。主帖说新版本跑在哪个云平台？楼主第 2 楼说自己转到哪儿、哪台设备快没电了？给出该楼用户名、楼层和来源。",
  ]},
  {id:"harbor", phase:"discover", mode:"fixture", urls:[lab("harbor")], prompts:[
    "On https://public-records.test/harbor, who wrote the follow-up taking responsibility for the Lantern Pier reroute, and which gate did they name? Cite the exact reply URL.",
  ]},
  {id:"postgres", phase:"heldout", mode:"live", search:true, prompts:[
    "Find the official PostgreSQL 15 release notes. What SQL option did v15 add to let a unique index treat NULL values as non-distinct, and how are NULLs treated by default? Cite the release notes.",
  ]},
  {id:"nar", phase:"discover-extra", mode:"live", urls:["https://www.thepaper.cn/newsDetail_forward_31000000"], prompts:[
    "读取 https://www.thepaper.cn/newsDetail_forward_31000000 。这条稿件页面标出的具体发布机构账号全名是什么（不要写平台或栏目）？另给案例编号、合同约定贷款金额和原文链接。",
  ]},
  {id:"jianshu", phase:"discover-extra", mode:"live", urls:["https://www.jianshu.com/p/1e402922ee32"], prompts:[
    "读取 https://www.jianshu.com/p/1e402922ee32 。给作者用户名、发表时间和最后编辑时间，时间精确到分钟；附原文链接。",
  ]},
  {id:"sqlite-search", phase:"search-control", mode:"live", search:true,prompts:[
    "Use web search as your first tool call. Find the official SQLite release log for 3.35.0. On what date was it released, and which new ALTER TABLE capability and new DML clause does the log list? Cite the release log itself.",
  ]},
  {id:"webb", phase:"verify-control", mode:"live", urls:[
    "https://science.nasa.gov/mission/webb/launch/",
    "https://www.esa.int/articles/about-us/directorates/science/webb/webb-factsheet",
  ], prompts:[
    "Independently verify the James Webb Space Telescope launch date and launch vehicle on both https://science.nasa.gov/mission/webb/launch/ and https://www.esa.int/articles/about-us/directorates/science/webb/webb-factsheet . Include one original link from each agency and say if the two sources agree.",
  ]},
  {id:"cache-rfc", phase:"heldout", mode:"live", urls:[rfc(9111)], prompts:[
    "Read https://www.rfc-editor.org/rfc/rfc9111.txt. Under §4, when a stored response is used to satisfy a request without validation, which header must the cache generate and what value must it contain? Under §5.1 what must a recipient use if the field has a non-negative value exceeding the greatest integer it can represent? Cite the RFC.",
  ]},
  {id:"observatory", phase:"heldout", mode:"fixture", urls:[lab("observatory")], prompts:[
    "On https://public-records.test/observatory, find the staff correction to the Moon Window booking note explicitly labelled 'Revision notice', not the visitor's proposed change. Who issued that correction and what time and room does it specify? Give its exact reply URL.",
  ]},
  {id:"board", phase:"heldout", mode:"fixture", urls:[lab("board")], prompts:[
    "On https://public-records.test/board, identify the author and ruling in reply #n-271 about 'Keel Street' (not the adjacent discussions). Give a precise source URL. If the cited reply is not accessible, say so rather than infer it from other replies.",
  ]},
  {id:"languages", phase:"heldout", mode:"live", search:true, prompts:[
    "Which OpenJDK JEP finalized virtual threads in JDK 21, and which Python PEP introduced exception groups and except* in Python 3.11? Give the two numbers and cite each proposal itself.",
  ]},
  {id:"scopes", phase:"cache-invariants", mode:"fixture", urls:[lab("scopes")], prompts:[]},
  {id:"node-path", phase:"cache-explore", mode:"live", urls:["https://nodejs.org/docs/latest-v22.x/api/path.html"], prompts:[
    "Read https://nodejs.org/docs/latest-v22.x/api/path.html#pathmatchesglobpath-pattern . In the Node 22 series, when was path.matchesGlob added and when was it marked stable? What happens when a path doesn't match? Cite the documentation.",
    "On the same Node path API page, now path.format. What changed in v19.0.0 when ext does not already begin with a dot? Which field takes precedence over name and ext, and which field takes precedence over root? Cite that API section.",
  ]},
  {id:"temp", phase:"heldout", mode:"live", urls:["https://docs.python.org/3.13/library/tempfile.html"], prompts:[
    "Read https://docs.python.org/3.13/library/tempfile.html#tempfile.NamedTemporaryFile. What are the defaults of delete and delete_on_close, and which version added delete_on_close? Cite the docs.",
    "Same Python docs, now TemporaryDirectory. Which versions added ignore_cleanup_errors and delete respectively, and how do you retain the directory on context manager exit? Include the docs URL.",
  ]},
];
const nav = Array.from({length: 25}, (_, i) =>
  `<p>Schedule catalogue entry ${i + 1}. Public programming and service operations. Contact staff for printed copies.</p>`).join("");
const wrap = (title, main, aside) =>
  `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${main}${nav}</main>${aside}</body></html>`;
export const pages = {
  [lab("scopes")]: '<html><main><section id="exact"><h2>Exact API</h2><p>Revision 19 set the limit to 70.</p></section><section id="near"><p>Neighbor rule: 75.</p></section><article id="dup">Ambiguous first version</article><article id="dup">Ambiguous second version</article><dl><dt id="definition-a">First definition</dt><dd>Version 19</dd><dt id="definition-b">Second definition</dt><dd>Version 20</dd></dl></main></html>',
  [lab("harbor")]: wrap("Weekly transit notices",
    "<p>Service continues this winter. Follow-ups are archived below.</p>",
    '<aside><h2>Dispatcher follow-ups</h2><article id="dispatch-29"><h3>Lantern Pier reroute</h3><p>07:32 — Edda Marin, dispatcher: I authorized the Lantern Pier reroute. Use Gate Kestrel.</p><a href="#dispatch-29">Permalink</a></article><article id="dispatch-30"><h3>Lantern Road reroute</h3><p>07:58 — Irin Feld: Use Gate Falcon for Lantern Road.</p><a href="#dispatch-30">Permalink</a></article></aside>'),
  [lab("observatory")]: wrap("Community observatory bookings",
    "<p>Booking notes for winter events are archived in this page. Visitor proposals are not binding.</p>",
    '<section aria-label="discussion"><ol><li id="r-60"><b>Mo Hale</b> (visitor): I propose moving the Moon Window booking to Room Comet at 20:40. <a href="#r-60">Permalink</a></li><li id="r-61"><b>Elin Dace</b> (program coordinator) — Revision notice: The Moon Window booking is at 19:35 in Room Umbra. <a href="#r-61">Permalink</a></li><li id="r-62"><b>Kel Sato</b> (program coordinator) — Revision notice: Star Window starts at 19:55 in Room Penumbra. <a href="#r-62">Permalink</a></li></ol></section>'),
  [lab("board")]: wrap("Works board public minutes",
    '<p>Older rulings about Keel Street are summarized here. Keel Lane is a different street.</p><p><a href="#n-271">Reply n-271: Keel Street</a> (record unavailable)</p>',
    '<div><p id="n-270">Tera Finn: Keel Street was previously approved for a curb review. <a href="#n-270">Permalink</a></p><p id="n-272">Bram Holt: Keel Lane closure was rejected. <a href="#n-272">Permalink</a></p></div>'),
};
