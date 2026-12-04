// Operational gate only: no strategy or forecast selection changes.
const BASE='fsim-2.1', M3='fsim-3.0-m3', ITEMS=['vol','crash','trend','expand','infl','regime'], KEYS=['votes','ma20','calm','infl'];
const EPS=1e-8, near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=EPS;
const prob=p=>Number.isFinite(p)&&p>=-EPS&&p<=1+EPS;
function check({items,bottleneck,shadow,ck,nmc,confirmed,H=60}) {
  const errors=[], bad=(name,ok)=>{if(!ok)errors.push(name);};
  bad('shadow model/display',shadow?.model===M3&&shadow.display===false);
  bad('production grid',shadow?.grid?.from==='1988-01-01'&&shadow.grid.step===2&&shadow.grid.nmc===100&&nmc===5000);
  const shape=x=>x&&Array.isArray(x.cdf)&&x.cdf.length===ck.length&&Array.isArray(x.cnt)&&x.cnt.length===ck.length&&x.cdf.every((p,i)=>prob(p)&&(!i||p+EPS>=x.cdf[i-1])&&near(x.cnt[i]/nmc,p));
  for(const k of ITEMS){
    const a=items?.find(x=>x.k===k), b=shadow?.items?.find(x=>x.k===k);
    bad(k+': cdf/count/state',shape(a)&&shape(b)&&a.start===b.start&&a.now===b.now);
    if(!a||!b)continue;
    const c=b.mix?.components;
    const good=Array.isArray(c)&&c.length>0&&c.every(x=>typeof x.cand==='string'&&prob(x.w)&&shape(x))&&near(c.reduce((s,x)=>s+x.w,0),1);
    bad(k+': components',good);
    if(good&&!(k==='regime'&&confirmed))bad(k+': mixed cdf',b.cdf.every((p,i)=>near(p,c.reduce((s,x)=>s+x.w*x.cdf[i],0))));
    bad(k+': verification model',b.verify?.model===M3);
  }
  const reg=items?.find(x=>x.k==='regime'), sr=shadow?.items?.find(x=>x.k==='regime');
  function bottOK(b,item,model){
    if(!b||b.method!=='single-gate-waiver-v1'||b.basis?.model!==model||b.validity?.label!=='diagnostic'||b.validity.evaluatedModel!==BASE)return false;
    const basis=b.basis, cs=basis.components;
    if(!Array.isArray(cs)||!cs.length||!cs.every(x=>prob(x.w))||!near(cs.reduce((s,x)=>s+x.w,0),1))return false;
    const weights=xs=>{const m=new Map();for(const x of xs)if(x.w>EPS)m.set(x.cand,(m.get(x.cand)||0)+x.w);return m;};
    const expected=weights(model===M3?item.mix.components:[{cand:item.cand,w:1}]), got=weights(cs);
    if(expected.size!==got.size||[...expected].some(([c,w])=>!near(w,got.get(c))))return false;
    if((basis.method==='single')!==(got.size===1)||!['single','M3-mix'].includes(basis.method))return false;
    const rowOK=(r,br,cr,expectedP)=>{
      if(!r||!br||r.n!==nmc||r.h!==br.h||!prob(r.count/nmc)||!near(r.count/nmc,br.p0)||!near(br.p0,expectedP)||cr.some(x=>!x.r||x.r.h!==r.h||!prob(x.r.p0)||KEYS.some(k=>!prob(x.r.gain?.[k])||x.r.p0+x.r.gain[k]>1+EPS)))return false;
      if(!near(br.p0,cr.reduce((s,x)=>s+x.w*x.r.p0,0)))return false;
      if(KEYS.some(k=>!prob(br.gain?.[k])||br.p0+br.gain[k]>1+EPS||!near(r.gain?.[k]/nmc,br.gain[k])||!near(br.gain[k],cr.reduce((s,x)=>s+x.w*x.r.gain[k],0))))return false;
      const max=Math.max(...KEYS.map(k=>r.gain[k])), leaders=max>EPS?KEYS.filter(k=>Math.abs(r.gain[k]-max)<=EPS):[];
      return Array.isArray(r.leaders)&&r.leaders.length===leaders.length&&leaders.every(k=>r.leaders.includes(k));
    };
    if(!Array.isArray(b.horizons)||b.horizons.length!==ck.length||!ck.every((h,i)=>rowOK(b.horizons.find(x=>x.h===h),basis.horizons?.find(x=>x.h===h),cs.map(c=>({w:c.w,r:c.horizons?.find(x=>x.h===h)})),item.cdf[i])))return false;
    if(item.p>1&&item.p<=H){if(!b.before||b.before.h!==item.p-1||!rowOK(b.before,basis.before,cs.map(c=>({w:c.w,r:c.before})),b.before.count/nmc))return false;}
    else if(b.before||basis.before)return false;
    return true;
  }
  if(reg?.start===0&&!confirmed){bad('base bottleneck',bottOK(bottleneck,reg,BASE));bad('M3 bottleneck',!!sr&&bottOK(shadow?.bottleneck,sr,M3));}
  else bad('unexpected bottleneck',!bottleneck&&!shadow?.bottleneck);
  return {ok:errors.length===0,errors};
}
function readiness(log,sessionDates,required=5){
  const latest=new Map();
  for(const r of log){const p=latest.get(r.date);if(!p||(r.rev??0)>(p.rev??0))latest.set(r.date,r);}
  const dates=[];
  for(let i=sessionDates.length-1;i>=0;i--){
    const r=latest.get(sessionDates[i]);
    if(r?.model!==BASE||r.shadow?.model!==M3||r.shadow?.operational?.ok!==true)break;
    dates.unshift(r.date);
  }
  return {required,consecutive:dates.length,dates,ready:dates.length>=required};
}
module.exports={check,readiness};
