const test = require('node:test'), assert = require('node:assert/strict');
const {check, readiness} = require('./fhealth.js');
const keys=['vol','crash','trend','expand','infl','regime'];
const candidate=(cand,w,p)=>({cand,w,cdf:[p],cnt:[5000*p]});
function fixture(){
  const items=keys.map(k=>({k,cand:'A',start:1,now:1,cdf:[.2],cnt:[1000]}));
  const shadow={model:'fsim-3.0-m3',display:false,grid:{from:'1988-01-01',step:2,nmc:100},items:keys.map(k=>({k,start:1,now:1,cdf:[.225],cnt:[1125],verify:{model:'fsim-3.0-m3'},mix:{components:[candidate('A',.75,.2),candidate('B',.25,.3)]}}))};
  return {items,bottleneck:null,shadow,ck:[5],nmc:5000,confirmed:null,H:60};
}
test('shadow contract: probabilities, weights and model identity',()=>{
  assert.equal(check(fixture()).ok,true);
  for(const edit of [f=>f.shadow.items[0].mix.components[0].w=.4,f=>f.shadow.items[0].verify.model='fsim-2.1',f=>f.shadow.items[0].cdf[0]=.7,f=>f.shadow.display=true,f=>f.nmc=100]){
    const f=fixture();edit(f);assert.equal(check(f).ok,false);
  }
});
test('operational gate requires five consecutive distinct successful sessions',()=>{
  const dates=['2026-12-04','2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11'];
  const records=dates.map(date=>({date,rev:0,model:'fsim-2.1',shadow:{model:'fsim-3.0-m3',operational:{ok:true}}}));
  assert.equal(readiness(records,dates).ready,true);
  assert.equal(readiness(records.filter(r=>r.date!==dates[1]),dates).ready,false);
  assert.equal(readiness(Array.from({length:10},(_,rev)=>({...records.at(-1),rev})),dates).ready,false);
  assert.equal(readiness([...records,{...records.at(-1),rev:1,shadow:{model:'fsim-3.0-m3',operational:{ok:false}}}],dates).ready,false);
});
