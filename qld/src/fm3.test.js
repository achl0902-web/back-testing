// node --test qld/src/fm3.test.js : Shadow M3(src/fm3.js)의 혼합·병목·연구 동일성
//   1) 혼합 확률: 가중치 1·0이면 구성 모델과 정확히 같고, 그 사이는 누적확률의 가중 평균, 분위수는 혼합 누적확률에서(날짜 가중 평균 아님)
//   2) 병목 혼합: 혼합 전 확률 = 혼합 복귀 확률, 증가분 = 구성 모델 증가분의 가중 평균, 0 ≤ 증가분 ≤ n − 개수, 1순위 = 최대 증가분
//   3) 연구 동일성: 격자 시점에서 실전 선택(selectAtTime) = 연구 선택(select), 격자 밖 시점 누적 = 직접 합
//   4) 검증·유효성 요약의 구조(검증 경로 수 2,000개 명시)
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const E = require('./engine.js'), X = require('./fsim.js'), G = require('./fselect.js'), P4 = require('./fphase4.js'), M3 = require('./fm3.js'), V = require('../research/lib/v2.js');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'data', 'ndx_ms.json'), 'utf8'));
{ const D = E.prepData(raw); D.name = 'M3FULL'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'M3S' }), H = X.H;
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

test('혼합 확률: 가중치 1·0은 구성 모델 그대로, 중간은 누적확률 가중 평균·분위수는 혼합 누적확률에서', () => {
  for (let it = 0; it < 100; it++) {
    const N = 50 + Math.floor(rnd() * 400), mk = () => Array.from({ length: N }, () => 1 + Math.floor(rnd() * (H + 1)));
    const ra = X.summarizeFlips(mk(), true), rb = X.summarizeFlips(mk(), true);
    for (const [w, r] of [[1, ra], [0, rb]]) { const m = M3.mixFlips(ra, rb, w, N);
      assert.deepStrictEqual([m.p, m.q1, m.q3], [r.p, r.q1, r.q3]); assert.deepStrictEqual(m.cdf, r.cdf); assert.deepStrictEqual(m.cnt, r.cnt); }
    const w = rnd(), m = M3.mixFlips(ra, rb, w, N);
    for (let h = 1; h <= H; h++) assert.ok(Math.abs(m.cdf60[h - 1] - (w * ra.full[h - 1] + (1 - w) * rb.full[h - 1]) / N) < 1e-12);
    X.CK.forEach((h, q) => { assert.ok(Math.abs(m.cdf[q] - (w * ra.cdf[q] + (1 - w) * rb.cdf[q])) < 1e-12); assert.ok(Math.abs(m.cnt[q] / N - m.cdf[q]) < 1e-12); if (q) assert.ok(m.cdf[q] >= m.cdf[q - 1]);
      assert.ok(m.mcse[q] >= 0 && m.mcse[q] <= 0.5 / Math.sqrt(N) + 1e-12); });
    const first = f => { for (let h = 1; h <= H; h++) if (m.cdf60[h - 1] >= f - 1e-12) return h; return H + 1; };
    assert.deepStrictEqual([m.q1, m.p, m.q3], [first(0.25), first(0.5), first(0.75)]); assert.ok(m.q1 <= m.p && m.p <= m.q3);
  }
  // 날짜를 가중 평균하지 않는다: A는 모두 2일째, B는 60일 안에 안 바뀜. w = 0.6이면 중앙값 2일, 75% 범위는 없음(H+1)
  const N = 100, ra = X.summarizeFlips(Array(N).fill(2), true), rb = X.summarizeFlips(Array(N).fill(H + 1), true), m = M3.mixFlips(ra, rb, 0.6, N);
  assert.strictEqual(m.p, 2); assert.strictEqual(m.q3, H + 1); assert.ok(Math.abs(m.pr - 0.6) < 1e-12);
});

// 이탈 중인 가장 최근 날(복귀 병목 대상)
let tOut = -1; for (let j = S.D.n - 1; j > S.D.n - 3000; j--) if (S.A.regime[j] === 0 && S.rs.reg[j] === 0) { tOut = j; break; }

