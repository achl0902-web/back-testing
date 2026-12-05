// node --test qld/src/engine.test.js : a mid-week live build must see the same weekly RSI as the backtest on that day
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const E = require('./engine.js');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'data', 'ndx_ms.json')));

test('weekly RSI on data cut at day t equals the backtest value', () => {
  const D = E.prepData(raw);
  for (let t = D.n - 400; t < D.n - 1; t++) {
    const r = { d0: raw.d0, dd: raw.dd.slice(0, t), weekDone: D.week[t + 1] !== D.week[t] };
    for (const k of ['px', 'rq', 'tb', 'fx', 'ms']) r[k] = raw[k].slice(0, t + 1);
    assert.strictEqual(E.prepData(r).rsiw[t], D.rsiw[t], `t=${t}`);
  }
});


const near=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<tol, `${a} != ${b}`);
function fixture(ds,prices) {
  const n=ds.length, day=d=>Date.parse(d)/86400000, raw={d0:day(ds[0]),dd:ds.slice(1).map((d,i)=>day(d)-day(ds[i])),px:prices,rq:[0,...prices.slice(1).map((v,i)=>(v/prices[i]-1)/2+.0145/504)],tb:Array(n).fill(0),fx:Array(n).fill(1000),ms:Array(n).fill(null)};
  return E.prepData(raw);
}
test('close contribution TWR: all three engines remove the external flow at close',()=>{
  const D=fixture(['2025-01-06','2025-01-13'],[100,90]);
  const p={weeklyKRW:100000,fee:0,fxSpread:0,taxRate:0,harvest:false,strategy:false};
  near(E.runBT(D,0,1,p).twr[1],.9);
  near(E.holdBT(D,0,1,{...p,w:{l:1}}).twr[1],.9);
  near(E.mixBT(D,0,1,{hi:D.lx,lo:D.lx},{...p,w:1}).twr[1],.9);
});
test('first selected day uses previous close, never same-day or absent signal',()=>{
  const D=fixture(['2025-01-06','2025-01-07','2025-01-08'],[100,100,100]);
  const p={initialKRW:1000000,weeklyKRW:0,fee:0,fxSpread:0,exitSig:[1,0,0],enterSig:[0,0,0]};
  const a=E.runBT(D,1,2,p,true);assert.equal(a.log[0].d,D.day[1]);assert.equal(a.log[0].type,'exit');
  const b=E.runBT(D,0,2,p,true);assert.equal(b.log.find(x=>x.type==='exit').d,D.day[1]);
});
test('forced tax sale covers net tax including fee, no negative cash',()=>{
  const D=fixture(['2024-01-02','2024-06-03','2024-06-04','2024-12-31','2025-01-02','2025-06-02','2025-06-03'],[100,200,200,200,200,200,200]);
  const p={initialKRW:10000000,weeklyKRW:0,fee:.01,fxSpread:0,taxRate:.22,deduct:0,harvest:false,exitSig:[0,1,0,0,0,0,0],enterSig:[0,0,1,1,1,1,1]};
  const r=E.runBT(D,0,6,p,true);assert.ok(r.taxesPaid>0);assert.ok(r.hold[2]>=0);near(r.unpaidTax,0);
  // $10k buy -> 9900 shares; sell at 2 -> $19,602; realized KRW 9,602,000; tax 2,112,440.
  near(r.taxesPaid,2112440,.01);near(r.finalPre,19602000*.99-2112440/.99,.01);
});
