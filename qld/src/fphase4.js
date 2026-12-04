// 앞날 예측 4단계: 선택 방법(시간감쇠·계층·점진 혼합·표본 부족 시 B1) 비교. 규칙은 research/forecast_phase4_prereg.md(커밋 41687b8)에 고정.
// 이 파일은 그 문서를 그대로 구현한다. 실전 예측(fsim-2.1)은 바꾸지 않는다.
const E = require('./engine.js'), F = require('./forecast.js'), X = require('./fsim.js'), G = require('./fselect.js'), P3 = require('./fphase3.js');
const H = X.H, TAU = 1260, NEFF = 30, KAPPA = 60, MINP = 60, WIN = G.WIN;
const BOUND = '2010-01-01', CONF = ['1995-01-01', '2009-12-31'];
const VXNSIG = new Set(['V6', 'V8', 'V10', 'D']);
const needsVXN = c => { if (c === 'B0' || c === 'B1') return false; const s = X.PRICE.find(x => x[0] === c.split(':')[0]); return !!s && VXNSIG.has(s[2]); };
const DEFNV = { vol: 'mc-H', crash: 'mc-H', trend: 'mc-H', expand: 'mc-H', infl: 'mc', regime: 'mc-H:mc' };
const defAt = (k, vok) => (vok || !needsVXN(G.MDEF[k])) ? G.MDEF[k] : DEFNV[k];
const AXES = ['vol', 'crash', 'trend', 'expand'];

