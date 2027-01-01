#!/usr/bin/env node
// T27: 돈을 반으로 나눠 v2와 공개 200일선(G1)을 따로 굴리는 '반반'. 비율은 50:50 고정이고 다른 값은 시험하지 않는다.
//   node lib/t27.js env      9개 환경 10년 구간 비교(1·7월, 시작 월 전부)
//   node lib/t27.js sealed   봉인 구간 1950~59 S&P 2배 5년 구간(A11, 한 번만)
//   node lib/t27.js cap      T28: 9개 환경에서 QLD 최대 비중(엔진 capQ, 매달 첫 거래일) 100·80·60·40%별 중앙/최악/낙폭
const fs=require('fs'),path=require('path');
const R=path.join(__dirname,'..');
const {E,load,day,eraWins}=require(R+'/lib/data.js'),V2=require(R+'/lib/v2.js'),I=require(R+'/lib/intl.js');
const med=a=>{const s=[...a].sort((x,y)=>x-y),n=s.length;return n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2};
const {ND,SP}=load();
const P=f=>{const D=E.prepData(JSON.parse(fs.readFileSync(R+'/data/'+f)),2,0.0089);D.ib=V2.inflBlockHist(D);return D};
ND.ib=V2.inflBlock(ND);SP.ib=V2.inflBlock(SP);const H=P('hist_spx.json'),G=P('hist_spx1928.json');const ds=I.datasets();
const g1=D=>{if(D._g1)return D._g1;const n=D.n,m=D.ma[200],ex=new Uint8Array(n),en=new Uint8Array(n);for(let j=0;j<n;j++)if(!isNaN(m[j])){ex[j]=D.px[j]<m[j]?1:0;en[j]=D.px[j]>m[j]?1:0}return D._g1={exitSig:ex,enterSig:en,sigName:'200'}};
const last=D=>D.day[D.n-1];
function envs(months){const e=[['나스닥 1986~',ND,eraWins(ND,1986,2016,10,last(ND),months)],['S&P 1986~',SP,eraWins(SP,1986,2016,10,last(SP),months)],['S&P 1961~85',H,eraWins(H,1961,1975,10,day('1985-12-31'),months)],['S&P 1929~49',G,eraWins(G,1929,1939,10,day('1949-12-31'),months)]];
 for(const k in ds){const D=ds[k];if(!D.ib){const m=new Map();for(let i=0;i<ND.n;i++)m.set(ND.day[i],ND.ib[i]);const a=new Uint8Array(D.n);let v=0;for(let i=0;i<D.n;i++){if(m.has(D.day[i]))v=m.get(D.day[i]);a[i]=v}D.ib=a}e.push([D.label+' '+D.y0+'~',D,eraWins(D,D.y0,2016,10,last(D),months)])}return e}
const PAR={v2:D=>({strategy:true,rule:'final',inflBlock:true}),G1:D=>Object.assign({strategy:true},g1(D)),DCA2:D=>({strategy:false}),
 DCA1:D=>({strategy:true,rule:'final',votes:99,strongVotes:99,useMacro:false,slowSig:D._one||(D._one=new Uint8Array(D.n).fill(1)),slowName:'1x'})};
const xirr=(fl)=>{const t0=fl[0][0],f=r=>{let s=0;for(const[d,c]of fl)s+=c/Math.pow(1+r,(d-t0)/365.25);return s};let lo=-.99,hi=3;for(let k=0;k<60;k++){const m=(lo+hi)/2;if(f(m)>0)lo=m;else hi=m}return(lo+hi)/2};
const one=(D,a,b,n,w=1e6,ded=2.5e6)=>E.runBT(D,a,b,Object.assign({weeklyKRW:w,initialKRW:0,deduct:ded},PAR[n](D)),false);
function blend(D,a,b,x,y){const A=one(D,a,b,x,5e5,1.25e6),B=one(D,a,b,y,5e5,1.25e6),n=A.vals.length,fl=[];let t=1,pk=1,dd=0,pv=0;
 // contr may be cumulative: detect
 const cum=A.contr[n-1]>5e5*3;const cf=(r,k)=>cum?r.contr[k]-(k?r.contr[k-1]:0):r.contr[k];
 for(let k=0;k<n;k++){const c=cf(A,k)+cf(B,k),v=A.vals[k]+B.vals[k];if(c>0)fl.push([D.day[a+k],-c]);if(k){t*=pv>0?(v-c)/pv:1;pk=Math.max(pk,t);dd=Math.min(dd,t/pk-1)}pv=v}
 fl.push([D.day[b],A.finalAfter+B.finalAfter]);return{irr:xirr(fl),mddTwr:dd}}
