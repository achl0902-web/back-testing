// node --test qld/src/fsim.test.js : 빠른 시뮬레이터(src/fsim.js)가 엔진 판정과 같은지 확인
const test = require('node:test'), assert = require('node:assert');
const path = require('path');
const E = require('./engine.js'), F = require('./forecast.js'), X = require('./fsim.js'), V = require('../research/lib/v2.js');
const raw = require(path.join(__dirname, '..', 'research', 'data', 'ndx_ms.json'));
{ const D = E.prepData(raw); D.name = 'FST'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw);

test('한 경로(alt-H) 결과 = 엔진으로 같은 경로를 돌린 src/forecast.js predictAt (축 4개·인플레·복귀/이탈)', () => {
  let n = 0;
  for (let t = S.D.n - 3000; t < S.D.n - 1; t += 61) {
    const known = Array.from(S.D.day.slice(t + 1, t + 1 + F.H));
    const fut = known.length < F.H ? known.concat(F.sessionsAfter(known[known.length - 1] || S.D.day[t], F.H - known.length)) : known;
    const p = F.predictAt(raw, t, { regime: S.rs.reg[t] ? 'in' : 'out', lastEntry: S.rs.lastEntry[t] }, { future: fut });
    const f = X.forecastAll(S, t, { nmc: 4 }), r = f.res['alt-H'], d = F.ISO(S.D.day[t]);
    for (const k of ['vol', 'crash', 'trend', 'expand']) assert.strictEqual(r[k].p, p.items[k].at ?? F.H + 1, `${k} ${d}`);
    assert.strictEqual(f.infl.flat.p, p.items.infl.at ?? F.H + 1, `infl ${d}`);
    assert.strictEqual(r['regime:flat'].p, p.items.regime.at ?? F.H + 1, `regime ${d}`);
    n++;
  }
  assert.ok(n > 40);
});

test('같은 날은 같은 난수: 예측이 실행마다 같다', () => {
  const t = S.D.n - 200, a = X.forecastAll(S, t, { nmc: 30 }), b = X.forecastAll(S, t, { nmc: 30 });
  assert.deepStrictEqual(a.res['mc-V8'].vol, b.res['mc-V8'].vol);
  assert.deepStrictEqual(a.res['mc-V8']['regime:mc'], b.res['mc-V8']['regime:mc']);
});

test('병목은 같은 경로의 단일 조건 완화 효과이며 복합 제약을 중복 귀속하지 않는다', () => {
  const make = (mask, h) => {
    const st = new Uint8Array(X.H), ma = new Uint8Array(X.H).fill(1), calm = new Uint8Array(X.H).fill(1), ib = new Uint8Array(X.H);
    for (let i=0;i<h;i++) { if(mask&1) st[i]=3; if(mask&2) ma[i]=0; if(mask&4) calm[i]=0; if(mask&8) ib[i]=1; }
    return [{st,ma,calm},ib];
  };
  const paths = [make(4,6),make(4,6),make(2,12),make(3,12),make(8,30),make(0,0)];
  const out = X.reentryBottleneck(paths.map(x=>x[0]), paths.map(x=>x[1]),7);
  assert.deepStrictEqual(out.before.leaders,['calm']);
  assert.strictEqual(out.horizons[0].count,1);
  assert.strictEqual(out.horizons[0].gain.calm,2);
  assert.strictEqual(out.horizons[0].gain.votes,0);
  assert.deepStrictEqual(out.horizons[1].leaders,['ma20','infl']);
  assert.deepStrictEqual(out.horizons[4].leaders,[]);
  assert.strictEqual(X.reentryBottleneck([paths[0][0]],[paths[0][1]],1).before,null);
});
test('병목 계산의 원래 복귀 확률은 선택 후보의 CDF와 동일하다', () => {
  let t=S.D.n-1; while(t>100 && S.rs.reg[t]!==0)t--;
  assert.ok(t>100);
  const f=X.forecastAll(S,t,{nmc:30,keepPaths:'mc-V10'}), r=f.res['mc-V10'];
  for(const [mode,ib] of [['flat',[f.inflF.ib]],['mc',f.inflM.map(x=>x.ib)]]) {
    const a=X.reentryBottleneck(r.paths,ib,r['regime:'+mode].p);
    assert.deepStrictEqual(a.horizons.map(x=>x.count),r['regime:'+mode].cnt);   // cdf는 반올림하지 않으므로(2026-12-04) 개수로 비교
    assert.deepStrictEqual(a.horizons.map(x=>x.count/x.n),r['regime:'+mode].cdf);
  }
});
