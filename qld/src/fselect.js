// 워크포워드 모델 선택·보정: 과거 날마다 모든 후보 예측을 만들고(src/fsim.js), 날짜 t에는 "t 이전에 결과가 다 나온 예측"
// (t' ≤ t − H − 1, 지난 5년)만 보고 항목마다 가장 잘 맞은 후보와 그 후보의 오차 중앙값(보정)을 고른다.
// 점수 = 보정한 예측일과 실제의 거래일 차이 평균(안 바뀜은 H+1로 셈). 같은 규칙을 매일 실전에도 쓰고, 과거 평가에도 쓴다.
const E = require('./engine.js'), F = require('./forecast.js'), X = require('./fsim.js');
const H = X.H, NONE = H + 1, WIN = 1260, MINN = 120;
const CANDS = {
  vol: X.PRICE.map(x => x[0]), crash: X.PRICE.map(x => x[0]), trend: X.PRICE.map(x => x[0]), expand: X.PRICE.map(x => x[0]),
  infl: X.INFLM.slice(), regime: X.PRICE.flatMap(x => X.INFLM.map(m => x[0] + ':' + m)),
};
const CANDSX = {   // 3단계 후보 포함(buildGrid opt.extra)
  vol: CANDS.vol.concat(X.PRICE_X.map(x => x[0])), crash: null, trend: null, expand: null, infl: CANDS.infl.concat(['blk']),
  regime: CANDS.regime.concat(X.PRICE_X.flatMap(x => X.INFLM.map(m => x[0] + ':' + m).concat(x[1] === 'mcj' ? [x[0] + ':blk'] : []))),
};
CANDSX.crash = CANDSX.trend = CANDSX.expand = CANDSX.vol;
const DEF = { vol: 'alt-H', crash: 'alt-H', trend: 'alt-H', expand: 'alt-H', infl: 'flat', regime: 'alt-H:flat' };
const pick = (fc, item, c) => item === 'infl' ? fc.infl[c] : item === 'regime' ? fc.res[c.split(':')[0]]['regime:' + c.split(':')[1]] : fc.res[c][item];