const N=['v2','G1','DCA2','DCA1','C'];const f=x=>(x*100).toFixed(1).padStart(6);
function table(months,tag){console.log('\n['+tag+'] 중앙/최악 (낙폭중앙)  '+N.join(' | '));const med_={},wor={};N.forEach(n=>{med_[n]=[];wor[n]=[]});let w29;const beat=[];
 for(const[nm,D,w]of envs(months)){const r={};for(const n of N)r[n]=w.map(([a,b])=>n==='C'?blend(D,a,b,'v2','G1'):one(D,a,b,n));
  // sanity: blend of identical sleeves equals single rule
  if(nm==='나스닥 1986~'&&months.length===2){const z=blend(D,w[0][0],w[0][1],'v2','v2').irr,q=r.v2[0].irr;console.log('검산 v2+v2 vs v2',f(z),f(q),' MDD',f(blend(D,w[0][0],w[0][1],'v2','v2').mddTwr),f(r.v2[0].mddTwr))}
  const line=N.map(n=>{const i=r[n].map(x=>x.irr),m=med(i),mi=Math.min(...i);med_[n].push(m);wor[n].push(mi);return`${f(m)}/${f(mi)} (${(med(r[n].map(x=>x.mddTwr))*100).toFixed(0)})`});
  if(nm.includes('1929'))w29=[wor.C.at(-1),wor.DCA2.at(-1)];
  console.log(nm.padEnd(12),String(w.length).padStart(4),line.join(' | '))}
 const B=['v2','G1','DCA2'],K=med_.v2.length,rg=(o,n)=>Array.from({length:K},(_,k)=>Math.max(...B.map(b=>o[b][k]))-o[n][k]);
 const av=a=>a.reduce((x,y)=>x+y,0)/a.length;const S={};for(const n of N){S[n]={wmax:Math.max(...rg(wor,n)),wavg:av(rg(wor,n)),mavg:av(rg(med_,n)),mmax:Math.max(...rg(med_,n))};console.log(n.padEnd(5),'최악후회 평균/최대',f(S[n].wavg),f(S[n].wmax),' 중앙후회 평균/최대',f(S[n].mavg),f(S[n].mmax),' 환경별 최악의 최저',f(Math.min(...wor[n])),' DCA2 대비 최악 개선 환경수',wor[n].filter((x,k)=>x>wor.DCA2[k]).length)}
 const c1=B.every(b=>S.C.wmax<S[b].wmax),c2=S.C.mavg<=S.v2.mavg+.01,c3=w29[0]>=w29[1];console.log('판정 1:',c1,' 2:',c2,' 3:',c3)}
function sealed(){const D=P('hist_spx1950.json');if(D.day[0]>day('1951-01-01'))throw new Error('자료 시작일');const w=eraWins(D,1951,1954,5,day('1959-12-31'),[1,2,3,4,5,6,7,8,9,10,11,12]);const r={};
 for(const n of N)r[n]=w.map(([a,b])=>n==='C'?blend(D,a,b,'v2','G1'):one(D,a,b,n));
 const m=n=>med(r[n].map(x=>x.irr)),mi=n=>Math.min(...r[n].map(x=>x.irr));
 console.log('1950~59 S&P 2배, 5년 구간 '+w.length+'개, 시작 '+new Date(D.day[w[0][0]]*864e5).toISOString().slice(0,10)+'~');
 for(const n of N)console.log(n.padEnd(5),'중앙',f(m(n)),'최악',f(mi(n)),'낙폭중앙',f(med(r[n].map(x=>x.mddTwr))),'이탈 중앙',n==='C'?'-':med(r[n].map(x=>x.exits||0)));
 const act=r.G1.filter((x,k)=>Math.abs(x.irr-r.v2[k].irr)>1e-6).length,dm=m('C')-m('v2'),dw=mi('C')-mi('v2');
 console.log('200일선이 v2와 다르게 움직인 구간',act+'/'+w.length);
 console.log('A11: 중앙 차이',f(dm),'(기준 -1.0) 최악 차이',f(dw),'(기준 -2.0) →',act===0?'미검증':dm>=-.01&&dw>=-.02?'통과':'미달')}
function cap(){const caps=[1,.8,.6,.4],E9=envs([1,7]),off={strategy:true,rule:'final',votes:99,strongVotes:99,useMacro:false};
 for(const[nm,g]of[['단순 적립',()=>off],['v2',D=>PAR.v2(D)]]){console.log('\n'+nm+' · QLD 최대 비중 '+caps.map(c=>c*100+'%').join(' | ')+' (IRR 중앙/최악, 낙폭 중앙)');
  for(const[e,D,w]of E9)console.log(e.padEnd(12),caps.map(c=>{const r=w.map(([a,b])=>E.runBT(D,a,b,Object.assign({weeklyKRW:1e6,initialKRW:0},g(D),{capQ:c<1?c:0}),false));return f(med(r.map(x=>x.irr)))+'/'+f(Math.min(...r.map(x=>x.irr)))+' ('+(med(r.map(x=>x.mddTwr))*100).toFixed(0)+')'}).join(' | '))}}
if(process.argv[2]==='cap')cap();else if(process.argv[2]==='env'){table([1,7],'1·7월 시작');table([1,2,3,4,5,6,7,8,9,10,11,12],'시작 월 전부')}
else if(process.argv[2]==='sealed')sealed();else console.log('env, sealed 또는 cap');
