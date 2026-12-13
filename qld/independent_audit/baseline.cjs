// Baseline adapter only: must never be imported by independent Python.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(process.argv[2]),out=path.resolve(process.argv[3]);
const E=require(path.join(root,'qld/src/engine.js'));
const V=require(path.join(root,'qld/research/lib/v2.js'));
const raw=JSON.parse(fs.readFileSync(path.join(root,'qld/research/data/ndx_ms.json')));
const D=E.prepData(raw);D.name='NDX';raw.ib=Array.from(V.inflBlock(D));D.ib=Uint8Array.from(raw.ib);
const iso=i=>new Date(D.day[i]*86400000).toISOString().slice(0,10);
const day=s=>Date.parse(s)/86400000;
const starts=['1999-03-01','2006-06-20','2020-06-01','2021-01-04','2024-01-02'];
const windows=starts.map(s=>[s,iso(D.n-1)]).concat([['2021-01-04','2023-12-29']]);
const cases=[];
for(const [start,end] of windows)for(const strategy of [true,false]){
 const i=E.idxOfDay(D,day(start),true),j=E.idxOfDay(D,day(end),false);
 const weekly=1000000,initial=0;
 const r=E.runBT(D,i,j,{strategy,weeklyKRW:weekly,initialKRW:initial,inflBlock:true},true);
 const keys=['finalAfter','finalPre','irr','twrCagr','mddTwr','taxesPaid','liqTax','contributed'];
 cases.push({start:iso(i),end:iso(j),strategy,weekly,initial,...Object.fromEntries(keys.map(k=>[k,r[k]])),events:r.log.filter(l=>l.type==='exit'||l.type==='reentry').map(l=>[new Date(l.d*86400000).toISOString().slice(0,10),l.type]),vals:Array.from(r.vals),twr:Array.from(r.twr)});
}
fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'raw.json'),JSON.stringify(raw));fs.writeFileSync(path.join(out,'baseline.json'),JSON.stringify(cases));
