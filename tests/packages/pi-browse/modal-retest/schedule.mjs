export const schedule = [
  ...[401,402].flatMap(seed=>["overlay","dynamic","long","multi"].map(k=>["original",k,seed])),
  ["anchor","anchor",403], ["anchor","anchor",404],
  ["prior","overlay",511], ["prior","overlay",512], ["discovery","overlay",303],
  ...[731,732].flatMap(seed=>["tour","permit"].map(k=>["fresh",k,seed]))
].map(([set,kind,seed])=>({set,kind,seed,order:seed%2?"AB":"BA",file:"trial-"+kind+"-"+seed+".jsonl"}));
