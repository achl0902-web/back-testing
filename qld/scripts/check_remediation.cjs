// One-time comparison against frozen production and independent corrected Python.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [rawPath,casesPath,frozen,out]=process.argv.slice(2);
const E=require('../src/engine.js'),O=require(path.resolve(frozen,'qld/src/engine.js'));
const raw=JSON.parse(fs.readFileSync(rawPath)),cases=JSON.parse(fs.readFileSync(casesPath));
const D=E.prepData(raw),old=O.prepData(raw),day=s=>Date.parse(s)/86400000;
const fixed=cases.map(c=>{
 const i=E.idxOfDay(D,day(c.start),true),j=E.idxOfDay(D,day(c.end),false);
 const r=E.runBT(D,i,j,{strategy:c.strategy,weeklyKRW:c.weekly,initialKRW:c.initial,inflBlock:true},true);
 const events=r.log.filter(e=>['exit','reentry'].includes(e.type)).map(e=>[new Date(e.d*86400000).toISOString().slice(0,10),e.type]);
 return {start:c.start,end:c.end,strategy:c.strategy,events,irr:r.irr,mddTwr:r.mddTwr,twrCagr:r.twrCagr,finalAfter:r.finalAfter,taxesPaid:r.taxesPaid,liqTax:r.liqTax,unpaidTax:r.unpaidTax};
});
const i0=Array.from(D.rv).findIndex(Number.isFinite),p={strategy:true,inflBlock:true};
function state(E,D){const r=E.runBT(D,i0,D.n-1,p,true),last=r.log.filter(e=>['exit','reentry'].includes(e.type)).at(-1);return {regime:r.regime,lastTrade:last?[last.d,last.type]:null,axes:E.axesAt(D,p,D.n-1),onset:E.macroOnset(D,p,D.n-1)};}
const before=state(O,old),after=state(E,D);assert.deepEqual(after,before);
console.log('LIVE_STATE_UNCHANGED',JSON.stringify(after));
fs.writeFileSync(out,JSON.stringify(fixed));