// ---------- 준비: 3단계 준비(B0·B1·후보 손실) + VXN 자격 + 5년 창 접두합(자격 표본만) + 시간감쇠 누적(모든 격자 시점) ----------
function prepare(S, g) {
  const KS = P3.prepare(S, g), nG = g.ts.length, vokG = Uint8Array.from(g.ts, t => isFinite(S.vxn[t]) ? 1 : 0);
  for (const key in KS) {
    const K = KS[key]; K.cands = G.MCANDS[K.k].slice(); K.vok = Uint8Array.from(K.rows, j => vokG[j]);
    const all = K.cands.concat(['B0', 'B1']);
    // 5년 창(실전 방식)용: 자격 표본(vok)만의 접두합과 개수
    K.PSV = {}; for (const c of all) { const a = new Float64Array(K.n + 1); for (let r = 0; r < K.n; r++) a[r + 1] = a[r] + (K.vok[r] ? K.L[c].b5[r] : 0); K.PSV[c] = a; }
    K.cntV = new Int32Array(K.n + 1); for (let r = 0; r < K.n; r++) K.cntV[r + 1] = K.cntV[r] + K.vok[r];
    // 시간감쇠 누적(격자 시점 i마다): 결과가 다 나온 표본(t_q + H < t_i), 가중치 exp(−(t_i − t_q)/TAU). all = 전체, v = VXN 자격 표본만
    const acc = { swA: new Float64Array(nG), s2A: new Float64Array(nG), swV: new Float64Array(nG), s2V: new Float64Array(nG), SA: {}, SV: {}, spA: new Int32Array(nG), spV: new Int32Array(nG), sp5: new Int32Array(nG) };
    for (const c of all) { acc.SA[c] = new Float64Array(nG); acc.SV[c] = new Float64Array(nG); }
    let q = 0, swA = 0, s2A = 0, swV = 0, s2V = 0; const SA = Object.fromEntries(all.map(c => [c, 0])), SV = Object.fromEntries(all.map(c => [c, 0]));
    const spA = new Set(), spV = new Set(), recent = [];
    for (let i = 0; i < nG; i++) {
      const t = g.ts[i];
      if (i > 0) { const d = Math.exp(-(t - g.ts[i - 1]) / TAU), d2 = d * d; swA *= d; s2A *= d2; swV *= d; s2V *= d2; for (const c of all) { SA[c] *= d; SV[c] *= d; } }
      while (q < K.n && g.ts[K.rows[q]] + H < t) {
        const w = Math.exp(-(t - g.ts[K.rows[q]]) / TAU); swA += w; s2A += w * w; for (const c of all) SA[c] += w * K.L[c].b5[q]; spA.add(K.ep[q]);
        if (K.vok[q]) { swV += w; s2V += w * w; for (const c of all) SV[c] += w * K.L[c].b5[q]; spV.add(K.ep[q]); }
        recent.push(q); q++;
      }
      while (recent.length && g.ts[K.rows[recent[0]]] < t - WIN) recent.shift();
      acc.swA[i] = swA; acc.s2A[i] = s2A; acc.swV[i] = swV; acc.s2V[i] = s2V; acc.spA[i] = spA.size; acc.spV[i] = spV.size; acc.sp5[i] = new Set(recent.map(x => K.ep[x])).size;
      for (const c of all) { acc.SA[c][i] = SA[c]; acc.SV[c][i] = SV[c]; }
    }
    K.acc = acc;
  }
  return { KS, vokG };
}
const neffOf = (sw, s2) => s2 > 0 ? sw * sw / s2 : 0;
function accAt(K, i, vok) { const a = K.acc; return vok ? { sw: a.swV[i], s2: a.s2V[i], S: c => a.SV[c][i], sp: a.spV[i] } : { sw: a.swA[i], s2: a.s2A[i], S: c => a.SA[c][i], sp: a.spA[i] }; }
// 격자 밖 시점 t(실전 오늘)의 시간감쇠 누적: t보다 앞선 마지막 격자 시점의 누적에서 prepare()의 반복 한 번을 그대로 이어 간다.
// t가 격자 시점 g.ts[i]이면 accAt(K, i)와 비트 단위로 같다(같은 연산을 같은 순서로). 사건 수(sp)는 직접 센다(선택에는 안 씀)
function accAtTime(K, g, t, vok) {
  const a = K.acc, all = K.cands.concat(['B0', 'B1']);
  let iL = -1; { let lo = 0, hi = g.ts.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (g.ts[m] < t) { iL = m; lo = m + 1; } else hi = m - 1; } }
  let sw = 0, s2 = 0; const S = Object.fromEntries(all.map(c => [c, 0]));
  let q = 0;
  if (iL >= 0) { const tL = g.ts[iL], d = Math.exp(-(t - tL) / TAU), d2 = d * d;
    sw = (vok ? a.swV : a.swA)[iL] * d; s2 = (vok ? a.s2V : a.s2A)[iL] * d2; for (const c of all) S[c] = (vok ? a.SV : a.SA)[c][iL] * d;
    while (q < K.n && g.ts[K.rows[q]] + H < tL) q++; }
  for (; q < K.n && g.ts[K.rows[q]] + H < t; q++) { if (vok && !K.vok[q]) continue;
    const w = Math.exp(-(t - g.ts[K.rows[q]]) / TAU); sw += w; s2 += w * w; for (const c of all) S[c] += w * K.L[c].b5[q]; }
  const sp = new Set(); for (let r = 0; r < K.n && g.ts[K.rows[r]] + H < t; r++) if (!vok || K.vok[r]) sp.add(K.ep[r]);
  return { sw, s2, S: c => S[c], sp: sp.size };
}
// 실전 오늘(격자 밖 시점 t)의 선택: 연구용 select()와 같은 selectAcc()를 같은 설정으로 부른다
const selectAtTime = (PS, g, key, t, vok, cfg) => selectAcc(PS, key, vok, cfg, Km => accAtTime(Km, g, t, vok));
const poolAt = (K, vok) => vok ? K.cands : K.cands.filter(c => !needsVXN(c));

