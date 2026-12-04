// 4단계 병목 유효성 검증(사전 등록 7절, research/forecast_phase4_prereg.md 커밋 41687b8). scripts/forecast_phase4.js가 부른다.
// 실전 병목(reentryBottleneck, single-gate-waiver-v1)을 과거 시점마다 그 시점 실전 규칙(fsim-2.1 선택 + VXN 자격)이 고른 복귀 모델·경로 2,000개로
// 다시 계산해, 실제 미래 경로의 반사실(조건 하나를 없앴을 때 실제 복귀가 며칠 당겨졌나)과 비교한다.
const fs = require('fs'), path = require('path'), ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), F = require(path.join(ROOT, 'src', 'forecast.js')), X = require(path.join(ROOT, 'src', 'fsim.js'));
const G = require(path.join(ROOT, 'src', 'fselect.js')), P4 = require(path.join(ROOT, 'src', 'fphase4.js'));
const H = X.H, KEYS = ['votes', 'ma20', 'calm', 'infl'], HZ = [5, 10, 20], NMC = 2000, FROM = '1995-01-01';
module.exports = function bottleneck(S, g, PS, opt = {}) {
  const log = opt.log || console.log, D = S.D, A = S.A, n = D.n, P = Object.assign({}, E.DEFAULTS, { strategy: true, inflBlock: true });
  // 실제 복귀 조건 실패 비트(엔진 복귀 규칙과 같은 식): 1 votes · 2 ma20 · 4 calm · 8 infl
  const fail = new Uint8Array(n);
  for (let j = 0; j < n; j++) { const v = A.vol[j] + A.crash[j] + A.trend[j] + A.expand[j];
    fail[j] = (v > P.reMaxVotes ? 1 : 0) | (D.px[j] > D.ma[20][j] ? 0 : 2) | (D.vols.rv10[j] < D.v60[j] ? 0 : 4) | (D.ib[j] ? 8 : 0); }
  const spell = new Int32Array(n); for (let j = 1; j < n; j++) spell[j] = spell[j - 1] + (A.regime[j] !== A.regime[j - 1] ? 1 : 0);
  // 그 시점 실전 규칙 선택(5년 창, 60건, 브라이어 5점, VXN 자격·동일 표본) — 격자 밖 날짜에도 쓰도록 시간으로 계산
  const K = PS.KS['regime:0'];
  function baseSelect(t) {
    const vok = isFinite(S.vxn[t]), pool = vok ? K.cands : K.cands.filter(c => !P4.needsVXN(c)), past = [];
    for (let r = 0; r < K.n; r++) { const tq = g.ts[K.rows[r]]; if (tq < t - G.WIN) continue; if (tq + H >= t) break; if (!vok || K.vok[r]) past.push(r); }
    if (past.length < 60) return P4.defAt('regime', vok);
    let best = null; for (const c of pool) { let v = 0; for (const r of past) v += K.L[c].b5[r]; if (!best || v < best.v - 1e-12) best = { c, v }; } return best.c;
  }
  const d95 = F.DAY(FROM), recs = [];
  function evalAt(t, set, extra) {
    if (A.regime[t] !== 0 || D.day[t] < d95) return;
    let T = null; for (let h = 1; h <= H; h++) { if (t + h > n - 1) return; if (fail[t + h] === 0) { T = h; break; } }   // 결과를 아직 모르면 제외
    if (T == null) T = H + 1;
    // 실제 국면과 일치 확인(같은 규칙이어야 함)
    let Treg = H + 1; for (let h = 1; h <= H; h++) if (A.regime[t + h] === 1) { Treg = h; break; }
    const Tc = KEYS.map((_, c) => { for (let h = 1; h <= H; h++) if ((fail[t + h] & ~(1 << c)) === 0) return h; return H + 1; });
    const last = T <= H ? KEYS.filter((_, c) => (fail[T === 1 ? t : t + T - 1] >> c) & 1) : null;
    const cand = baseSelect(t), [price, mode] = cand.split(':');
    const fc = X.forecastAll(S, t, { nmc: NMC, only: [price], keepPaths: price });
    const reg = fc.res[price]['regime:' + mode], bn = X.reentryBottleneck(fc.res[price].paths, mode === 'flat' ? [fc.inflF.ib] : fc.inflM.map(x => x.ib), reg.p);
    if (!bn) return;
    const hz = Object.fromEntries(HZ.map(h => { const row = bn.horizons.find(x => x.h === h); return [h, { g: Object.fromEntries(KEYS.map(k => [k, row.gain[k] / row.n])), leaders: row.leaders }]; }));
    recs.push({ set, t, date: F.ISO(D.day[t]), ep: spell[t], T, Treg, Tc, delta: Tc.map(x => Math.max(0, T - x)), last, cand, hz, ...extra });
  }
  const t0 = Date.now();
  // (A) 사전 정의: 1995 이후 이탈 중인 모든 격자 신호일
  for (let i = 0; i < g.ts.length; i++) evalAt(g.ts[i], 'A');
  // (B) 사건 역추출: 실제 복귀 신호일 s의 5·10·20거래일 전(그 사이 계속 이탈 중)
  for (let s = 1; s < n; s++) if (A.regime[s] === 1 && A.regime[s - 1] === 0 && D.day[s] >= d95) for (const d of [5, 10, 20]) {
    const t = s - d; if (t < 0) continue; let ok = true; for (let j = t; j < s; j++) if (A.regime[j] !== 0) { ok = false; break; } if (ok) evalAt(t, 'B', { lead: d });
  }
  log(`병목 검증 시점: A ${recs.filter(r => r.set === 'A').length} · B ${recs.filter(r => r.set === 'B').length} (${((Date.now() - t0) / 1000).toFixed(0)}s), 실제 국면 불일치 ${recs.filter(r => r.T !== r.Treg).length}건`);

  // ---------- 지표 ----------
  const reEvents = []; for (let s = 1; s < n; s++) if (A.regime[s] === 1 && A.regime[s - 1] === 0) { const t0e = s - 1; reEvents.push({ s, last: KEYS.filter((_, c) => (fail[t0e] >> c) & 1) }); }
  const mode = arr => { const c = {}; for (const x of arr) for (const k of x) c[k] = (c[k] || 0) + 1; const m = Math.max(0, ...Object.values(c)); return m ? Object.keys(c).filter(k => c[k] === m) : []; };
  const top = (obj) => { const m = Math.max(...KEYS.map(k => obj[k])); return m > 0 ? KEYS.filter(k => obj[k] === m) : []; };
  function metrics(R) {
    const o = { n: R.length, episodes: new Set(R.map(r => r.ep)).size };
    // (i) 마지막 해소 조건
    const i1 = [], noneI = R.filter(r => r.last && !r.hz[20].leaders.length).length;
    for (const r of R) { if (!r.last || !r.hz[20].leaders.length) continue;
      const prior = reEvents.filter(e => e.s < r.t); if (prior.length < 3) continue;
      const base = mode(prior.map(e => e.last)); i1.push({ ep: r.ep, m: r.hz[20].leaders.some(k => r.last.includes(k)) ? 1 : 0, b: base.some(k => r.last.includes(k)) ? 1 : 0 }); }
    o.lastGate = { ...rate(i1), predictedNone: noneI };
    // (ii) 반사실 1순위
    const i2 = []; let pNone = 0, pNoneQNone = 0, qNone = 0;
    const resolvedBefore = (r, t) => r.t + Math.min(r.T, H) < t;
    for (const r of R) { const Pset = top(r.hz[20].g), Q = top(Object.fromEntries(KEYS.map((k, c) => [k, r.delta[c]])));
      if (!Q.length) qNone++;
      if (!Pset.length) { pNone++; if (!Q.length) pNoneQNone++; continue; }
      const prior = R.filter(x => resolvedBefore(x, r.t)); if (prior.length < 3) continue;
      const base = mode(prior.map(x => { const q = top(Object.fromEntries(KEYS.map((k, c) => [k, x.delta[c]]))); return q.length ? q : ['none']; }));
      const hitM = Q.length ? (Pset.some(k => Q.includes(k)) ? 1 : 0) : 0, hitB = Q.length ? (base.some(k => Q.includes(k)) ? 1 : 0) : (base.includes('none') ? 1 : 0);
      i2.push({ ep: r.ep, m: hitM, b: hitB }); }
    o.top1 = { ...rate(i2), predictedNone: pNone, predictedNoneActualNone: pNoneQNone, actualNone: qNone };
    // (iii) 증가분 보정: g_c(h)로 e_c(h) 예측, 기준 = 결과가 나온 이전 평가 시점들의 e_c(h) 평균
    const i3 = []; const byH = {};
    for (const h of HZ) { let bm = 0, bb = 0, cnt = 0, sg = 0, se = 0;
      for (const r of R) { const prior = R.filter(x => x.t + H < r.t); if (prior.length < 3) continue;
        for (let c = 0; c < 4; c++) { const k = KEYS[c], e = (r.Tc[c] <= h ? 1 : 0) - (r.T <= h ? 1 : 0), gm = r.hz[h].g[k];
          const base = prior.reduce((s, x) => s + ((x.Tc[c] <= h ? 1 : 0) - (x.T <= h ? 1 : 0)), 0) / prior.length;
          bm += (gm - e) ** 2; bb += (base - e) ** 2; cnt++; sg += gm; se += e; i3.push({ ep: r.ep, m: (gm - e) ** 2, b: (base - e) ** 2 }); } }
      byH[h] = cnt ? { n: cnt, skill: +(1 - bm / bb).toFixed(3), meanPred: +(sg / cnt).toFixed(4), meanActual: +(se / cnt).toFixed(4) } : null; }
    const sm = i3.reduce((s, x) => s + x.m, 0), sb = i3.reduce((s, x) => s + x.b, 0);
    o.calib = { n: i3.length, skill: i3.length ? +(1 - sm / sb).toFixed(3) : null, ci: bootSkill(i3), byH };
    return o;
  }
  function rate(arr) { if (!arr.length) return { n: 0 };
    const m = arr.reduce((s, x) => s + x.m, 0) / arr.length, b = arr.reduce((s, x) => s + x.b, 0) / arr.length;
    return { n: arr.length, hit: +m.toFixed(3), baseHit: +b.toFixed(3), diff: +(m - b).toFixed(3), diffCi: bootDiff(arr) }; }
  function groups(arr) { const gm = new Map(); for (const x of arr) { if (!gm.has(x.ep)) gm.set(x.ep, [0, 0, 0]); const v = gm.get(x.ep); v[0] += x.m; v[1] += x.b; v[2]++; } return Array.from(gm.values()); }
  function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function bootDiff(arr) { const gs = groups(arr), rnd = rng(55), o = []; for (let b = 0; b < 5000; b++) { let m = 0, bb = 0, c = 0; for (let i = 0; i < gs.length; i++) { const v = gs[Math.floor(rnd() * gs.length)]; m += v[0]; bb += v[1]; c += v[2]; } o.push((m - bb) / c); }
    o.sort((x, y) => x - y); return [+o[125].toFixed(3), +o[4874].toFixed(3)]; }
  function bootSkill(arr) { if (!arr.length) return null; const gs = groups(arr), rnd = rng(66), o = []; for (let b = 0; b < 5000; b++) { let m = 0, bb = 0; for (let i = 0; i < gs.length; i++) { const v = gs[Math.floor(rnd() * gs.length)]; m += v[0]; bb += v[1]; } o.push(1 - m / bb); }
    o.sort((x, y) => x - y); return [+o[125].toFixed(3), +o[4874].toFixed(3)]; }
  const split = (R, f) => R.filter(r => f(F.DAY(r.date)));
  const res = { prereg: opt.prereg, gitSha: opt.sha, ranAt: new Date().toISOString(), method: 'single-gate-waiver-v1', nmc: NMC, mismatchActual: recs.filter(r => r.T !== r.Treg).length, sets: {} };
  for (const set of ['A', 'B']) { const R = recs.filter(r => r.set === set);
    res.sets[set] = { all: metrics(R), p1995_2009: metrics(split(R, d => d < F.DAY('2010-01-01'))), p2010: metrics(split(R, d => d >= F.DAY('2010-01-01'))) }; }
  const A0 = res.sets.A.all, fails = [];
  if (!(A0.lastGate.diff > 0)) fails.push('마지막 해소 조건 적중이 기준보다 낫지 않음');
  if (!(A0.top1.diff > 0)) fails.push('반사실 1순위가 기준보다 낫지 않음');
  if (!(A0.calib.skill > 0)) fails.push('증가분 보정 개선율 0 이하');
  res.verdict = fails.length ? { label: 'diagnostic', reasons: fails } : { label: 'predictive', reasons: [] };
  res.records = recs.map(r => ({ set: r.set, date: r.date, lead: r.lead, T: r.T, Tc: r.Tc, last: r.last, cand: r.cand, g20: r.hz[20].g, leaders20: r.hz[20].leaders }));
  fs.writeFileSync(path.join(ROOT, 'research', 'data', 'forecast_phase4_bottleneck.json'), JSON.stringify(res, null, 1));
  const fmt = m => `마지막 해소 ${m.lastGate.hit}(기준 ${m.lastGate.baseHit}, 차이 95% ${JSON.stringify(m.lastGate.diffCi)}, n ${m.lastGate.n}) · 1순위 ${m.top1.hit}(기준 ${m.top1.baseHit}, ${JSON.stringify(m.top1.diffCi)}, n ${m.top1.n}) · 증가분 보정 ${m.calib.skill} ${JSON.stringify(m.calib.ci)} · 사건 ${m.episodes}`;
  for (const set of ['A', 'B']) for (const p of ['all', 'p1995_2009', 'p2010']) log(`병목 ${set} ${p}: ${fmt(res.sets[set][p])}`);
  log(`병목 판정(사전 정의 시점 A 전체): ${res.verdict.label}${fails.length ? ' — ' + fails.join(', ') : ''}`);
  return res;
};
