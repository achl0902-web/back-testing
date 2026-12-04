// 앞날 예측 3단계: 후보 묶음·선택 점수를 바꾼 설정들을 같은 기준(2단계 방법)으로 비교한다. 2026-12-04 결과를 보기 전에 고정한 규칙:
//   구간     개발 2010-01-01 ~ 2019-12-31 신호일 / 확인 2020-01-01 ~ (60거래일이 지난 마지막 날). 확인 구간은 한 번만(잠금 파일)
//            ※ 2020년 이후는 2단계 전체 기간(2010~) 검증에서 이미 쓰고 결과를 본 구간이다. 미관측 홀드아웃이 아니라 '이미 본 확인 구간'이다.
//            경계 60거래일 Purge(2026-12-05 추가): 개발 표본은 결과 창(60거래일)이 확인 구간 첫 거래일 전에 끝나는 것만,
//            확인 표본은 확인 구간 첫 거래일에서 60거래일 지난 뒤부터
//   목표     12개 묶음(항목 6 × 상태 2, 보유 중 복귀·이탈은 기술적 이탈 정답)의 'B1 대비 RPS 개선율' 평균
//   단계 채택  개발 구간 평균이 직전 채택 설정보다 0.005 이상 좋아지고, 사건 10개 이상인 묶음 중 0.05 넘게 나빠진 곳이 없을 때
//   최종 채택  확인 구간에서 평균이 현재 설정(fsim-2.1)보다 0.01 넘게 나쁘지 않고, 이탈→복귀가 0.05 넘게 나쁘지 않을 때
//   순서     ① B0·B1을 선택 후보로 ② 선택 점수를 브라이어 5점 → RPS로 ③ 시뮬레이션 최선 + B1 반반(MIX) ④ 결합 블록(mcj·blk) ⑤ HAR-RV
//   평균의 95% 구간: 모든 묶음에 같은 120거래일 블록을 함께 다시 뽑는 공동 부트스트랩(2026-12-05 수정. 전에는 묶음별로 정렬한
//            부트스트랩 값을 순번끼리 평균해 묶음이 완전히 같이 움직인다고 가정한 셈이라 구간이 넓었다. 채택 판정에는 쓰지 않음)
// 선택 자체는 2단계와 같다: 신호일 t마다 결과가 다 나온 지난 5년 같은 묶음 표본(t' + 60 < t)에서 점수 합이 가장 낮은 후보, 60건 미만이면 기본 모델.
const E = require('./engine.js'), F = require('./forecast.js'), X = require('./fsim.js'), G = require('./fselect.js'), VF = require('./fverify.js');
const H = X.H, KNN = VF.KNN, MS = VF.M;
const BOUND = '2020-01-01', DEV = { name: 'dev', from: '2010-01-01', to: '2019-12-31' }, CONFIRM = { name: 'confirm', from: BOUND, to: '9999-12-31' };
const isSim = (k, c) => !c.startsWith('alt-') && c !== 'flat';   // 결정 경로(한 경로)는 확률 후보가 아님

