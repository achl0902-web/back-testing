#!/usr/bin/env node
// Independent research only: no mutation of production data or trading parameters.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const R=path.join(__dirname,'..'),E=require('../src/engine'),F=require('../src/forecast'),X=require('../src/fsim'),G=require('../src/fselect'),VF=require('../src/fverify'),P4=require('../src/fphase4'),M=require('../src/fm3'),FG=require('../src/fgates'),K=require('../research/lib/catalog'),V=require('../research/lib/v2');
const raw=JSON.parse(fs.readFileSync(path.join(R,'research/data/ndx_ms.json'))), D0=E.prepData(raw);D0.name='P5';raw.ib=Array.from(V.inflBlock(D0));
const S=X.prepare(raw),D=S.D,H=X.H,day=Array.from(D.day),N=1000,REPS=5000,KEYS=['votes','ma20','calm','infl'];
const date=t=>F.ISO(day[t]), round=x=>Number.isFinite(x)?+x.toFixed(6):null;
const actual=Object.fromEntries(KEYS.map(k=>[k,new Uint8Array(D.n)]));
const ep=new Int32Array(D.n);
for(let t=0;t<D.n;t++){
 actual.votes[t]=['vol','crash','trend','expand'].reduce((a,k)=>a+S.A[k][t],0)<=E.DEFAULTS.reMaxVotes?1:0;
 actual.ma20[t]=D.px[t]>D.ma[20][t]?1:0; actual.calm[t]=D.vols.rv10[t]<D.v60[t]?1:0;actual.infl[t]=S.A.infl[t]?0:1;
 if(t)ep[t]=ep[t-1]+(S.A.regime[t]!==S.A.regime[t-1]?1:0);
}
const durations=Object.fromEntries(KEYS.map(k=>{let a=new Int32Array(D.n);for(let t=1;t<D.n;t++)a[t]=actual[k][t]===actual[k][t-1]?Math.min(500,a[t-1]+1):0;return [k,a]}));
const first=(k,t)=>{for(let h=1;h<=H;h++)if(actual[k][t+h])return h;return H+1;};
const g=G.buildGrid(S,'2003-01-01',2,{full:true}),g3=G.buildGrid(S,'1988-01-01',2,{full:true}),PS=P4.prepare(S,g3),feats=VF.makeFeats(S);
const rows=Object.fromEntries(KEYS.map(k=>[k,[]]));
const rps=(cdf,a)=>cdf.reduce((s,p,j)=>s+(p-(a<=j+1?1:0))**2,0)/H;
const quant=(cdf,q)=>{let i=cdf.findIndex(p=>p>=q-1e-12);return i<0?H+1:i+1;};
const cumulative=(xs)=>{let hit=new Float64Array(H);for(const x of xs)if(x<=H)hit[x-1]++;for(let h=1;h<H;h++)hit[h]+=hit[h-1];return hit;};
const cdf=(r)=>Array.from(r.full,x=>x/r.n);
const score=(a,dist)=>({r:rps(dist,a),p:quant(dist,.5),q1:quant(dist,.25),q3:quant(dist,.75),p20:dist[19]});
const gateSeries=(fc,c)=>{const [p,m]=c.split(':');return FG.summarize(fc.res[p].paths,m==='flat'?[fc.inflF.ib]:fc.inflM.map(x=>x.ib));};
const split=E.idxOfDay(D,F.DAY('2010-01-01'),true);
for(const t of g.ts){
 if(t+H>=D.n||S.A.regime[t]!==0)continue;
 const active=KEYS.filter(k=>!actual[k][t]);if(!active.length)continue;
 const base=G.selectProb(g,'regime',0,t).cand;
 const sel=M.selectToday(S,g3,PS,t).regime;
 const keep=[...new Set([base,sel.a,sel.b].map(x=>x.split(':')[0]))];
 const fc=X.forecastAll(S,t,{nmc:N,full:true,keepPaths:keep});
 const b=gateSeries(fc,base),a3=gateSeries(fc,sel.a),b3=sel.a===sel.b?a3:gateSeries(fc,sel.b);
 for(const k of active){
  const a=first(k,t), past=rows[k].filter(x=>x.t>=t-G.WIN&&x.t+H<t);
  const ft=[...feats('regime',t,0),durations[k][t]], pfts=past.map(x=>x.ft);
  const sd=ft.map((_,j)=>{let v=pfts.map(x=>x[j]).filter(Number.isFinite);if(v.length<2)return 1;let m=v.reduce((s,z)=>s+z,0)/v.length;return Math.sqrt(v.reduce((s,z)=>s+(z-m)**2,0)/(v.length-1))||1;});
  const near=past.map(x=>({x,d:x.ft.reduce((s,v,j)=>s+(((Number.isFinite(v)?v:0)-(Number.isFinite(ft[j])?ft[j]:0))/sd[j])**2,0)})).sort((a,b)=>a.d-b.d).slice(0,50);
  const hit0=cumulative(past.map(x=>x.a)),hit1=cumulative(near.map(z=>z.x.a));
  const d0=Array.from(hit0,x=>(x+.5)/(past.length+1)),d1=Array.from(hit1,(x,j)=>(x+10*d0[j])/(near.length+10));
  const db=cdf(b[k]),dm=Array.from(a3[k].full,(x,j)=>sel.w*x/a3[k].n+(1-sel.w)*b3[k].full[j]/b3[k].n);
  const rb=score(a,db),rm=score(a,dm);
  rows[k].push({t,a,ft,ep:ep[t],blk:Math.floor(t/120),np:past.length,b0:rps(d0,a),b1:rps(d1,a),base:rb.r,m3:rm.r,rb,rm,p0:score(a,d0).p,p1:score(a,d1).p});
 }
}
function summary(a){
 if(!a.length)return null;
 const mean=f=>a.reduce((s,x)=>s+f(x),0)/a.length, skill=(m,b)=>round(1-mean(x=>x[m])/mean(x=>x[b]));
 const metric=k=>{const v=k==='base'?'rb':'rm';return {rps:round(mean(x=>x[k])),vsB0:skill(k,'b0'),vsB1:skill(k,'b1'),ciB1:{episode:VF.boot(a,'ep',k,'b1',REPS),block:VF.boot(a,'blk',k,'b1',REPS)},mae:round(mean(x=>Math.abs(x.a-x[v].p))),coverage:round(mean(x=>+(x.a>=x[v].q1&&x.a<=x[v].q3))),p20:round(mean(x=>x[v].p20)),observed20:round(mean(x=>+(x.a<=20)))};};
 return {n:a.length,episodes:new Set(a.map(x=>x.ep)).size,blocks:new Set(a.map(x=>x.blk)).size,b0:round(mean(x=>x.b0)),b1:round(mean(x=>x.b1)),b1mae:round(mean(x=>Math.abs(x.a-x.p1))),base:metric('base'),m3:metric('m3')};
}
const gate={};
for(const k of KEYS){
 const a=rows[k].filter(x=>x.np>=30);
 gate[k]={excludedWarmup:rows[k].length-a.length,all:summary(a),earlier:summary(a.filter(x=>x.t+H<split)),later:summary(a.filter(x=>x.t>=split+H))};
}
console.log('PHASE5_GATE '+JSON.stringify(gate));
// Strict vintage sensitivity: publication floor max(observation+50, first recorded availability).
// Rebuild the entire trailing z-score window at each cutoff using only revisions available that date.
// No final-value fallback and no pre-coverage extrapolation. ALFRED realtime_end is inclusive.
const parse=(file)=>fs.readFileSync(path.join(R,file),'utf8').trim().split(/\r?\n/).slice(1).map(x=>x.split(','));
const vint= new Map(), firstRelease=new Map();
for(const [d,v,s,e] of parse('research/data/vintage/PPIACO_vintages.csv')){
 const k=F.DAY(d),row={v:+v,s:F.DAY(s),e:e.startsWith('9999')?Infinity:F.DAY(e)};
 if(!vint.has(k))vint.set(k,[]);vint.get(k).push(row);
}
for(const [d,v,s] of parse('research/data/vintage/PPIACO_first.csv'))firstRelease.set(F.DAY(d),F.DAY(s));
for(const a of vint.values())a.sort((a,b)=>a.s-b.s);
const months=[...vint.keys()].sort((a,b)=>a-b), eligible=months.map(k=>Math.max(k+50,firstRelease.get(k)??vint.get(k)[0].s));
const latest=F.readCsv('PPIACO'),revZ=F.inflZ(day,day.at(-1)),pit=new Float64Array(D.n).fill(NaN),ib=new Uint8Array(raw.ib);
const lastVintage=months.at(-1),begin=E.idxOfDay(D,F.DAY('2002-01-01'),true);
let n=0,unknown=0,diffs=[],zDiff=0,ppiStateDiff=0,late=0,overlaps=0,gaps=0;
for(let j=0;j<months.length;j++){const a=vint.get(months[j]);for(let i=1;i<a.length;i++){if(a[i].s<=a[i-1].e)overlaps++;if(a[i].s>a[i-1].e+1)gaps++;}}
for(const [k,s] of firstRelease)if(s>k+50)late++;
for(let t=begin;t<D.n;t++){
 const cut=day[t],lo=t-1007;
 if(lo<0||cut>lastVintage+140){unknown++;continue;}
 const obs=months.map((k,j)=>({a:eligible[j],v:vint.get(k).findLast(x=>x.s<=cut&&cut<=x.e)?.v??NaN})).filter(x=>x.a<=cut);
 let j=-1;const levels=new Float64Array(1008).fill(NaN);
 for(let i=0;i<1008;i++){while(j+1<obs.length&&obs[j+1].a<=day[lo+i])j++;if(j>=0)levels[i]=obs[j].v;}
 let sum=0,s2=0,c=0,last=NaN;
 for(let i=252;i<1008;i++){const x=levels[i]/levels[i-252]-1;if(Number.isFinite(x)){sum+=x;s2+=x*x;c++;}last=x;}
 if(c!==756||!Number.isFinite(last)||!Number.isFinite(revZ[0][t])||!Number.isFinite(revZ[1][t])||!Number.isFinite(revZ[2][t])){unknown++;continue;}
 const mu=sum/c,sd=Math.sqrt(Math.max(s2/c-mu*mu,1e-18)*c/(c-1)),z=Math.max(-4,Math.min(4,(last-mu)/sd));
 pit[t]=z;n++;zDiff+=Math.abs(z-revZ[1][t]);if((z>1.5)!==(revZ[1][t]>1.5))ppiStateDiff++;
 ib[t]=+(+(revZ[0][t]>1.5)+ +(z>1.5)+ +(revZ[2][t]>1.5)>=2);
 if(ib[t]!==raw.ib[t])diffs.push(date(t));
}
let i0=0;while(isNaN(D.rv[i0]))i0++;
function trades(ib){return E.runBT({...D,ib},i0,D.n-1,{strategy:true,inflBlock:true},true).log.filter(x=>['exit','reentry'].includes(x.type)).map(x=>F.ISO(x.d)+' '+x.type);}
const tr=trades(raw.ib),tp=trades(ib);
const ppi={from:date(begin),to:date(D.n-1),n,unknown,months:months.length,lateReleaseMonths:late,vintageOverlap:overlaps,vintageGap:gaps,meanAbsZDiff:round(zDiff/n),ppiThresholdDiffDays:ppiStateDiff,ibDiffDays:diffs.length,firstDiff:diffs[0]||null,lastDiff:diffs.at(-1)||null,ruleOnly:tr.filter(x=>!tp.includes(x)),pitOnly:tp.filter(x=>!tr.includes(x)),scope:'PPI-only label/strategy sensitivity; uncovered days left unchanged; no full PIT forecast claim'};
console.log('PHASE5_PPI '+JSON.stringify(ppi));
const calib=require('../data/forecast_calib.json'),status=require('../data/status.json'),confirm=require('../research/data/forecast_phase4_confirm.json');
const audit={baseline:process.env.GITHUB_SHA||null,asof:date(D.n-1),settings:{N,REPS,grid:'2003 step 2; base 2003/M3 1988',minPast:30,purge:H},gate,ppi,stored:{P1:confirm.res.P1,P1base:confirm.res.P1base,P1diffCi:confirm.res.P1diffCi,P2:confirm.res.P2,P2base:confirm.res.P2base,P2diffCi:confirm.res.P2diffCi,live:calib.shadow?.live?.n,readiness:calib.shadow?.operational},limitations:['Revised inputs except PPI sensitivity; historical strategy and confirmation dates previously examined. Gate audit exploratory, not independent prospective validation.','Gate evaluation conditional on out and gate currently failed; min 30 matured past dates. Bootstraps by exit spell and 120-day block; spells are not guaranteed independent.','No model selection or strategy tuning. No promotion.']};
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(audit,null,2)+'\n');
console.log('PHASE5_DONE '+JSON.stringify({asof:audit.asof,stored:audit.stored}));
