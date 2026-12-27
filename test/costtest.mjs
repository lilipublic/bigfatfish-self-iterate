import { apply } from '../index.js';
const defs={}; apply({tools:{register(d){defs[d.name]=d;return()=>{}}},effect(fn){fn()}},{root:'D:/HarnessWork/foreman',usageFile:'C:/Users/huoys/.dsh/.dshw-usage.json',timezone:'Asia/Shanghai'});
const r=await defs.foreman_cost.execute({days:7});
console.log(r.ok); console.log(r.text.slice(-4300));
