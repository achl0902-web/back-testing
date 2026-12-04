// 앞날 예측 검증(2단계 방법, 2026-12-04 사전 고정): 실전과 같은 워크포워드 선택 예측을 기후값(B0)·강화 기준(B1, kNN)과
// RPS·브라이어 5점으로 비교하고, 사건·120거래일 블록 단위 짝 부트스트랩으로 개선율 95% 신뢰구간을 낸다.
// 쓰는 곳: scripts/forecast_daily.js(매일, 반복 2,000번), scripts/forecast_phase2.js(연구용 전체 출력, 반복 5,000번 + PPI 개정 점검)
// 격자는 buildGrid(..., { full: true })로 만들어야 한다(60거래일 전체 누적확률).
const E = require('./engine.js'), F = require('./forecast.js'), X = require('./fsim.js'), G = require('./fselect.js');
const H = X.H, KNN = 50, M = 10;
function makeFeats(S) {
  const D = S.D, day = Array.from(D.day);
// ---------- 특징 ----------
const zs = F.inflZ(day, day[D.n - 1]), z2 = new Float64Array(D.n);
for (let j = 0; j < D.n; j++) { const v = zs.map(z => isFinite(z[j]) ? z[j] : -9).sort((a, b) => b - a); z2[j] = v[1]; }
const P = Object.assign({}, E.DEFAULTS, { strategy: true, inflBlock: true });
const dur = {}; for (const [k] of F.ITEMS) { const a = S.A[k], d = new Float64Array(D.n); for (let j = 1; j < D.n; j++) d[j] = a[j] === a[j - 1] ? Math.min(d[j - 1] + 1, 500) : 0; dur[k] = d; }
function feats(k, t, st) {
  const v = D.vols, rv = D.rv[t], dv = dur[k][t];
  const ax = E.axesAt(D, P, t), votes = ax[0] + ax[1] + ax[2] + ax[3];
  switch (k) {
    case 'vol': return [dv, Math.max(v.down20[t] / P.dnHi, v.up20[t] / P.upHi) - 1, rv];
    case 'crash': return [dv, D.r10[t] - P.crash, rv];
    case 'trend': return [dv, D.rsiw[t] - P.rsiW, rv];
    case 'expand': return [dv, v.rv10[t] / D.v60[t] - P.expand, rv];
    case 'infl': return [dv, z2[t] - 1.5, rv];
    case 'regime': return st === 0 ? [dv, rv, D.px[t] / D.ma[20][t] - 1, v.rv10[t] / D.v60[t], z2[t] - 1.5, votes] : [dv, rv, votes, (isFinite(D.ms[t]) ? D.ms[t] : 0) - 0.5];
  }
}
  return feats;
}
function verify(S, g, opt = {}) {
  const REPS = opt.reps || 5000, FROM = F.DAY(opt.from || '2010-01-01'), D = S.D, day = Array.from(D.day), log = opt.log || (() => {});
// ---------- 특징 ----------
const zs = F.inflZ(day, day[D.n - 1]), z2 = new Float64Array(D.n);
for (let j = 0; j < D.n; j++) { const v = zs.map(z => isFinite(z[j]) ? z[j] : -9).sort((a, b) => b - a); z2[j] = v[1]; }
const P = Object.assign({}, E.DEFAULTS, { strategy: true, inflBlock: true });
const dur = {}; for (const [k] of F.ITEMS) { const a = S.A[k], d = new Float64Array(D.n); for (let j = 1; j < D.n; j++) d[j] = a[j] === a[j - 1] ? Math.min(d[j - 1] + 1, 500) : 0; dur[k] = d; }
function feats(k, t, st) {
  const v = D.vols, rv = D.rv[t], dv = dur[k][t];
  const ax = E.axesAt(D, P, t), votes = ax[0] + ax[1] + ax[2] + ax[3];
  switch (k) {
    case 'vol': return [dv, Math.max(v.down20[t] / P.dnHi, v.up20[t] / P.upHi) - 1, rv];
    case 'crash': return [dv, D.r10[t] - P.crash, rv];
    case 'trend': return [dv, D.rsiw[t] - P.rsiW, rv];
    case 'expand': return [dv, v.rv10[t] / D.v60[t] - P.expand, rv];
    case 'infl': return [dv, z2[t] - 1.5, rv];
    case 'regime': return st === 0 ? [dv, rv, D.px[t] / D.ma[20][t] - 1, v.rv10[t] / D.v60[t], z2[t] - 1.5, votes] : [dv, rv, votes, (isFinite(D.ms[t]) ? D.ms[t] : 0) - 0.5];
  }
}
// 사건(같은 상태가 이어진 구간) 번호
const spell = {}; for (const [k] of F.ITEMS) { const a = S.A[k], s = new Int32Array(D.n); for (let j = 1; j < D.n; j++) s[j] = s[j - 1] + (a[j] !== a[j - 1] ? 1 : 0); spell[k] = s; }

const rps = (Fh, a) => { let s = 0; for (let h = 1; h <= H; h++) s += (Fh(h) - (a <= h ? 1 : 0)) ** 2; return s / H; };
const br5 = (Fh, a) => X.CK.reduce((s, h) => s + (Fh(h) - (a <= h ? 1 : 0)) ** 2, 0) / X.CK.length;
function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function boot(rows, key, lm, lb) {
  const grp = new Map(); for (const r of rows) { const g0 = r[key]; if (!grp.has(g0)) grp.set(g0, [0, 0]); const x = grp.get(g0); x[0] += r[lm]; x[1] += r[lb]; }
  const gs = Array.from(grp.values()), rnd = rng(12345), out = [];
  for (let b = 0; b < REPS; b++) { let m = 0, base = 0; for (let i = 0; i < gs.length; i++) { const x = gs[Math.floor(rnd() * gs.length)]; m += x[0]; base += x[1]; } out.push(1 - m / base); }
  out.sort((a, b) => a - b); return { groups: gs.length, lo: +out[Math.floor(0.025 * REPS)].toFixed(3), hi: +out[Math.floor(0.975 * REPS)].toFixed(3) };
}

const result = { method: 'phase2-v1', knn: KNN, shrink: M, reps: REPS, from: opt.from || '2010-01-01', items: {} };
// 채점 묶음: 보유 중 복귀·이탈은 기술적 이탈(예측 대상과 같은 사건)로 채점하고, 매크로 포함 실제 전환은 'regime:1:actual'로 따로 낸다
const VARS = []; for (const [k, label] of F.ITEMS) for (const st of [1, 0]) {
  const As = G.tgt(g, k, st); VARS.push([k, label, st, As, As, k + ':' + st]);
  if (k === 'regime' && st === 1) VARS.push([k, label, st, As, g.A[k], 'regime:1:actual']);
}
if (opt.keepRows) result.rows = {};
for (const [k, label, st, AS, AC, key] of VARS) {
  // AS: 모델 선택에 쓰는 정답(실전과 같게), AC: 이 묶음의 채점·기준 정답
  const rows = []; for (let j = 0; j < g.ts.length; j++) if (g.N[k][j] === st && AS[j] > 0 && AC[j] > 0) rows.push(j);
  const out = [];
  for (const i of rows) {
    const t = g.ts[i]; if (day[t] < FROM || !G.elapsed(g, i)) continue;     // 60거래일이 모두 지난 예측만
    const past = []; for (const j of rows) { const tj = g.ts[j]; if (tj < t - G.WIN) continue; if (tj + H >= t) break; past.push(j); }
    // 실전과 같은 선택
    let sel; if (past.length < G.MINP || !G.MCANDS) sel = G.MDEF[k];
    else { let best = null; for (const c of G.MCANDS[k]) { let b = 0; for (const j of past) X.CK.forEach((h, q) => { b += (g.C[k][c][q][j] - (AS[j] <= h ? 1 : 0)) ** 2; }); if (!best || b < best.b - 1e-12) best = { c, b }; } sel = best.c; }
    const CFm = g.CF[k][sel], Fm = h => CFm[i * H + h - 1] / g.nmc;
    // B0
    const hit0 = new Float64Array(H + 1); for (const j of past) { const a = AC[j]; if (a <= H) hit0[a]++; } for (let h = 1; h <= H; h++) hit0[h] += hit0[h - 1];
    const F0 = h => (hit0[h] + 0.5) / (past.length + 1);
    // B1 kNN
    const f = feats(k, t, st), pf = past.map(j => feats(k, g.ts[j], st)), sd = f.map((_, q) => { const v = pf.map(x => x[q]).filter(isFinite); if (v.length < 2) return 1; const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) || 1; });
    const dist = pf.map((x, n) => [x.reduce((s, v, q) => s + (((isFinite(v) ? v : 0) - (isFinite(f[q]) ? f[q] : 0)) / sd[q]) ** 2, 0), past[n]]).sort((a, b) => a[0] - b[0]).slice(0, KNN);
    const hit1 = new Float64Array(H + 1); for (const [, j] of dist) { const a = AC[j]; if (a <= H) hit1[a]++; } for (let h = 1; h <= H; h++) hit1[h] += hit1[h - 1];
    const F1 = h => (hit1[h] + M * F0(h)) / (dist.length + M);
    const a = AC[i];
    out.push({ i, sel, t, a, ep: spell[k][t], blk: Math.floor(t / 120), fb: past.length < G.MINP, rm: rps(Fm, a), r0: rps(F0, a), r1: rps(F1, a), bm: br5(Fm, a), b0: br5(F0, a), b1: br5(F1, a) });
  }
  if (!out.length) continue;
  const sk = (lm, lb) => +(1 - out.reduce((s, r) => s + r[lm], 0) / out.reduce((s, r) => s + r[lb], 0)).toFixed(3);
  const name = k === 'regime' ? (st ? (key.endsWith('actual') ? '보유→실제 이탈' : '보유→기술적 이탈') : '이탈→복귀') : (st ? '켜짐→꺼짐' : '꺼짐→켜짐');
  if (opt.keepRows) result.rows[key] = out;
  const R = { label, state: name, n: out.length, fallbackN: out.filter(r => r.fb).length,
    rps: { vsB0: sk('rm', 'r0'), vsB1: sk('rm', 'r1'), B1vsB0: sk('r1', 'r0'), ciB0: { episode: boot(out, 'ep', 'rm', 'r0'), block: boot(out, 'blk', 'rm', 'r0') }, ciB1: { episode: boot(out, 'ep', 'rm', 'r1'), block: boot(out, 'blk', 'rm', 'r1') } },
    brier5: { vsB0: sk('bm', 'b0'), vsB1: sk('bm', 'b1'), ciB1: { episode: boot(out, 'ep', 'bm', 'b1'), block: boot(out, 'blk', 'bm', 'b1') } } };
  result.items[key] = R;
  const ci = c => `[${c.lo}, ${c.hi}] (${c.groups}개)`;
  log(`${label.padEnd(7)} ${name.padEnd(9)} n=${String(R.n).padStart(4)}(기본 ${R.fallbackN})  RPS 개선율 B0 대비 ${R.rps.vsB0} 사건CI ${ci(R.rps.ciB0.episode)} 블록CI ${ci(R.rps.ciB0.block)} | B1 대비 ${R.rps.vsB1} 사건CI ${ci(R.rps.ciB1.episode)} 블록CI ${ci(R.rps.ciB1.block)} | B1의 B0 대비 ${R.rps.B1vsB0}`);
}

  return result;
}
module.exports = { verify, makeFeats, KNN, M };
