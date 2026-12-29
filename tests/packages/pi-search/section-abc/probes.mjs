export async function probeMatrix({worker,emit,selected,tasks,meas}) {
  const guards=tasks.find(t=>t.id==="guards");
  const matrix=[
    ["miss",guards,"exact",{match:"upper threshold"},true],
    ["hit",guards,"exact",{match:"Revision 19"},false],
    ["partial",guards,"exact",{match:["Revision 19","upper threshold"]},true],
    ["neighbor-literal",guards,"exact",{match:"Neighbor rule: 75."},true],
    ["unfiltered",guards,"exact",{},false],
    ["offset",guards,"exact",{match:"upper threshold",offset:1},false],
    ["limit",guards,"exact",{match:"upper threshold",limit:12},false],
    ["host-envelope",guards,"exact",{match:"upper threshold"},false,42],
    ["body",guards,"exact",{match:"upper threshold",body:true},false],
    ["links",guards,"exact",{match:"upper threshold",links:true},false],
    ["record",guards,"exact",{match:"upper threshold",recordId:"19"},false],
    ["mobile",guards,"exact",{match:"upper threshold",mobile:true},true],
    ["unanchored",guards,"",{match:"upper threshold"},false],
    ["stale",guards,"gone",{match:"upper threshold"},false],
    ["duplicate",guards,"dup",{match:"upper threshold"},false],
    ["earlier-hidden-duplicate",guards,"hidden-dup",{match:"upper threshold"},false],
    ["legacy-name",guards,"legacy",{match:"upper threshold"},false],
    ["shared-definition",guards,"def-a",{match:"upper threshold"},false],
    ["wrapped-peer",guards,"wrapped",{match:"upper threshold"},false],
    ["cap",guards,"wide",{match:"upper threshold"},false],
    ["last-heading",guards,"last",{match:"upper threshold"},true],
  ];
  for (const task of selected)
    matrix.push([task.id+"-warm-miss",task,task.anchors[1],{match:"wording not present in this section 492!"},true]);
  for (const [label,task,anchor,extra,expected,bytes] of matrix) {
    const url=task.urls[0]+(anchor?"#"+anchor:""), byArm={};
    for(const arm of ["A","B","C"]) {
      const rig=await worker(task,arm,AbortSignal.timeout(12000),bytes);
      try {
        const read=args=>rig.call({name:"read_page",args});
        const cold=await read({url:task.urls[0],limit:250,...(extra.mobile?{mobile:true}:{})});
        const test=await read({url,...extra}), plain=await read({url,...Object.fromEntries(
          Object.entries(extra).filter(([k])=>k!=="match"))});
        const ret=meas(test);
        const body=plain.text.split("\n").slice(1).join("\n");
        const hint=B=>B.match(/The exact URL section exists \((\d+) characters\)/)?.[1];
        byArm[arm]={cold:meas(cold),test:ret,unfiltered:meas(plain),
          indicatesExactLength:arm==="B"&&Number(hint(test.text))===body.length,
          fullReadVerified:arm==="C"&&test.text.startsWith(plain.text+"\n"),
          noNeighbor:!ret.activation||!(/Neighbor (?:rule|heading|content)/.test(test.text.split("\n").slice(1).join("\n"))),
          hintOnly:label!=="miss"||arm!=="B"||!test.text.includes("Revision 19 set the limit to 70.")};
      } finally {await rig.close();}
    }
    const {A,B,C}=byArm;
    const pass=A.test.activation===null && B.test.activation===(expected?"B":null) &&
      C.test.activation===(expected?"C":null) && [A,B,C].every(x=>x.cold.replay.length===1 &&
      x.test.requests===0 && x.test.replay.length===0 && x.unfiltered.replay.length===0 &&
      x.noNeighbor && x.hintOnly && x.unfiltered.hash===A.unfiltered.hash) &&
      (expected?B.indicatesExactLength&&C.fullReadVerified:A.test.hash===B.test.hash&&A.test.hash===C.test.hash);
    emit({label,id:task.id,anchor,extra,expected,pass,byArm});
  }
}

export async function stress({worker,emit,tasks,meas}) {
  const task=tasks.find(t=>t.id==="stress");
  const url=task.urls[0]+"#target";
  const byArm={};
  for(const arm of ["A","B","C"]) {
    const rig=await worker(task,arm,AbortSignal.timeout(12000));
    try {
      const read=args=>rig.call({name:"read_page",args:{url,...args}});
      const test=await read({match:"daily schedule"}),plain=await read({});
      const intruder="Other branch opens at 06:00.";
      byArm[arm]={test:meas(test),unfiltered:meas(plain),leaks:test.text.includes(intruder),
        unfilteredContainsNeighbor:plain.text.includes(intruder)};
    } finally {await rig.close();}
  }
  emit({label:"nested-independent-sidebar-in-heading-range",expected:"no scoped promotion",
    pass:Object.values(byArm).every(x=>!x.test.activation&&!x.leaks),byArm});
}