test('병목 혼합: 혼합 전 확률·증가분 가중 평균·범위·1순위·basis', () => {
  assert.ok(tOut > 0, '이탈 중인 날이 있어야 함');
  const N = 600, A = 'mc-V8:mc', B = 'mc-H:flat', fc = X.forecastAll(S, tOut, { nmc: N, keepPaths: ['mc-V8', 'mc-H'], full: true });
  const ra = G.pick(fc, 'regime', A), rb = G.pick(fc, 'regime', B), bnOf = (c, med) => { const [pr, mode] = c.split(':'); return X.reentryBottleneck(fc.res[pr].paths, mode === 'flat' ? [fc.inflF.ib] : fc.inflM.map(x => x.ib), med); };
  for (const w of [0, 0.23, 0.5, 0.81, 1]) {
    const m = M3.mixFlips(ra, rb, w, N), ba = bnOf(A, m.p), bb = bnOf(B, m.p), mx = M3.mixBottleneck(ba, bb, w);
    ba.horizons.forEach((x, i) => { assert.strictEqual(x.count, ra.cnt[i]); assert.strictEqual(bb.horizons[i].count, rb.cnt[i]); });   // 구성 모델 병목 = 구성 모델 확률
    mx.horizons.forEach((x, i) => {
      assert.ok(Math.abs(x.count / x.n - m.cdf[i]) < 1e-12, '혼합 전 확률 = 혼합 복귀 확률');
      for (const k of M3.KEYS) { const g = x.gain[k];
        assert.ok(Math.abs(g - (w * ba.horizons[i].gain[k] + (1 - w) * bb.horizons[i].gain[k])) < 1e-9);
        assert.ok(g >= -1e-9 && g <= x.n - x.count + 1e-9, '조건 완화는 복귀를 늦추지 않고 전체를 넘지 않는다'); }
      const mxg = Math.max(...M3.KEYS.map(k => x.gain[k])); assert.deepStrictEqual(x.leaders, mxg > 1e-9 ? M3.KEYS.filter(k => x.gain[k] >= mxg - 1e-9) : []); });
    if (w === 1) assert.deepStrictEqual(mx.horizons, ba.horizons); if (w === 0) assert.deepStrictEqual(mx.horizons, bb.horizons);
    if (ba.before) { assert.strictEqual(mx.before.h, m.p - 1); assert.ok(Math.abs(mx.before.count - (w * ba.before.count + (1 - w) * bb.before.count)) < 1e-9); }
    const comps = [{ cand: A, w, bn: ba }, { cand: B, w: 1 - w, bn: bb }], bs = M3.basisOf(M3.MODEL, 'M3-mix', comps, mx);
    assert.ok(Math.abs(bs.components.reduce((s, c) => s + c.w, 0) - 1) < 1e-12, '가중치 합 1');
    bs.horizons.forEach((x, i) => { assert.ok(Math.abs(x.p0 - (w * bs.components[0].horizons[i].p0 + (1 - w) * bs.components[1].horizons[i].p0)) < 1e-12);
      for (const k of M3.KEYS) assert.ok(Math.abs(x.gain[k] - (w * bs.components[0].horizons[i].gain[k] + (1 - w) * bs.components[1].horizons[i].gain[k])) < 1e-12); });
  }
});

test('연구 동일성: 격자 시점 선택이 연구용 select와 같고, 격자 밖 누적은 직접 합과 같다(작은 격자)', () => {
  const g = G.buildGrid(S, '2013-01-01', 6, { full: true }), PS = P4.prepare(S, g); let n = 0;
  for (const key in PS.KS) { const K = PS.KS[key];
    for (let r = 0; r < K.n; r++) { const i = K.rows[r], vok = !!PS.vokG[i], a = P4.select(PS, key, r, M3.CFG), b = P4.selectAtTime(PS, g, key, g.ts[i], vok, M3.CFG);
      assert.deepStrictEqual([b.a, b.b, b.w, b.neff, b.fb, b.bLevel], [a.a, a.b, a.w, a.neff, a.fb, a.bLevel], `${key} ${r}`); n++; }
    // 격자 밖 시점(격자 다음 날): 이어 계산한 누적 = 직접 합
    for (const t of [g.ts[Math.floor(g.ts.length / 2)] + 1, g.ts[g.ts.length - 1] + 3]) for (const vok of [true, false]) {
      const A = P4.accAtTime(K, g, t, vok); let sw = 0; const Sd = {}; for (const c of K.cands) Sd[c] = 0;
      for (let q = 0; q < K.n; q++) { const tq = g.ts[K.rows[q]]; if (tq + H >= t) break; if (vok && !K.vok[q]) continue; const w = Math.exp(-(t - tq) / P4.TAU); sw += w; for (const c of K.cands) Sd[c] += w * K.L[c].b5[q]; }
      assert.ok(Math.abs(A.sw - sw) <= 1e-9 * Math.max(1, sw)); for (const c of K.cands) assert.ok(Math.abs(A.S(c) - Sd[c]) <= 1e-9 * Math.max(1, Sd[c])); } }
  assert.ok(n > 500);
  // 검증 구조: 표시 모델(M3) 성적과 같은 표본의 현재 규칙 성적
  const v = M3.verify(S, g, PS, { reps: 200, from: '2018-01-01' }); assert.ok(Object.keys(v.items).length >= 6); assert.strictEqual(v.model, M3.MODEL);
  for (const x of Object.values(v.items)) { for (const c of [x.rps.ciB0.episode, x.rps.ciB0.block, x.rps.ciB1.episode, x.rps.ciB1.block]) assert.ok(c.lo <= c.hi);
    assert.strictEqual(x.base.model, 'fsim-2.1'); assert.ok(x.wMean >= 0 && x.wMean <= 1); }
});

test('병목 유효성 요약: 판정·검증 경로 수 2,000개', () => {
  const v = M3.validity(); assert.ok(v); assert.ok(['diagnostic', 'predictive'].includes(v.label)); assert.strictEqual(v.nmc, 2000);
  for (const k of ['source', 'asOf', 'lastGate', 'top1', 'calibSkill', 'episodes']) assert.ok(k in v, k);
  assert.ok('hit' in v.lastGate && 'base' in v.lastGate && 'hit' in v.top1 && 'base' in v.top1);
});