// ---------- 선택 ----------
// 반환: { kind: 'cand'|'mix', cand | (a, b, w), fb: 기본 모델/대체 사용 여부, neff, sp }
function select(PS, key, r, cfg) {
  const { KS, vokG } = PS, K = KS[key], i = K.rows[r], vok = !!vokG[i], pool = poolAt(K, vok), fbC = cfg.b1 ? 'B1' : defAt(K.k, vok);
  if (cfg.method === 'base') {                                                  // 실전(fsim-2.1): 5년 창, 60건, 자격 표본만
    const lo = K.lo[r], hi = K.hi[r], n = vok ? K.cntV[hi] - K.cntV[lo] : hi - lo;
    if (n < MINP) return { kind: 'cand', cand: fbC, fb: true, neff: n, sp: null };
    let best = null; for (const c of pool) { const v = vok ? K.PSV[c][hi] - K.PSV[c][lo] : K.PS[c].b5[hi] - K.PS[c].b5[lo]; if (!best || v < best.v - 1e-12) best = { c, v }; }
    return { kind: 'cand', cand: best.c, fb: false, neff: n, sp: null };
  }
  return selectAcc(PS, key, vok, cfg, Km => accAt(Km, i, vok));
}
// M1·M2·M3 선택 본체. acc(K) = 그 시점의 시간감쇠 누적(격자 시점은 accAt, 실전 오늘은 accAtTime). 연구와 실전이 같은 함수를 쓴다(2026-12-05 분리)
function selectAcc(PS, key, vok, cfg, acc) {
  const { KS } = PS, K = KS[key], pool = poolAt(K, vok), fbC = cfg.b1 ? 'B1' : defAt(K.k, vok);
  const A = acc(K), neff = neffOf(A.sw, A.s2);
  const keyBest = () => { let best = null; for (const c of pool) { const v = A.S(c); if (!best || v < best.v - 1e-12) best = { c, v }; } return best && best.c; };
  // 상위 수준: 항목(두 상태) → 계열(축 4개 × 2상태). 상대 손실 Σw·손실_c / Σw·손실_B0, n_eff 가중
  const level = members => { let tot = 0; const ms = [];
    for (const m of members) { const Km = KS[m]; if (!Km) continue; const Am = acc(Km), nm = neffOf(Am.sw, Am.s2), b0 = Am.S('B0'); if (nm > 0 && b0 > 0) { ms.push([Am, nm, b0]); tot += nm; } }
    if (tot < NEFF) return null;
    let best = null; for (const c of pool) { let v = 0; for (const [Am, nm, b0] of ms) v += (nm / tot) * Am.S(c) / b0; if (!best || v < best.v - 1e-12) best = { c, v }; }
    return best ? { cand: best.c, neff: tot, members: ms.length } : null; };
  const item = [K.k + ':1', K.k + ':0'], fam = AXES.includes(K.k) ? AXES.flatMap(a => [a + ':1', a + ':0']) : null;
  const upper = () => { const a = level(item); if (a) return Object.assign(a, { lv: 'item' }); const b = fam ? level(fam) : null; return b ? Object.assign(b, { lv: 'family' }) : null; };
  if (cfg.method === 'M1') return neff >= NEFF ? { kind: 'cand', cand: keyBest(), fb: false, neff, sp: A.sp } : { kind: 'cand', cand: fbC, fb: true, neff, sp: A.sp };
  if (cfg.method === 'M2') { if (neff >= NEFF) return { kind: 'cand', cand: keyBest(), fb: false, neff, sp: A.sp };
    const u = upper(); return u ? { kind: 'cand', cand: u.cand, fb: false, neff, sp: A.sp, up: true } : { kind: 'cand', cand: fbC, fb: true, neff, sp: A.sp }; }
  if (cfg.method === 'M3') { const w = neff / (neff + KAPPA), kb = neff > 0 ? keyBest() : null, u = upper();
    return { kind: 'mix', a: kb || fbC, b: u ? u.cand : fbC, w: kb ? w : 0, fb: !u, neff, sp: A.sp, bLevel: u ? u.lv : 'default', bNeff: u ? u.neff : 0 }; }
  throw new Error('unknown method ' + cfg.method);
}
// 선택 결과의 손실(RPS·브라이어 5점)
function lossOf(K, r, s) {
  if (s.kind === 'cand') return { rps: K.L[s.cand].rps[r], b5: K.L[s.cand].b5[r] };
  const ca = K.cdfOf(s.a, r), cb = K.cdfOf(s.b, r), m = new Float64Array(H); for (let h = 0; h < H; h++) m[h] = s.w * ca[h] + (1 - s.w) * cb[h];
  const [rps, b5] = K.loss(m, K.A[K.rows[r]]); return { rps, b5 };
}