// 묶음별로 한 번 계산: 각 표본의 B0·B1 누적확률, 모든 후보의 손실(브라이어 5점·RPS), 같은 묶음 과거 창 [lo, hi)
function prepare(S, g) {
  const feats = VF.makeFeats(S), D = S.D, out = {};
  const spell = {}; for (const [k] of F.ITEMS) { const a = S.A[k], s = new Int32Array(D.n); for (let j = 1; j < D.n; j++) s[j] = s[j - 1] + (a[j] !== a[j - 1] ? 1 : 0); spell[k] = s; }
  for (const [k, label] of F.ITEMS) for (const st of [1, 0]) {
    const A = G.tgt(g, k, st), rows = []; for (let j = 0; j < g.ts.length; j++) if (g.N[k][j] === st && A[j] > 0) rows.push(j);
    const n = rows.length, lo = new Int32Array(n), hi = new Int32Array(n);
    { let a = 0, b = 0; for (let r = 0; r < n; r++) { const t = g.ts[rows[r]]; while (a < n && g.ts[rows[a]] < t - G.WIN) a++; while (b < n && g.ts[rows[b]] + H < t) b++; lo[r] = a; hi[r] = Math.max(a, b); } }
    const B0 = [], B1 = [], fs = rows.map(j => feats(k, g.ts[j], st));
    for (let r = 0; r < n; r++) {
      const past = []; for (let q = lo[r]; q < hi[r]; q++) past.push(q);
      const h0 = new Float64Array(H + 1); for (const q of past) { const a = A[rows[q]]; if (a <= H) h0[a]++; } for (let h = 1; h <= H; h++) h0[h] += h0[h - 1];
      const c0 = new Float64Array(H); for (let h = 1; h <= H; h++) c0[h - 1] = (h0[h] + 0.5) / (past.length + 1);
      const f = fs[r], sd = f.map((_, x) => { const v = past.map(q => fs[q][x]).filter(isFinite); if (v.length < 2) return 1; const m = v.reduce((s, y) => s + y, 0) / v.length; return Math.sqrt(v.reduce((s, y) => s + (y - m) ** 2, 0) / (v.length - 1)) || 1; });
      const nn = past.map(q => [fs[q].reduce((s, v, x) => s + (((isFinite(v) ? v : 0) - (isFinite(f[x]) ? f[x] : 0)) / sd[x]) ** 2, 0), q]).sort((a, b) => a[0] - b[0]).slice(0, KNN);
      const h1 = new Float64Array(H + 1); for (const [, q] of nn) { const a = A[rows[q]]; if (a <= H) h1[a]++; } for (let h = 1; h <= H; h++) h1[h] += h1[h - 1];
      const c1 = new Float64Array(H); for (let h = 1; h <= H; h++) c1[h - 1] = (h1[h] + MS * c0[h - 1]) / (nn.length + MS);
      B0.push(c0); B1.push(c1);
    }
    const sims = g.cands[k].filter(c => isSim(k, c)), cdfOf = (c, r) => { const j = rows[r];
      if (c === 'B0') return B0[r]; if (c === 'B1') return B1[r];
      const C = g.CF[k][c], o = new Float64Array(H); for (let h = 0; h < H; h++) o[h] = C[j * H + h] / g.nmc; return o; };
    const loss = (cdf, a) => { let rp = 0; for (let h = 1; h <= H; h++) rp += (cdf[h - 1] - (a <= h ? 1 : 0)) ** 2; let b5 = 0; for (const h of X.CK) b5 += (cdf[h - 1] - (a <= h ? 1 : 0)) ** 2; return [rp / H, b5 / X.CK.length]; };
    const L = {}, PS = {}; const addPS = c => { const p = { rps: new Float64Array(n + 1), b5: new Float64Array(n + 1) }; for (let r = 0; r < n; r++) { p.rps[r + 1] = p.rps[r] + L[c].rps[r]; p.b5[r + 1] = p.b5[r] + L[c].b5[r]; } PS[c] = p; };
    for (const c of sims.concat(['B0', 'B1'])) { L[c] = { rps: new Float64Array(n), b5: new Float64Array(n) }; for (let r = 0; r < n; r++) { const [a, b] = loss(cdfOf(c, r), A[rows[r]]); L[c].rps[r] = a; L[c].b5[r] = b; } addPS(c); }
    out[k + ':' + st] = { k, st, label, rows, n, lo, hi, A, sims, L, PS, cdfOf, loss, addPS, ep: rows.map(j => spell[k][g.ts[j]]), blk: rows.map(j => Math.floor(g.ts[j] / 120)) };
  }
  return out;
}
// 설정: { sims: 'base'|'mcj'|'mcj+har', base: bool(B0·B1 후보), mix: bool, crit: 'b5'|'rps' }
function simPool(K, cfg) {
  const base = new Set(G.MCANDS[K.k]);
  return K.sims.filter(c => { const p = c.split(':')[0];
    if (base.has(c)) return true;
    if (cfg.sims === 'base') return false;
    const isJ = p.startsWith('mcj') || c === 'blk' || c.endsWith(':blk'), isHar = p.includes('HAR');
    if (isHar) return cfg.sims === 'mcj+har';
    return isJ; });
}
function argminWindow(K, pool, crit, r) {
  const a = K.lo[r], b = K.hi[r]; if (b - a < G.MINP) return null;
  let best = null; for (const c of pool) { const v = K.PS[c][crit][b] - K.PS[c][crit][a]; if (!best || v < best.v - 1e-12) best = { c, v }; } return best.c;
}
// MIX: 각 표본에서 시뮬레이션 후보 중 최선(같은 점수, 같은 창) + B1 반반. 설정마다 따로 계산해 둔다
function ensureMix(K, cfg) {
  const id = `MIX|${cfg.sims}|${cfg.crit}`; if (K.L[id]) return id;
  const pool = simPool(K, cfg), L = { rps: new Float64Array(K.n), b5: new Float64Array(K.n) }, cd = [];
  for (let r = 0; r < K.n; r++) { const c = argminWindow(K, pool, cfg.crit, r) || G.MDEF[K.k], s = K.cdfOf(c, r), b = K.cdfOf('B1', r), m = new Float64Array(H);
    for (let h = 0; h < H; h++) m[h] = 0.5 * s[h] + 0.5 * b[h]; cd.push(m); const [x, y] = K.loss(m, K.A[K.rows[r]]); L.rps[r] = x; L.b5[r] = y; }
  K.L[id] = L; K.addPS(id); K.mixCdf = K.mixCdf || {}; K.mixCdf[id] = cd; return id;
}
function choose(K, cfg, r) {
  const pool = simPool(K, cfg).slice(); if (cfg.base) pool.push('B0', 'B1'); if (cfg.mix) pool.push(ensureMix(K, cfg));
  return argminWindow(K, pool, cfg.crit, r) || G.MDEF[K.k];
}
function rngB(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
// 한 설정을 기간 [from, to] 신호일(60거래일 경과)로 채점: 묶음별 B1·B0 대비 RPS 개선율과 사건·블록 부트스트랩 95% 구간, 평균
function evaluate(S, g, KS, cfg, period, opt = {}) {
  const day = S.D.day, d0 = F.DAY(period.from), d1 = F.DAY(period.to), reps = opt.reps || 2000, res = { cfg, period, keys: {} };
  const bIdx = E.idxOfDay(S.D, F.DAY(BOUND), true);                         // 확인 구간 첫 거래일
  const inPeriod = t => day[t] >= d0 && day[t] <= d1 && (period.name !== 'dev' || t + H < bIdx) && (period.name !== 'confirm' || t >= bIdx + H);
  const blocks = {};                                                         // 묶음별 120거래일 블록 → [모델 손실 합, B1 손실 합]
  for (const key in KS) { const K = KS[key], R = [];
    for (let r = 0; r < K.n; r++) { const j = K.rows[r], t = g.ts[j]; if (!inPeriod(t) || !G.elapsed(g, j)) continue;
      const c = choose(K, cfg, r); R.push({ c, m: K.L[c].rps[r], b1: K.L.B1.rps[r], b0: K.L.B0.rps[r], ep: K.ep[r], blk: K.blk[r] }); }
    if (!R.length) continue;
    const sum = f => R.reduce((s, x) => s + x[f], 0), sk1 = 1 - sum('m') / sum('b1'), sk0 = 1 - sum('m') / sum('b0');
    const boot = key2 => { const gm = new Map(); for (const x of R) { if (!gm.has(x[key2])) gm.set(x[key2], [0, 0]); const v = gm.get(x[key2]); v[0] += x.m; v[1] += x.b1; }
      const gs = Array.from(gm.values()), rnd = rngB(777), o = []; for (let b = 0; b < reps; b++) { let m = 0, bb = 0; for (let i = 0; i < gs.length; i++) { const v = gs[Math.floor(rnd() * gs.length)]; m += v[0]; bb += v[1]; } o.push(1 - m / bb); }
      o.sort((a, b) => a - b); return { groups: gs.length, lo: +o[Math.floor(0.025 * reps)].toFixed(3), hi: +o[Math.floor(0.975 * reps)].toFixed(3), map: gm }; };
    const be = boot('ep'), bb = boot('blk'), used = {}; for (const x of R) used[x.c] = (used[x.c] || 0) + 1;
    res.keys[key] = { label: K.label, st: K.st, n: R.length, vsB1: +sk1.toFixed(3), vsB0: +sk0.toFixed(3), episodes: be.groups, ciEpisode: [be.lo, be.hi], ciBlock: [bb.lo, bb.hi], used };
    blocks[key] = bb.map;
  }
  const ks = Object.values(res.keys); res.mean = +(ks.reduce((s, x) => s + x.vsB1, 0) / ks.length).toFixed(4);
  res.meanCi = jointBlockCi(blocks, reps);
  return res;
}
// 공동 블록 부트스트랩: 모든 묶음에 나오는 120거래일 블록 번호 전체에서 같은 블록 묶음을 다시 뽑고, 묶음마다 그 블록들만으로 개선율을 낸 뒤 평균.
// 한 번 뽑기에서 어떤 묶음의 표본이 하나도 안 걸리면 그 묶음은 그 회차 평균에서 뺀다. weights가 있으면 가중 평균
function jointBlockCi(blocks, reps, weights) {
  const ids = Array.from(new Set(Object.values(blocks).flatMap(m => Array.from(m.keys())))).sort((a, b) => a - b), rnd = rngB(4242), o = [];
  if (!ids.length) return null;
  for (let b = 0; b < reps; b++) {
    const cnt = new Map(); for (let i = 0; i < ids.length; i++) { const id = ids[Math.floor(rnd() * ids.length)]; cnt.set(id, (cnt.get(id) || 0) + 1); }
    let s = 0, w = 0;
    for (const key in blocks) { let m = 0, bb = 0; for (const [id, c] of cnt) { const v = blocks[key].get(id); if (v) { m += c * v[0]; bb += c * v[1]; } }
      if (bb > 0) { const wk = weights ? weights[key] : 1; s += wk * (1 - m / bb); w += wk; } }
    if (w > 0) o.push(s / w);
  }
  o.sort((a, b) => a - b); return [+o[Math.floor(0.025 * o.length)].toFixed(3), +o[Math.floor(0.975 * o.length)].toFixed(3)];
}
const STEPS = [
  ['base', { sims: 'base', base: false, mix: false, crit: 'b5' }, '현재(fsim-2.1)'],
  ['S1', { base: true }, '① B0·B1을 선택 후보로'],
  ['S2', { crit: 'rps' }, '② 선택 점수 RPS'],
  ['S3', { mix: true }, '③ 시뮬레이션 최선 + B1 반반'],
  ['S4', { sims: 'mcj' }, '④ 결합 블록 부트스트랩'],
  ['S5', { sims: 'mcj+har' }, '⑤ HAR-RV'],
];
// 순서대로 개발 구간에서 채택·기각(미리 정한 규칙). 반환: 단계별 결과와 최종 설정
function runSteps(S, g, KS, opt = {}) {
  const log = opt.log || (() => {}), hist = []; let cur = Object.assign({}, STEPS[0][1]), curRes = evaluate(S, g, KS, cur, DEV, opt);
  hist.push({ step: 'base', name: STEPS[0][2], cfg: cur, mean: curRes.mean, accepted: true, res: curRes });
  log(`base ${STEPS[0][2]}: 개발 평균 ${curRes.mean}`);
  for (const [id, delta, name] of STEPS.slice(1)) {
    const cfg = Object.assign({}, cur, delta), r = evaluate(S, g, KS, cfg, DEV, opt), gain = r.mean - curRes.mean;
    const worse = Object.entries(r.keys).filter(([key, v]) => curRes.keys[key] && curRes.keys[key].episodes >= 10 && v.vsB1 < curRes.keys[key].vsB1 - 0.05).map(([key]) => key);
    const ok = gain >= 0.005 && !worse.length;
    hist.push({ step: id, name, cfg, mean: r.mean, gain: +gain.toFixed(4), worse, accepted: ok, res: r });
    log(`${id} ${name}: 개발 평균 ${r.mean} (직전 대비 ${gain >= 0 ? '+' : ''}${gain.toFixed(4)})${worse.length ? ' · 0.05 넘게 나빠진 묶음 ' + worse.join(',') : ''} → ${ok ? '채택' : '기각'}`);
    if (ok) { cur = cfg; curRes = r; }
  }
  return { hist, final: cur };
}
module.exports = { prepare, evaluate, jointBlockCi, runSteps, choose, simPool, ensureMix, STEPS, DEV, CONFIRM, BOUND };
