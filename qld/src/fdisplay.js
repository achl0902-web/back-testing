// Display-only switch. The operational check must run on the original base/shadow pair.
// A failure or stale build must never mix fields from different models.
const BASE='fsim-2.1', M3='fsim-3.0-m3';
function choose({fresh,enabled,operational,shadow,readiness}){
  const reason=!enabled?'disabled':!fresh?'not-fresh':!shadow?'shadow-unavailable':operational?.ok!==true?'shadow-contract-failed':readiness?.ready!==true?'not-ready':null;
  return {model:reason?BASE:M3,reason};
}
function project(base,display,paired){
  if(display.model!==M3)return {...base,display};
  const s=base.shadow;
  if(!s||s.operational?.ok!==true||s.operational?.ready!==true)throw Error('M3 display without ready shadow');
  // Keep a full, explicitly identified base model. Never promote a CDF without
  // its own counts, validation, bottleneck, reentry gates and component weights.
  const legacy={model:BASE,items:base.items,bottleneck:base.bottleneck,reentryGates:base.reentryGates,
    recent:base.recent,live:base.live,liveLatest:base.liveLatest,logN:base.logN,nmcGrid:base.nmcGrid};
  return {...base,model:M3,display,legacy,shadow:{...s,display:true},
    items:s.items,bottleneck:s.bottleneck,reentryGates:s.reentryGates,nmcGrid:paired.nmcGrid,
    recent:paired.recent,live:paired.live,liveLatest:paired.live,logN:paired.logN};
}
module.exports={choose,project};