// ---------- 평가 ----------
function inPeriod(S, g, j, period) {
  const t = g.ts[j], day = S.D.day[t], b = E.idxOfDay(S.D, F.DAY(BOUND), true);
  if (!G.elapsed(g, j)) return false;
  if (period === 'dev') return t >= b + H;
  if (period === 'confirm') return day >= F.DAY(CONF[0]) && day <= F.DAY(CONF[1]) && t + H < b;
  throw new Error(period);
}
function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
// 설정 하나(cfg)를 기준 설정(base)과 같은 표본에서 채점: P1, P2, 묶음별, 짝 부트스트랩 차이, 희귀 묶음 민감도
function evaluate(S, g, PS, cfg, base, period, opt = {}) {
  const reps = opt.reps || 5000, keys = {}, rows = {};
  for (const key in PS.KS) { const K = PS.KS[key], R = [];
    for (let r = 0; r < K.n; r++) { const j = K.rows[r]; if (!inPeriod(S, g, j, period)) continue;
      const s = select(PS, key, r, cfg), sb = select(PS, key, r, base);
      R.push({ m: lossOf(K, r, s).rps, mb: lossOf(K, r, sb).rps, b1: K.L.B1.rps[r], b0: K.L.B0.rps[r], ep: K.ep[r], blk: K.blk[r], fb: s.fb, neff: s.neff, sp: s.sp, c: s.kind === 'cand' ? s.cand : 'MIX' }); }
    if (!R.length) continue;
    const sum = f => R.reduce((a, x) => a + x[f], 0), eps = new Set(R.map(x => x.ep)).size, used = {}; for (const x of R) used[x.c] = (used[x.c] || 0) + 1;
    const nf = R.filter(x => x.neff != null).map(x => x.neff), sps = R.filter(x => x.sp != null).map(x => x.sp);
    keys[key] = { label: K.label, st: K.st, n: R.length, episodes: eps, w: Math.min(eps, 30), vsB1: 1 - sum('m') / sum('b1'), baseVsB1: 1 - sum('mb') / sum('b1'), vsB0: 1 - sum('m') / sum('b0'),
      fallbackRate: R.filter(x => x.fb).length / R.length, neffMean: nf.length ? nf.reduce((a, b) => a + b, 0) / nf.length : null, neffMin: nf.length ? Math.min(...nf) : null,
      spellsMean: sps.length ? sps.reduce((a, b) => a + b, 0) / sps.length : null, spellsMin: sps.length ? Math.min(...sps) : null, used };
    rows[key] = R;
  }
  const P2 = (ks, f) => { let s = 0, w = 0; for (const k of ks) { s += keys[k].w * keys[k][f]; w += keys[k].w; } return w ? s / w : null; };
  const all = Object.keys(keys), big = all.filter(k => keys[k].episodes >= 10);
  const res = { cfg, base, period, keys, P1: keys['regime:0'] ? keys['regime:0'].vsB1 : null, P1base: keys['regime:0'] ? keys['regime:0'].baseVsB1 : null,
    P2: P2(all, 'vsB1'), P2base: P2(all, 'baseVsB1'), P2eq: all.reduce((a, k) => a + keys[k].vsB1, 0) / all.length,
    P2big: P2(big, 'vsB1'), P2bigBase: P2(big, 'baseVsB1') };
  // P1: 사건 단위 짝 부트스트랩
  if (rows['regime:0']) { const gm = new Map(); for (const x of rows['regime:0']) { if (!gm.has(x.ep)) gm.set(x.ep, [0, 0, 0]); const v = gm.get(x.ep); v[0] += x.m; v[1] += x.mb; v[2] += x.b1; }
    const gs = Array.from(gm.values()), rnd = rng(11), a = [], d = [];
    for (let b = 0; b < reps; b++) { let m = 0, mb = 0, b1 = 0; for (let i = 0; i < gs.length; i++) { const v = gs[Math.floor(rnd() * gs.length)]; m += v[0]; mb += v[1]; b1 += v[2]; } a.push(1 - m / b1); d.push((1 - m / b1) - (1 - mb / b1)); }
    res.P1ci = ci(a); res.P1diffCi = ci(d); res.P1episodes = gs.length; }
  // P2: 공동 120거래일 블록(기본: 뽑히지 않은 묶음은 빼고 가중치 재조정), 층화(묶음별 따로), 사건 10개 이상만
  const blk = {}; for (const k of all) { const mp = new Map(); for (const x of rows[k]) { if (!mp.has(x.blk)) mp.set(x.blk, [0, 0, 0]); const v = mp.get(x.blk); v[0] += x.m; v[1] += x.mb; v[2] += x.b1; } blk[k] = mp; }
  const joint = ks => { const ids = Array.from(new Set(ks.flatMap(k => Array.from(blk[k].keys())))), rnd = rng(22), a = [], d = [];
    for (let b = 0; b < reps; b++) { const cnt = new Map(); for (let i = 0; i < ids.length; i++) { const id = ids[Math.floor(rnd() * ids.length)]; cnt.set(id, (cnt.get(id) || 0) + 1); }
      let s = 0, sb = 0, w = 0; for (const k of ks) { let m = 0, mb = 0, b1 = 0; for (const [id, c] of cnt) { const v = blk[k].get(id); if (v) { m += c * v[0]; mb += c * v[1]; b1 += c * v[2]; } }
        if (b1 > 0) { s += keys[k].w * (1 - m / b1); sb += keys[k].w * (1 - mb / b1); w += keys[k].w; } }
      if (w > 0) { a.push(s / w); d.push((s - sb) / w); } }
    return { ci: ci(a), diff: ci(d) }; };
  const strat = ks => { const rnd = rng(33), a = [], d = [];
    for (let b = 0; b < reps; b++) { let s = 0, sb = 0, w = 0; for (const k of ks) { const ids = Array.from(blk[k].keys()); let m = 0, mb = 0, b1 = 0;
        for (let i = 0; i < ids.length; i++) { const v = blk[k].get(ids[Math.floor(rnd() * ids.length)]); m += v[0]; mb += v[1]; b1 += v[2]; }
        if (b1 > 0) { s += keys[k].w * (1 - m / b1); sb += keys[k].w * (1 - mb / b1); w += keys[k].w; } }
      a.push(s / w); d.push((s - sb) / w); }
    return { ci: ci(a), diff: ci(d) }; };
  const j = joint(all), st = strat(all), jb = big.length ? joint(big) : null;
  res.P2ci = j.ci; res.P2diffCi = j.diff; res.P2stratCi = st.ci; res.P2stratDiffCi = st.diff; res.P2bigCi = jb && jb.ci; res.P2bigDiffCi = jb && jb.diff;
  for (const k in keys) for (const f of ['vsB1', 'baseVsB1', 'vsB0', 'fallbackRate', 'neffMean', 'spellsMean']) if (keys[k][f] != null) keys[k][f] = +keys[k][f].toFixed(4);
  for (const f of ['P1', 'P1base', 'P2', 'P2base', 'P2eq', 'P2big', 'P2bigBase']) if (res[f] != null) res[f] = +res[f].toFixed(4);
  return res;
}
const ci = a => { const s = a.slice().sort((x, y) => x - y); return [+s[Math.floor(0.025 * s.length)].toFixed(4), +s[Math.floor(0.975 * s.length)].toFixed(4)]; };