// 과거 격자: from부터 step 거래일마다. 반환 g.ts(인덱스), g.P/Q1/Q3/PR[item][cand], g.A[item](실제, 모르면 -1)
function buildGrid(S, from, step, opt = {}) {
  const t0 = E.idxOfDay(S.D, F.DAY(from), true), ts = [];
  for (let t = t0; t < S.D.n - 1; t += step) ts.push(t);
  if (opt.includeLast && ts[ts.length - 1] !== S.D.n - 1) ts.push(S.D.n - 1);
  const g = { ts, P: {}, Q1: {}, Q3: {}, PR: {}, C: {}, A: {}, N: {}, CF: opt.full ? {} : null, nmc: opt.nmc || X.NMC, AT: new Int16Array(ts.length), last: S.D.n - 1 };
  const CS = opt.extra ? CANDSX : CANDS; g.cands = CS;
  for (const it in CS) { g.P[it] = {}; g.Q1[it] = {}; g.Q3[it] = {}; g.PR[it] = {}; g.C[it] = {}; if (g.CF) g.CF[it] = {}; g.A[it] = new Int16Array(ts.length); g.N[it] = new Uint8Array(ts.length);
    for (const c of CS[it]) { g.P[it][c] = new Int8Array(ts.length); g.Q1[it][c] = new Int8Array(ts.length); g.Q3[it][c] = new Int8Array(ts.length); g.PR[it][c] = new Float32Array(ts.length); g.C[it][c] = X.CK.map(() => new Float32Array(ts.length)); if (g.CF) g.CF[it][c] = new Uint16Array(ts.length * H); } }
  ts.forEach((t, i) => {
    if (opt.parts && i % opt.parts !== opt.part) return;   // 여러 스레드로 나눌 때 자기 차례만(fgrid.js)
    const fc = X.forecastAll(S, t, opt);
    for (const it in CS) {
      for (const c of CS[it]) { const r = pick(fc, it, c); g.P[it][c][i] = r.p; g.Q1[it][c][i] = r.q1; g.Q3[it][c][i] = r.q3; g.PR[it][c][i] = r.pr; r.cdf.forEach((v, q) => { g.C[it][c][q][i] = v; }); if (g.CF && r.full) g.CF[it][c].set(r.full, i * H); }
      const a = X.actualFlip(S, it, t); g.A[it][i] = a == null ? -1 : a; g.N[it][i] = S.A[it][t];
      if (it === 'regime') { const b = X.actualTechExit(S, t); g.AT[i] = b == null ? -1 : b; }
    }
    if (opt.onLast && i === ts.length - 1) opt.onLast(fc);
  });
  return g;
}
const clampP = p => Math.max(1, Math.min(NONE, p));
const median = a => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };
// 격자 i 시점의 항목별 선택: 결과가 다 나온(t' + H < t) 지난 WIN 거래일 예측만 쓴다
function selectAt(S, g, i, item, only) {
  const t = g.ts[i], lo = t - WIN, idx = [];
  for (let j = 0; j < i; j++) { const tj = g.ts[j]; if (tj < lo) continue; if (tj + H >= t) break; if (g.A[item][j] > 0) idx.push(j); }
  if (idx.length < MINN) return { cand: only || DEF[item], bias: 0, score: null, n: idx.length };
  let best = null;
  for (const c of only ? [only] : CANDS[item]) {
    const P = g.P[item][c], e = idx.map(j => g.A[item][j] - P[j]), b = Math.round(median(e));
    let s = 0; for (const j of idx) s += Math.abs(g.A[item][j] - clampP(P[j] + b)); s /= idx.length;
    if (!best || s < best.score - 1e-9) best = { cand: c, bias: b, score: Math.round(s * 100) / 100, n: idx.length };
  }
  return best;
}
// 워크포워드 평가: every 격자마다 다시 고르고, 그 선택으로 낸 예측을 채점. 비교용으로 기존 방식(alt-H, 보정 없음 / 오차 중앙값 보정)도
function walkForward(S, g, opt = {}) {
  const every = opt.every || 10, out = {};
  for (const it in CANDS) {
    let sel = null, sd = null; const rows = [];
    for (let i = 0; i < g.ts.length; i++) {
      if (i % every === 0 || !sel) { sel = selectAt(S, g, i, it); sd = selectAt(S, g, i, it, DEF[it]); }
      const a = g.A[it][i]; if (a <= 0) continue;
      const c = sel.cand, p = clampP(g.P[it][c][i] + sel.bias), q1 = clampP(g.Q1[it][c][i] + sel.bias), q3 = clampP(g.Q3[it][c][i] + sel.bias);
      const base = g.P[it][DEF[it]][i];
      rows.push({ t: g.ts[i], a, p, q1, q3, pr: g.PR[it][c][i], c, base, baseAdj: clampP(base + sd.bias), sel: sel.score != null });
    }
    out[it] = rows;
  }
  return out;
}
// 성적: 전체 평균 오차(안 바뀜 = H+1), ±1·±5 적중, 날짜 예측(p ≤ H)만의 ±1 적중, 25~75% 범위 적중, 'H일 안 바뀜' 확률의 브라이어 점수
function stats(rows, key = 'p') {
  const n = rows.length; if (!n) return null;
  let ae = 0, h1 = 0, h5 = 0, dn = 0, dh = 0, cov = 0, br = 0;
  for (const r of rows) { const p = r[key], e = Math.abs(r.a - p); ae += e; if (e <= 1) h1++; if (e <= 5) h5++;
    if (p <= H) { dn++; if (e <= 1) dh++; } if (r.a >= r.q1 && r.a <= r.q3) cov++; const y = r.a <= H ? 1 : 0; br += (r.pr - y) ** 2; }
  return { n, mae: +(ae / n).toFixed(2), hit1: +(h1 / n * 100).toFixed(1), hit5: +(h5 / n * 100).toFixed(1), dated: dn, datedHit1: dn ? +(dh / dn * 100).toFixed(1) : null,
           cover: +(cov / n * 100).toFixed(1), brier: +(br / n).toFixed(3) };
}
module.exports = { CANDSX, CANDS, DEF, buildGrid, selectAt, walkForward, stats, clampP, pick, H, NONE, WIN, MINN };

