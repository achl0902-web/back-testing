// Display-only first future fulfillment of each individual reentry gate.
// A gate currently fulfilled can fail again. These are not joint dates or trading signals.
const E=require('./engine.js'), X=require('./fsim.js'), M=require('./fm3.js');
const H=X.H, KEYS=['votes','ma20','calm','infl'];
function summarize(paths, ibs) {
  const n=Math.max(paths.length,ibs.length);
  if(!paths.length||!ibs.length||(paths.length!==1&&ibs.length!==1&&paths.length!==ibs.length)) throw Error('gate path counts');
  const a=Object.fromEntries(KEYS.map(k=>[k,[]]));
  for(let i=0;i<n;i++){
    const p=paths[paths.length===1?0:i], ib=ibs[ibs.length===1?0:i];
    if([p.st,p.ma,p.calm,ib].some(x=>x.length!==H))throw Error('gate horizon');
    const first=Object.fromEntries(KEYS.map(k=>[k,H+1]));
    for(let h=0;h<H;h++){
      const s=p.st[h], v=(s&1)+(s>>1&1)+(s>>2&1)+(s>>3&1);
      const ok=[v<=E.DEFAULTS.reMaxVotes,!!p.ma[h],!!p.calm[h],!ib[h]];
      KEYS.forEach((k,j)=>{if(ok[j]&&first[k]===H+1)first[k]=h+1;});
    }
    KEYS.forEach(k=>a[k].push(first[k]));
  }
  return Object.fromEntries(KEYS.map(k=>[k,X.summarizeFlips(a[k],true)]));
}
function build(S,t,fc,model,components,N,dateAfter) {
  const D=S.D;
  const current={votes:['vol','crash','trend','expand'].reduce((a,k)=>a+S.A[k][t],0)<=E.DEFAULTS.reMaxVotes,
    ma20:D.px[t]>D.ma[20][t],calm:D.vols.rv10[t]<D.v60[t],infl:!S.A.infl[t]};
  const cs=components.filter(c=>c.w>0);
  if(!cs.length||cs.length>2||Math.abs(cs.reduce((a,c)=>a+c.w,0)-1)>1e-9)throw Error('gate weights');
  const rows=cs.map(({cand,w})=>{const [pr,mode]=cand.split(':');
    return {w, gates:summarize(fc.res[pr].paths,mode==='flat'?[fc.inflF.ib]:fc.inflM.map(x=>x.ib))};});
  const items=Object.fromEntries(KEYS.map(k=>{
    const a=rows[0].gates[k],r=rows.length===1?a:M.mixFlips(a,rows[1].gates[k],rows[0].w,N);
    return [k,{current:current[k],p:r.p,date:dateAfter(r.p),q1:dateAfter(r.q1),q3:dateAfter(r.q3),cdf:r.cdf}];
  }));
  return {model,method:'first-gate-fulfillment-v1',date:fc.date,components:cs,nmc:N,verified:false,items};
}
module.exports={summarize,build};