// ---------- 개발 단계(사전 등록 6절) ----------
const BASE = { method: 'base', b1: false };
const STEPS = [['M1', { method: 'M1', b1: false }, 'M1 시간감쇠 가중'], ['M2', { method: 'M2', b1: false }, 'M2 계층적 선택'], ['M3', { method: 'M3', b1: false }, 'M3 점진적 혼합'], ['M4', null, 'M4 표본 부족 시 B1']];
function runDev(S, g, PS, opt = {}) {
  const log = opt.log || (() => {}); let cur = BASE, curRes = evaluate(S, g, PS, BASE, BASE, 'dev', opt); const hist = [{ step: 'base', name: '현재(fsim-2.1, 자격 규칙)', accepted: true, res: curRes }];
  log(`base: P1 ${curRes.P1} P2 ${curRes.P2}`);
  for (const [id, cfg0, name] of STEPS) {
    const cfg = cfg0 || Object.assign({}, cur, { b1: true }), r = evaluate(S, g, PS, cfg, cur, 'dev', opt);
    const gain = r.P2 - r.P2base, p1drop = r.P1 - r.P1base;
    const worse = Object.entries(r.keys).filter(([, v]) => v.episodes >= 10 && v.vsB1 < v.baseVsB1 - 0.05).map(([k]) => k);
    const ok = gain >= 0.005 && p1drop >= -0.02 && !worse.length;
    hist.push({ step: id, name, cfg, accepted: ok, gain: +gain.toFixed(4), p1diff: +p1drop.toFixed(4), worse, res: r });
    log(`${id} ${name}: P2 ${r.P2} (직전 ${r.P2base}, ${gain >= 0 ? '+' : ''}${gain.toFixed(4)}) · P1 ${r.P1} (직전 ${r.P1base}) ${worse.length ? '· 악화 ' + worse.join(',') : ''} → ${ok ? '채택' : '기각'}`);
    if (ok) { cur = cfg; curRes = r; }
  }
  return { hist, final: cur };
}
module.exports = { selectAcc, accAt, accAtTime, selectAtTime, neffOf, AXES, prepare, select, lossOf, evaluate, runDev, BASE, STEPS, needsVXN, defAt, inPeriod, BOUND, CONF, TAU, NEFF, KAPPA };
