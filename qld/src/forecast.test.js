// node --test qld/src/forecast.test.js : 앞날 예측이 엔진·인플레 규칙과 같은 판정을 쓰는지 확인
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const E = require('./engine.js'), F = require('./forecast.js'), V = require('../research/lib/v2.js');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'data', 'ndx_ms.json')));
const D = E.prepData(raw); D.name = 'FCTEST'; D.ib = V.inflBlock(D);
const rs = F.regimeSeries(D);

test('인플레 과열: 마지막 날까지 자른 계산이 research/lib/v2.js와 같다', () => {
  const zs = F.inflZ(Array.from(D.day), D.day[D.n - 1]);
  for (let j = 0; j < D.n; j++) assert.strictEqual(F.blockOf(zs, j), D.ib[j], `j=${j}`);
});

test('예측의 지금 상태 = 엔진의 그날 축·인플레·국면', () => {
  const P = Object.assign({}, E.DEFAULTS, { strategy: true, inflBlock: true });
  for (let t = D.n - 300; t < D.n; t += 37) {
    const p = F.predictAt(raw, t, { regime: rs.reg[t] ? 'in' : 'out', lastEntry: rs.lastEntry[t] });
    const a = E.axesAt(D, P, t);
    assert.deepStrictEqual(['vol', 'crash', 'trend', 'expand'].map(k => p.items[k].now), a, `t=${t}`);
    assert.strictEqual(p.items.infl.now, D.ib[t], `t=${t}`);
  }
});

test('복귀·이탈 예측일 = 같은 앞날 경로를 엔진 runBT로 돌렸을 때의 첫 매매 신호일', () => {
  let checked = 0;
  for (let t = D.n - 2000; t < D.n; t += 23) {
    const st = { regime: rs.reg[t] ? 'in' : 'out', lastEntry: rs.lastEntry[t] };
    const p = F.predictAt(raw, t, st), X = p.D;
    let i0 = 0; while (isNaN(X.rv[i0])) i0++;
    const R = E.runBT(X, i0, X.n - 1, { strategy: true, inflBlock: true }, true);
    const ev = R.log.filter(e => (e.type === 'exit' || e.type === 'reentry') && E.idxOfDay(X, e.d) - 1 > t)[0];
    const at = ev ? E.idxOfDay(X, ev.d) - 1 - t : null;
    // runBT는 마지막 날 신호를 체결하지 못하므로 범위 끝 하루는 비교에서 뺀다
    if (p.items.regime.at === F.H || at === F.H) continue;
    assert.strictEqual(p.items.regime.at, at, `t=${F.ISO(D.day[t])}`);
    checked++;
  }
  assert.ok(checked > 50);
});

test('뉴욕증시 거래일: 자료의 실제 거래일과 같다(2000년 이후, 임시 휴장 제외)', () => {
  const special = new Set(['2001-09-11', '2001-09-12', '2001-09-13', '2001-09-14', '2004-06-11', '2007-01-02', '2012-10-29', '2012-10-30', '2018-12-05', '2025-01-09']);
  const t0 = E.idxOfDay(D, F.DAY('2000-01-03'), true);
  for (let j = t0; j < D.n - 1; j++) {
    const nx = F.sessionsAfter(D.day[j], 1)[0];
    if (nx !== D.day[j + 1]) { let k = D.day[j] + 1; let skipped = false; for (; k < D.day[j + 1]; k++) if (special.has(F.ISO(k))) skipped = true; assert.ok(skipped, `${F.ISO(D.day[j])} → ${F.ISO(nx)} vs ${F.ISO(D.day[j + 1])}`); }
  }
});
