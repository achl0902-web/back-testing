// 실전 M3(시간감쇠 + 계층 + 점진 혼합) — Shadow Mode(2026-12-05 승인). 표시 모델(fsim-2.1)은 그대로 두고 함께 계산해 기록한다.
// 연구용(src/fphase4.js, 사전 등록 research/forecast_phase4_prereg.md 커밋 41687b8)과 같은 것을 쓴다:
//   격자 1988-01-01부터 2거래일마다·경로 100개·60거래일 누적확률, P4.prepare(B0·B1·후보 손실·VXN 자격·시간감쇠 누적),
//   선택 P4.selectAcc(설정 { method: 'M3', b1: false }). 오늘(격자 밖)은 P4.accAtTime으로 마지막 격자 시점의 누적을 한 번 더 이어 간다.
// 오늘 확률: 오늘 5,000경로(forecastAll)의 두 구성 모델 60거래일 누적확률을 혼합 가중치로 섞고, 중앙값·범위는 섞은 누적확률에서 다시 구한다
//   (날짜를 가중 평균하지 않는다). 복귀 병목도 구성 모델마다 조건 완화 효과를 계산해 같은 가중치로 섞는다.
const F = require('./forecast.js'), X = require('./fsim.js'), G = require('./fselect.js'), P4 = require('./fphase4.js');
const H = X.H, CK = X.CK, MODEL = 'fsim-3.0-m3', CFG = { method: 'M3', b1: false }, GRID = { from: '1988-01-01', step: 2 };
const KEYS = ['votes', 'ma20', 'calm', 'infl'];

// 섞은 60거래일 누적확률 → 분위수. summarizeFlips와 같은 정의(누적확률이 처음 f 이상이 되는 거래일, 없으면 H+1).
// summarizeFlips는 개수 ≥ ceil(f·N − 1e-9)로 보므로 확률로는 f − 1e-9/N 이상. 가중치 1이면 구성 모델의 분위수와 정확히 같다
function quant(cdf60, f, N) { for (let h = 1; h <= H; h++) if (cdf60[h - 1] >= f - 1e-9 / N) return h; return H + 1; }
// 구성 모델 결과(summarizeFlips, full 포함) 둘과 가중치 w(a 쪽) → 혼합 결과(summarizeFlips와 같은 필드 + 구성)
function mixFlips(ra, rb, w, N) {
  if (!ra.full || !rb.full) throw new Error('mixFlips: full(60거래일 누적) 필요');
  const cdf60 = new Float64Array(H); for (let h = 0; h < H; h++) cdf60[h] = w * ra.full[h] / N + (1 - w) * rb.full[h] / N;
  const cdf = CK.map(h => cdf60[h - 1]), cnt = CK.map((_, q) => w * ra.cnt[q] + (1 - w) * rb.cnt[q]);
  return { p: quant(cdf60, 0.5, N), q1: quant(cdf60, 0.25, N), q3: quant(cdf60, 0.75, N), pr: cdf[cdf.length - 1], cdf, cnt, n: N, cdf60,
    // 몬테카를로 표준오차 상한: 두 모델은 같은 난수를 쓰므로 독립이 아니다. sd(wA + (1−w)B) ≤ w·sd(A) + (1−w)·sd(B)
    mcse: cdf.map((_, q) => w * Math.sqrt(ra.cdf[q] * (1 - ra.cdf[q]) / N) + (1 - w) * Math.sqrt(rb.cdf[q] * (1 - rb.cdf[q]) / N)) };
}
// 병목 혼합: 같은 혼합 중앙값을 넘겨 계산한 구성 모델 병목 둘(reentryBottleneck)을 같은 가중치로. 개수 단위(n 중 몇 개)를 유지한다
function mixBottleneck(ba, bb, w) {
  if (!ba || !bb) return null;
  const row = (x, y) => { if (!x || !y) return null; if (x.h !== y.h || x.n !== y.n) throw new Error('mixBottleneck: 기간·경로 수 불일치');
    const gain = Object.fromEntries(KEYS.map(k => [k, w * x.gain[k] + (1 - w) * y.gain[k]])), max = Math.max(...Object.values(gain));
    return { h: x.h, n: x.n, count: w * x.count + (1 - w) * y.count, gain, leaders: max > 1e-9 ? KEYS.filter(k => gain[k] >= max - 1e-9) : [] }; };
  return { method: ba.method, before: row(ba.before, bb.before), horizons: ba.horizons.map((x, i) => row(x, bb.horizons[i])) };
}
// 병목 계산 기준(basis): 구성 모델·가중치·조건별 확률 증가분·원래(조건 완화 전) 복귀 확률. 표시 모델이 단일 모델이어도 같은 모양
function basisOf(model, method, comps, bn) {
  const pr = r => ({ h: r.h, p0: r.count / r.n, gain: Object.fromEntries(KEYS.map(k => [k, r.gain[k] / r.n])) });
  return { model, method, components: comps.map(c => ({ cand: c.cand, label: labelOf(c.cand), w: c.w, horizons: c.bn.horizons.map(pr), before: c.bn.before ? pr(c.bn.before) : null })),
    horizons: bn.horizons.map(pr), before: bn.before ? pr(bn.before) : null };
}
const labelOf = c => c.split(':').map(x => X.LABEL[x] || x).join(' + ');