// ---------- 확률 예측 선택(채택 방식, 2026-12-04 검증) ----------
// 항목·지금 상태(켜짐/꺼짐, 보유/이탈)마다 몬테카를로 후보 중에서, 결과가 다 나온 지난 5년 같은 상태 예측의
// 브라이어 점수(5·10·20·40·60거래일 안 바뀜 확률)가 가장 낮은 모델을 고른다. 같은 상태 예측이 60건 미만이면 기본 모델.
const MCANDS = {
  vol: X.PRICE.filter(x => x[1] === 'mc').map(x => x[0]), crash: null, trend: null, expand: null,
  infl: ['mc'], regime: X.PRICE.filter(x => x[1] === 'mc').flatMap(x => X.INFLM.map(m => x[0] + ':' + m)),
};
MCANDS.crash = MCANDS.trend = MCANDS.expand = MCANDS.vol;
const MDEF = { vol: 'mc-V8', crash: 'mc-V8', trend: 'mc-V8', expand: 'mc-V8', infl: 'mc', regime: 'mc-V8:mc' };
const MINP = 60;
// 채점 정답: 보유 중 복귀·이탈은 기술적 이탈(AT, 예측 대상과 같은 사건), 나머지는 실제 전환(A)
const tgt = (g, it, now) => it === 'regime' && now === 1 ? g.AT : g.A[it];
// 60거래일이 모두 지난 예측만(일찍 바뀐 최근 표본만 들어가는 편향을 막는다)
const elapsed = (g, j) => g.ts[j] + H <= g.last;
function pastRows(g, it, now, tCut, rows) {
  const out = []; for (const j of rows) { const tj = g.ts[j]; if (tj < tCut - WIN) continue; if (tj + H >= tCut) break; out.push(j); } return out;
}
function brier(g, it, c, js, A) { A = A || g.A[it]; let b = 0; for (const j of js) X.CK.forEach((h, q) => { b += (g.C[it][c][q][j] - (A[j] <= h ? 1 : 0)) ** 2; }); return b; }
function selectProb(g, it, now, tCut) {
  const A = tgt(g, it, now), rows = []; for (let j = 0; j < g.ts.length; j++) if (g.N[it][j] === now && A[j] > 0) rows.push(j);
  const past = pastRows(g, it, now, tCut, rows);
  if (past.length < MINP) return { cand: MDEF[it], n: past.length, fallback: true };
  let best = null; for (const c of MCANDS[it]) { const b = brier(g, it, c, past, A); if (!best || b < best.b - 1e-12) best = { cand: c, b }; }
  return { cand: best.cand, n: past.length, brier: +(best.b / (past.length * X.CK.length)).toFixed(4) };
}
// 워크포워드 검증(실전과 같은 규칙): from 이후 같은 상태의 모든 격자에서, 그 시점 selectProb와 똑같이 고른 모델의 확률을 채점한다.
//   매 격자마다 다시 고르고(실전은 매일), 표본 60건 미만이라 기본 모델을 쓴 격자도 빼지 않는다.
//   기후값 = 그 시점 지난 5년 같은 상태 예측의 실제 빈도 (k+0.5)/(n+1) (표본이 적어도 정의되게 0.5 쪽으로 당김)
//   rel: 20거래일 확률 구간(10%p)별 낸 확률 평균·실제 빈도·건수 = 이 모델이 이만큼 냈을 때 실제는 얼마였나(모델 불확실성의 대략적 지표)
function probSkill(g, it, now, day, from = '2010-01-01') {
  const A = tgt(g, it, now), rows = []; for (let j = 0; j < g.ts.length; j++) if (g.N[it][j] === now && A[j] > 0) rows.push(j);
  const d0 = F.DAY(from), q20 = X.CK.indexOf(20); let bs = 0, bc = 0, n = 0, pe = 0, nf = 0; const used = {};
  const rel = Array.from({ length: 10 }, () => ({ p: 0, y: 0, n: 0 }));
  for (const i of rows) {
    const t = g.ts[i]; if (day[t] < d0 || !elapsed(g, i)) continue;
    const past = pastRows(g, it, now, t, rows); let sel;
    if (past.length < MINP) { sel = MDEF[it]; nf++; }
    else { let best = null; for (const c of MCANDS[it]) { const b = brier(g, it, c, past, A); if (!best || b < best.b - 1e-12) best = { c, b }; } sel = best.c; }
    used[sel] = (used[sel] || 0) + 1; n++; const a = A[i];
    X.CK.forEach((h, q) => { const y = a <= h ? 1 : 0; let k = 0; for (const j of past) if (A[j] <= h) k++;
      const cl = (k + 0.5) / (past.length + 1), p = g.C[it][sel][q][i]; bs += (p - y) ** 2; bc += (cl - y) ** 2;
      if (q === q20) { const r = rel[Math.min(9, Math.floor(p * 10))]; r.p += p; r.y += y; r.n++; } });
    pe += Math.abs(a - g.P[it][sel][i]);
  }
  if (!n) return { n: 0 };
  return { n, fallbackN: nf, skill: +(1 - bs / bc).toFixed(2), brier: +(bs / (n * X.CK.length)).toFixed(3), clim: +(bc / (n * X.CK.length)).toFixed(3), mae: +(pe / n).toFixed(1), used,
    rel: rel.map((r, b) => ({ lo: b / 10, hi: (b + 1) / 10, n: r.n, pred: r.n ? +(r.p / r.n).toFixed(3) : null, obs: r.n ? +(r.y / r.n).toFixed(3) : null })) };
}
module.exports.MINP = MINP; module.exports.tgt = tgt; module.exports.elapsed = elapsed; module.exports.MCANDS = MCANDS; module.exports.MDEF = MDEF; module.exports.selectProb = selectProb; module.exports.probSkill = probSkill;
