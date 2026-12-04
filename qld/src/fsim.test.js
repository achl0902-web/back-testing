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