// 오늘 시점 t의 항목별 M3 선택(시작 상태 = 오늘 종가 신호까지 처리한 상태)
function selectToday(S, g, PS, t) {
  const vok = isFinite(S.vxn[t]), out = {};
  for (const [k] of F.ITEMS) { const st = S.A[k][t], key = k + ':' + st; out[k] = Object.assign({ key, start: st, vok }, P4.selectAtTime(PS, g, key, t, vok, CFG)); }
  return out;
}

// ---------- 검증(실제 표시할 M3 예측의 성적, 2단계 verify와 같은 형식) ----------
// 격자 시점마다 연구용 select()(= 실전과 같은 selectAcc)로 고른 혼합 예측을 B0·B1과 RPS로 비교, 사건·120거래일 블록 부트스트랩.
// 같은 표본에서 현재 규칙(fsim-2.1, 5년 창)의 성적도 함께 낸다(vsBase). 2010년 이후는 M3의 개발 구간이므로 확인 구간(1995~2009, 잠금) 결과를 따로 붙인다
function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function boot(rows, key, lm, lb, REPS) {
  const grp = new Map(); for (const r of rows) { const g0 = r[key]; if (!grp.has(g0)) grp.set(g0, [0, 0]); const x = grp.get(g0); x[0] += r[lm]; x[1] += r[lb]; }
  const gs = Array.from(grp.values()), rnd = rng(12345), out = [];
  for (let b = 0; b < REPS; b++) { let m = 0, base = 0; for (let i = 0; i < gs.length; i++) { const x = gs[Math.floor(rnd() * gs.length)]; m += x[0]; base += x[1]; } out.push(1 - m / base); }
  out.sort((a, b) => a - b); return { groups: gs.length, lo: +out[Math.floor(0.025 * REPS)].toFixed(3), hi: +out[Math.floor(0.975 * REPS)].toFixed(3) };
}
function verify(S, g, PS, opt = {}) {
  const REPS = opt.reps || 2000, FROM = F.DAY(opt.from || '2010-01-01'), day = S.D.day, q20 = CK.indexOf(20), res = { method: 'phase2-v1', model: MODEL, reps: REPS, from: opt.from || '2010-01-01', grid: GRID, items: {} };
  let conf = null; try { conf = require('../research/data/forecast_phase4_confirm.json'); } catch (e) { }
  for (const key in PS.KS) {
    const K = PS.KS[key], out = [], rel = Array.from({ length: 10 }, () => ({ p: 0, y: 0, n: 0 }));
    for (let r = 0; r < K.n; r++) { const j = K.rows[r], t = g.ts[j]; if (day[t] < FROM || !G.elapsed(g, j)) continue;
      const s = P4.select(PS, key, r, CFG), sb = P4.select(PS, key, r, P4.BASE), a = K.A[j];
      const ca = K.cdfOf(s.a, r), cb = K.cdfOf(s.b, r), m = new Float64Array(H); for (let h = 0; h < H; h++) m[h] = s.w * ca[h] + (1 - s.w) * cb[h];
      const [rm, bm] = K.loss(m, a), lb = P4.lossOf(K, r, sb), p = quant(m, 0.5, g.nmc);
      const p20 = m[19], y20 = a <= 20 ? 1 : 0, rb = rel[Math.min(9, Math.floor(p20 * 10))]; rb.p += p20; rb.y += y20; rb.n++;
      out.push({ ep: K.ep[r], blk: K.blk[r], fb: s.fb, w: s.w, rm, bm, rb: lb.rps, r0: K.L.B0.rps[r], r1: K.L.B1.rps[r], b0: K.L.B0.b5[r], b1: K.L.B1.b5[r], ae: Math.abs(a - p) }); }
    if (!out.length) continue;
    const sum = f => out.reduce((s, x) => s + x[f], 0), sk = (lm, lb) => +(1 - sum(lm) / sum(lb)).toFixed(3), cv = conf && conf.res && conf.res.keys[key];
    res.items[key] = { label: K.label, n: out.length, fallbackN: out.filter(x => x.fb).length, wMean: +(sum('w') / out.length).toFixed(3),
      rps: { vsB0: sk('rm', 'r0'), vsB1: sk('rm', 'r1'), B1vsB0: sk('r1', 'r0'), ciB0: { episode: boot(out, 'ep', 'rm', 'r0', REPS), block: boot(out, 'blk', 'rm', 'r0', REPS) },
        ciB1: { episode: boot(out, 'ep', 'rm', 'r1', REPS), block: boot(out, 'blk', 'rm', 'r1', REPS) } },
      brier5: { vsB0: sk('bm', 'b0'), vsB1: sk('bm', 'b1') },
      base: { model: 'fsim-2.1', rule: '같은 1988 격자·같은 표본에서 현재 선택 규칙(5년 창, VXN 자격)', vsB1: sk('rb', 'r1'), vsB0: sk('rb', 'r0') },
      skill: +(1 - sum('bm') / sum('b0')).toFixed(2), mae: +(sum('ae') / out.length).toFixed(1),
      rel: rel.map((x, b) => ({ lo: b / 10, hi: (b + 1) / 10, n: x.n, pred: x.n ? +(x.p / x.n).toFixed(3) : null, obs: x.n ? +(x.y / x.n).toFixed(3) : null })),
      confirm: cv ? { period: '1995-01-01~2009-12-31', vsB1: cv.vsB1, baseVsB1: cv.baseVsB1, n: cv.n, episodes: cv.episodes, source: 'research/data/forecast_phase4_confirm.json' } : null };
  }
  return res;
}

// 병목 유효성 요약(4단계 연구 결과, 연구를 다시 돌릴 때만 바뀜). 판정·지표는 그 파일 그대로
function validity() {
  let r; try { r = require('../research/data/forecast_phase4_bottleneck.json'); } catch (e) { return null; }
  const A = r.sets && r.sets.A && r.sets.A.all; if (!A) return null;
  return { label: r.verdict.label, source: 'research/data/forecast_phase4_bottleneck.json', asOf: new Date(Date.parse(r.ranAt) + 9 * 3600e3).toISOString().slice(0, 10),
    lastGate: { hit: A.lastGate.hit, base: A.lastGate.baseHit }, top1: { hit: A.top1.hit, base: A.top1.baseHit }, calibSkill: A.calib.skill, episodes: A.episodes,
    // 아래는 2026-12-05 추가: 검증에 쓴 실제 경로 수(시점마다 2,000개)와 검증 대상 모델·구간
    nmc: r.nmc, evaluatedModel: 'fsim-2.1', points: A.n, from: '1995-01-01', method: r.method };
}
module.exports = { MODEL, CFG, GRID, quant, mixFlips, mixBottleneck, basisOf, labelOf, selectToday, verify, validity, KEYS };
