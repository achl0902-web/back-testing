#!/usr/bin/env node
// T26: v2를 얼마나 믿을 수 있나. 새 규칙을 고르지 않는다(채점·trials 기록 없음).
//   node lib/t26.js boot   과거 일별 수익과 v2 신호를 덩어리로 다시 섞어 만든 가상의 10년에서 v2와 단순 적립 비교(세후) + 이탈별 기여
//   node lib/t26.js mix    9개 환경에서 이탈해도 팔지 않는 비율(0·25·50·75·100%)별 IRR 중앙·최악·낙폭과 후회
function boot() {
  const { E, load } = require('./data.js'), C = require('../candidates/champ_v2.js');
  const {ND,SP}=load();let seed=7;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};
  const T=2520,money={weeklyKRW:1e6,initialKRW:0};
  function synth(D,sig,from,to,L){
    const idx=[];let k=0;while(idx.length<T+1){if(!idx.length||rnd()<1/L)k=from+Math.floor(rnd()*(to-from));else k=k+1<to?k+1:from;idx.push(k)}
    const S={name:D.name,n:T+1};const base=D.n-(T+1);
    for(const f of['day','month','year','week'])S[f]=D[f].slice(base,base+T+1);
    for(const f of['px','ix','lx','lx3','fx']){const a=new Float64Array(T+1);a[0]=f==='fx'?1200:100;for(let j=1;j<=T;j++){const q=idx[j];a[j]=a[j-1]*(D[f][q]/D[f][q-1])}S[f]=a}
    const tb=new Float64Array(T+1),ex=new Uint8Array(T+1),en=new Uint8Array(T+1);for(let j=0;j<=T;j++){const q=idx[j];tb[j]=D.tb[q];ex[j]=sig.exitSig[q];en[j]=sig.enterSig[q]}
    for(const f of Object.keys(D))if(!(f in S))S[f]=D[f];S.tb=tb;delete S._mx252;return[S,ex,en]}
  const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(s.length*p))]};
  for(const D of[ND,SP]){const sig=C.run(D);const first=260;
    // 실제 전체 기간으로 확인
    const a=E.runBT(D,first,D.n-1,Object.assign({},money,{strategy:true,rule:'sig',exitSig:sig.exitSig,enterSig:sig.enterSig})),b=E.runBT(D,first,D.n-1,Object.assign({},money,{strategy:false})),c=E.runBT(D,first,D.n-1,Object.assign({},money,{strategy:true,inflBlock:true}));
    console.log(D.name,'실제 전체: v2',(a.irr*100).toFixed(1),'(엔진 v2',(c.irr*100).toFixed(1)+')','적립',(b.irr*100).toFixed(1));
    for(const [lab,from,to]of[['전체',first,D.n-1]])for(const L of[63,250,1000]){const d=[],va=[],vb=[],m=[];
      for(let r=0;r<1000;r++){const[S,ex,en]=synth(D,sig,from,to,L);const x=E.runBT(S,1,T,Object.assign({},money,{strategy:true,rule:'sig',exitSig:ex,enterSig:en})),y=E.runBT(S,1,T,Object.assign({},money,{strategy:false}));d.push((x.irr-y.irr)*100);va.push(x.irr*100);vb.push(y.irr*100);m.push((x.mddTwr-y.mddTwr)*100)}
      console.log(`  ${lab} 덩어리 ${L}일: v2가 나을 확률 ${(d.filter(v=>v>0).length/d.length*100).toFixed(0)}% · 차이 중앙 ${q(d,.5).toFixed(1)}%p (10~90%: ${q(d,.1).toFixed(1)}~${q(d,.9).toFixed(1)}) · 하위10% v2 ${q(va,.1).toFixed(1)} / 적립 ${q(vb,.1).toFixed(1)} · 중앙 v2 ${q(va,.5).toFixed(1)} / 적립 ${q(vb,.5).toFixed(1)}`)}
    // 이탈 구간마다 피한 손익
    const ep=[];let st=-1;for(let j=first;j<D.n-1;j++){const o=sig.exitSig[j];if(o&&st<0)st=j+1;if(!o&&st>=0){const e=j+1;ep.push([D.day[st],Math.log(D.lx[st]/D.lx[e])]);st=-1}}
    ep.sort((x,y)=>y[1]-x[1]);const tot=ep.reduce((s,x)=>s+x[1],0),iso=n=>new Date(n*864e5).toISOString().slice(0,7);
    console.log(`  이탈 ${ep.length}번 · 피해서 이득 ${ep.filter(x=>x[1]>0).length}번 · 합 ${tot.toFixed(2)}(로그) · 상위: ${ep.slice(0,5).map(x=>iso(x[0])+' '+x[1].toFixed(2)).join(', ')} · 상위 3개 빼면 ${(tot-ep.slice(0,3).reduce((s,x)=>s+x[1],0)).toFixed(2)}`);
    let c1=0;const B=20000;for(let r=0;r<B;r++){let s=0;for(let i=0;i<ep.length;i++)s+=ep[Math.floor(rnd()*ep.length)][1];if(s>0)c1++}console.log(`  이탈 구간만 다시 뽑았을 때 합이 플러스일 확률 ${(c1/B*100).toFixed(0)}%`)}
}
function mix() {
  const fs = require('fs'), path = require('path'), { E, load, day, eraWins } = require('./data.js'), { med } = require('./core.js'), V2 = require('./v2.js');
  const {ND,SP}=load();const P=f=>{const D=E.prepData(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', f))),2,0.0089);D.ib=V2.inflBlockHist(D);return D};
  ND.ib=V2.inflBlock(ND);SP.ib=V2.inflBlock(SP);const H=P('hist_spx.json'),G=P('hist_spx1928.json');
  const I=require('./intl.js');const ds=I.datasets?I.datasets():null;
  const last=D=>D.day[D.n-1];const env=[['나스닥 1986~',ND,eraWins(ND,1986,2016,10,last(ND))],['S&P 1986~',SP,eraWins(SP,1986,2016,10,last(SP))],['S&P 1961~85',H,eraWins(H,1961,1975,10,day('1985-12-31'))],['S&P 1929~49',G,eraWins(G,1929,1939,10,day('1949-12-31'))]];
  if(ds)for(const k in ds){const D=ds[k];if(!D.ib)D.ib=ND.ib?(()=>{const m=new Map();for(let i=0;i<ND.n;i++)m.set(ND.day[i],ND.ib[i]);const a=new Uint8Array(D.n);let v=0;for(let i=0;i<D.n;i++){if(m.has(D.day[i]))v=m.get(D.day[i]);a[i]=v}return a})():null;env.push([D.label+' '+D.y0+'~',D,eraWins(D,D.y0,2016,10,last(D))])}
  const K=[0,.25,.5,.75,1];const pc=x=>(x*100).toFixed(1).padStart(6);const reg=K.map(()=>[]),wr=K.map(()=>[]),all=K.map(()=>[]);
  console.log('환경(10년, 1·7월 시작) | 구간 | '+K.map(k=>`유지 ${k*100}%`).join(' | ')+'   (IRR 중앙/최악, 세후)');
  for(const[n,D,w]of env){const r=K.map(k=>w.map(([a,b])=>{const p=k===1?{strategy:false}:{strategy:true,inflBlock:true,fCore:k,contribOut:k};const x=E.runBT(D,a,b,Object.assign({weeklyKRW:1e6},p),false);return[x.irr,x.mddTwr]}));
   const ms=r.map(x=>med(x.map(y=>y[0]))),mn=r.map(x=>Math.min(...x.map(y=>y[0]))),dd=r.map(x=>med(x.map(y=>y[1])));
   console.log(n.padEnd(14),String(w.length).padStart(3),K.map((k,i)=>`${pc(ms[i])}/${pc(mn[i])}`).join(' | '),' MDD',dd.map(x=>(x*100).toFixed(0)).join('/'));
   w.forEach((_,j)=>{const v=r.map(x=>x[j][0]),b=Math.max(v[0],v[4]);v.forEach((x,i)=>{reg[i].push((b-x)*100);all[i].push([n,x*100])})});
   const B=Math.max(ms[0],ms[4]),W=Math.max(mn[0],mn[4]);ms.forEach((x,i)=>{wr[i].push([(B-x)*100,(W-mn[i])*100])})}
  console.log('\n환경별 중앙값 후회(최선 대비 %p) 평균/최대:',K.map((k,i)=>`${k*100}%: ${(wr[i].reduce((s,x)=>s+x[0],0)/wr[i].length).toFixed(1)}/${Math.max(...wr[i].map(x=>x[0])).toFixed(1)}`).join(' · '));
  console.log('환경별 최악값 후회 평균/최대:',K.map((k,i)=>`${k*100}%: ${(wr[i].reduce((s,x)=>s+x[1],0)/wr[i].length).toFixed(1)}/${Math.max(...wr[i].map(x=>x[1])).toFixed(1)}`).join(' · '));
  const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length*p)]};console.log('구간별 후회 중앙/상위10%:',K.map((k,i)=>`${k*100}%: ${q(reg[i],.5).toFixed(1)}/${q(reg[i],.9).toFixed(1)}`).join(' · '));
}
({ boot, mix }[process.argv[2]] || (() => console.log('boot 또는 mix')))();
