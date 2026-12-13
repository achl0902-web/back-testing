const test=require('node:test'), assert=require('node:assert/strict');
const {choose,project}=require('./fdisplay'), {readiness}=require('./fhealth');
const base='fsim-2.1',m3='fsim-3.0-m3';
const dates=['2026-12-04','2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11'];
const rows=dates.map(date=>({date,rev:0,model:base,shadow:{model:m3,operational:{ok:true}}}));
const args={fresh:true,enabled:true,operational:{ok:true},shadow:{model:m3},readiness:readiness(rows,dates)};
test('display gate: fresh, healthy and five distinct consecutive sessions',()=>{
 assert.equal(choose(args).model,m3);
 for(const patch of [{fresh:false},{enabled:false},{operational:{ok:false}},{shadow:null},{readiness:readiness(rows.slice(1,4),dates)},{readiness:readiness([...rows,{...rows.at(-1),rev:1,shadow:null}],dates)}])assert.equal(choose({...args,...patch}).model,base);
});
test('promotion is atomic and reversible; same basis and paired sample only',()=>{
 const old={model:base,items:[{k:'regime',cdf:[.2],verify:{model:base}}],bottleneck:{basis:{model:base}},reentryGates:{model:base},recent:['base'],live:{base:1},liveLatest:{base:2},logN:10,nmcGrid:100};
 const sh={model:m3,display:false,operational:{ok:true,ready:true},items:[{k:'regime',cdf:[.4],verify:{model:m3},mix:{w:.5}}],bottleneck:{basis:{model:m3}},reentryGates:{model:m3}};
 old.shadow=sh;const frozen=structuredClone(old), paired={recent:['paired'],live:{n:2},logN:2,nmcGrid:100};
 const out=project(old,choose(args),paired);
 assert.equal(out.model,m3);assert.equal(out.shadow.display,true);assert.equal(out.items,sh.items);assert.equal(out.bottleneck,sh.bottleneck);assert.equal(out.reentryGates,sh.reentryGates);
 assert.equal(out.legacy.items,old.items);assert.equal(out.recent,paired.recent);assert.equal(out.live,paired.live);assert.equal(out.logN,2);assert.deepEqual(old,frozen);
 const fallback=project(old,choose({...args,operational:{ok:false}}),paired);
 assert.equal(fallback.model,base);assert.equal(fallback.items,old.items);assert.equal(fallback.bottleneck,old.bottleneck);assert.equal(fallback.shadow.display,false);
 assert.throws(()=>project({...old,shadow:{...sh,operational:{ok:true,ready:false}}},choose(args),paired));
});
