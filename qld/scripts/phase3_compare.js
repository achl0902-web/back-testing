// Reproducible, same-run before/after comparison. Usage: node qld/scripts/phase3_compare.js BASELINE_REPO
// Baseline and candidate must read identical macro/events and raw inputs. No ledger writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{performance}=require('node:perf_hooks');
const root=path.resolve(__dirname,'..','..'), old=path.resolve(process.argv[2] || '');
if (!process.argv[2] || old===root) throw new Error('pass pinned baseline checkout');
function load(repo) {
 const p=path.join(repo,'qld','src');
 return {E:require(path.join(p,'engine')),F:require(path.join(p,'forecast')),X:require(path.join(p,'fsim')),G:require(path.join(p,'fselect')),V:require(path.join(p,'fverify')),P:require(path.join(p,'fphase4')),M:require(path.join(p,'fm3')),I:require(path.join(repo,'qld','research','lib','v2'))};
}
const source=JSON.parse(fs.readFileSync(path.join(root,'qld','research','data','ndx_ms.json'),'utf8'));
function run(repo) {
 const {E,F,X,G,V,P,M,I}=load(repo),raw=structuredClone(source);
 const D=E.prepData(raw);D.name='PHASE3';raw.ib=Array.from(I.inflBlock(D));
 const S=X.prepare(raw,{name:'PHASE3'}),t=S.D.n-1;
 const timing={}, measure=(k,fn)=>{const s=performance.now(),v=fn();timing[k]=+(performance.now()-s).toFixed(1);return v;};
 const forecasts=measure('paths',()=>[t,t-120,t-1200,t-3000,t-8000].map((i,j)=>X.forecastAll(S,i,{nmc:j===0?5000:100,full:true,extra:j===2,keepPaths:j===0?['mc-V8']:undefined})));
 const g=measure('grid',()=>G.buildGrid(S,'2020-01-01',4,{full:true,nmc:100}));
 const vr=measure('verify',()=>V.verify(S,g,{reps:200,from:'2022-01-01',keepRows:true}));
 const pm=measure('m3Prepare',()=>P.prepare(S,g));
 const mv=measure('m3Verify',()=>M.verify(S,g,pm,{reps:200,from:'2022-01-01'}));
 const select=M.selectToday(S,g,pm,t);
 return {timing, forecasts,g,vr,mv,select};
}
const before=run(old),after=run(root);
for(const key of ['forecasts','g','vr','mv','select']) assert.deepStrictEqual(after[key],before[key],key+' changed');
console.log('PHASE3 exact equality: all path arrays, grid, fsim-2.1 verification rows, M3 verification and selection');
console.log('PHASE3 benchmark ms '+JSON.stringify({before:before.timing,after:after.timing}));
