// 축별 앞날 예측 v2: 후보 모델마다 나스닥100·인플레 입력의 앞날 경로를 만들고(결정 경로 1개 또는 몬테카를로 N개),
// 엔진과 같은 판정으로 각 항목이 처음 바뀌는 날의 분포를 낸다. 어떤 모델을 쓸지는 scripts/forecast_daily.js가
// 항목마다 "그날 이전에 채점이 끝난 예측" 성적으로 고른다(워크포워드). 판정식 일치는 src/fsim.test.js가 확인.
//
// 가격 경로 후보(하루 수익률 = mu + sigma_h × 충격):
//   sigma  H   : 지난 252거래일(결정 경로는 |등락| 중앙값, 몬테카를로는 표준편차)
//          V6/V8/V10 : 나스닥100 내재 변동성 VXN(하루 늦게 반영) ÷ √252 × 0.6 / 0.8 / 1.0
//          D   : 지금 20일 실현 변동성에서 VXN×0.7로 반감기 20거래일에 걸쳐 수렴
//   충격   alt : +1, −1 번갈아(결정 경로)       mc : 지난 10년 '일간 수익률 ÷ 전날 20일 변동성'에서 뽑기(두꺼운 꼬리)
//   이벤트 F   : FOMC 결정일에 sigma × 1.6 (data/macro/FOMC_DATES.csv + data/forecast_events.json의 앞날 일정)
//          C   : CPI 발표일에 sigma × 1.4 (research/data/vintage/CPIAUCSL_first.csv의 첫 발표일이 있을 때만)
// 인플레 입력 후보: flat(마지막 값 그대로, PPI 다음 발표는 전월과 같음) · mc(달러·유가 일간 변화, PPI 월간 변화를 지난 자료에서 뽑기)
//   data/forecast_events.json의 ppi 컨센서스가 있으면 그 달 PPI 변화로 쓴다(flat·mc 모두)
const fs = require('fs'), path = require('path');
const E = require('./engine.js'), F = require('./forecast.js'), K = require('../research/lib/catalog.js'), M = require('../research/lib/macro.js');
const H = F.H, ITEMS = F.ITEMS.map(x => x[0]);                 // vol crash trend expand infl regime
const P = Object.assign({}, E.DEFAULTS, { strategy: true, inflBlock: true, __merged: true });
const TAIL = 81, NMC = 100, NMC_LIVE = 5000, SQ = Math.sqrt(252),   // NMC: 과거 검증 격자, NMC_LIVE: 오늘 표시
      CK = [5, 10, 20, 40, 60];   // 확률을 내는 거래일 수

const PRICE = [
  // id, shock, sigma, mu, events
  ['alt-H', 'alt', 'H', 0.0004, ''], ['alt-V6', 'alt', 'V6', 0.0004, ''], ['alt-V8', 'alt', 'V8', 0.0004, ''], ['alt-D', 'alt', 'D', 0.0004, ''],
  ['mc-H0', 'mc', 'H', 0, ''], ['mc-H', 'mc', 'H', 0.0004, ''], ['mc-V6', 'mc', 'V6', 0.0004, ''], ['mc-V8', 'mc', 'V8', 0.0004, ''],
  ['mc-V10', 'mc', 'V10', 0.0004, ''], ['mc-D', 'mc', 'D', 0.0004, ''], ['mc-V60', 'mc', 'V6', 0, ''], ['mc-V6F', 'mc', 'V6', 0.0004, 'F'],
  ['mc-V6C', 'mc', 'V6', 0.0004, 'FC'],
];
const INFLM = ['flat', 'mc'];
// 3단계 후보(opt.extra일 때만 계산, 채택 전에는 실전 선택 대상 아님)
//   mcj : 같은 날짜의 나스닥 충격·달러·유가 일간 변화를 5거래일 묶음으로 함께 뽑음(결합 블록 부트스트랩). 인플레는 'blk' 경로와 짝
//   HAR : 하루 변동 크기를 HAR-RV(일·주·월 제곱수익률 회귀, 지난 10년 최소제곱)로 앞날까지 반복 예측
const PRICE_X = [
  ['mcj-H', 'mcj', 'H', 0.0004, ''], ['mcj-V8', 'mcj', 'V8', 0.0004, ''], ['mcj-V10', 'mcj', 'V10', 0.0004, ''], ['mcj-D', 'mcj', 'D', 0.0004, ''],
  ['mc-HAR', 'mc', 'HAR', 0.0004, ''], ['mcj-HAR', 'mcj', 'HAR', 0.0004, ''],
];
const BLK = 5;
const LABEL = { 'alt-H': '과거 변동성 결정 경로', 'alt-V6': '내재 변동성×0.6 결정 경로', 'alt-V8': '내재 변동성×0.8 결정 경로', 'alt-D': '변동성 감쇠 결정 경로',
  'mc-H0': '과거 변동성 확률(추세 0)', 'mc-H': '과거 변동성 확률', 'mc-V6': '내재 변동성×0.6 확률', 'mc-V8': '내재 변동성×0.8 확률', 'mc-V10': '내재 변동성 확률',
  'mc-D': '변동성 감쇠 확률', 'mc-V60': '내재 변동성×0.6 확률(추세 0)', 'mc-V6F': '내재 변동성×0.6 + FOMC', 'mc-V6C': '내재 변동성×0.6 + FOMC·CPI', flat: '마지막 값 유지', mc: '확률 경로',
  'mcj-H': '과거 변동성 결합 블록', 'mcj-V8': '내재 변동성×0.8 결합 블록', 'mcj-V10': '내재 변동성 결합 블록', 'mcj-D': '변동성 감쇠 결합 블록',
  'mc-HAR': 'HAR-RV 확률', 'mcj-HAR': 'HAR-RV 결합 블록', blk: '결합 블록 경로', B0: '과거 빈도', B1: '비슷한 국면 50건', MIX: '시뮬레이션·비슷한 국면 반반' };

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- 전체 자료에서 한 번 준비 ----------
function prepare(raw, opt = {}) {
  const D = E.prepData(raw); D.name = opt.name || 'FSIM';
  if (!D.ib) throw new Error('raw.ib missing');
  const n = D.n, px = D.px, ret = new Float64Array(n); for (let i = 1; i < n; i++) ret[i] = px[i] / px[i - 1] - 1;
  // 주봉 RSI 상태(엔진과 같은 주 끝 판정: 다음 거래일이 다른 주면 그날이 주 끝, 마지막 날은 달력으로)
  const wk = d => Math.floor((d + 5) / 7), wkEnd = new Uint8Array(n);
  for (let i = 0; i < n; i++) wkEnd[i] = i < n - 1 ? (wk(D.day[i + 1]) !== wk(D.day[i]) ? 1 : 0) : (wk(F.sessionsAfter(D.day[i], 1)[0]) !== wk(D.day[i]) ? 1 : 0);
  const W = { k: new Int32Array(n), u: new Float64Array(n), d: new Float64Array(n), c: new Float64Array(n) };
  { let k = -1, u = 0, d = 0, c = NaN;
    for (let i = 0; i < n; i++) {
      if (wkEnd[i] && (i < n - 1 || raw.weekDone !== false)) { k++; if (k >= 1) { const ch = px[i] - c, a = Math.max(ch, 0), b = Math.max(-ch, 0); if (k === 1) { u = a; d = b; } else { u += (a - u) / 14; d += (b - d) / 14; } } c = px[i]; }
      W.k[i] = k; W.u[i] = u; W.d[i] = d; W.c[i] = c;
    } }
  const vxn = M.series(D, 'VXNCLS', 1);
  const z = new Float64Array(n).fill(NaN); for (let i = 21; i < n; i++) { const s = D.rv[i - 1] / SQ; if (s > 0) z[i] = ret[i] / s; }
  const fomc = new Set(F.readCsv('FOMC_DATES').map(r => r[0]));
  const evf = path.join(__dirname, '..', 'data', 'forecast_events.json');
  const EV = fs.existsSync(evf) ? JSON.parse(fs.readFileSync(evf, 'utf8')) : {};
  for (const s of EV.fomc || []) fomc.add(F.DAY(s));
  const cpi = new Set(); let cpiOK = false;
  const cf = path.join(__dirname, '..', 'research', 'data', 'vintage', 'CPIAUCSL_first.csv');
  if (fs.existsSync(cf)) { for (const r of fs.readFileSync(cf, 'utf8').trim().split('\n').slice(1)) { const rs = r.split(',')[2]; if (rs) cpi.add(F.DAY(rs)); } cpiOK = cpi.size > 100; }
  for (const s of EV.cpi || []) cpi.add(F.DAY(s));
  const rs = F.regimeSeries(D, raw), A = F.actualStates(D, D.ib, rs);   // 마지막 날은 오늘 종가 신호까지 반영(rs.hold = 지금 보유)
  return { raw, D, ret, wkEnd, W, vxn, z, fomc, cpi, cpiOK, EV, rs, A };
}

// ---------- 인플레 입력: 신호일 t 기준 실제 부분과 z 창 상태 ----------
function inflBase(S, t, fut) {
  const { D } = S, days = Array.from(D.day.slice(0, t + 1)).concat(fut), cut = D.day[t], out = [];
  F.INFL.forEach(([nm, lag], q) => {
    const lv = F.levelAsOf(days, nm, lag, cut), k = q === 1 ? 252 : 126;                  // PPI 전년비(252) · 달러·유가 6개월(126)
    const rawv = new Float64Array(t + 1).fill(NaN);
    for (let i = k; i <= t; i++) if (lv[i] > 0 && lv[i - k] > 0) rawv[i] = lv[i] / lv[i - k] - 1;
    // 경로 재료: 달러·유가는 지난 756거래일 일간 로그 변화, PPI는 지난 60개 월간 변화와 다음 공개일(관측월+1의 1일 + 50일)
    let draws = [], next = [];
    if (q !== 1) { for (let i = Math.max(1, t - 755); i <= t; i++) if (lv[i] > 0 && lv[i - 1] > 0 && lv[i] !== lv[i - 1]) draws.push(Math.log(lv[i] / lv[i - 1])); }
    else {
      const obs = F.readCsv(nm).filter(o => o[0] + lag <= cut); const m = obs.slice(-61);
      for (let i = 1; i < m.length; i++) draws.push(m[i][1] / m[i - 1][1] - 1);
      if (obs.length) { let d0 = new Date(obs[obs.length - 1][0] * 864e5); for (let j = 1; j <= 3; j++) { const nx = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + j, 1) / 864e5; next.push([nx + lag, new Date(nx * 864e5).toISOString().slice(0, 7)]); } }
    }
    let s = 0, s2 = 0, c = 0; for (let i = t - 755; i <= t; i++) { const v = rawv[i]; if (i >= 0 && !isNaN(v)) { s += v; s2 += v * v; c++; } }
    out.push({ lv, k, rawv, draws, next, s, s2, c });
  });
  return out;
}
const zval = (v, s, s2, c) => { if (c < 252 || isNaN(v)) return NaN; const m = s / c, sd = Math.sqrt(Math.max(s2 / c - m * m, 1e-18) * c / (c - 1)); return Math.max(-4, Math.min(4, (v - m) / sd)); };
// 인플레 경로 하나 → 앞날 H일의 복귀 금지(ib) 0/1과 z. mode: 'flat' | 'mc'
function inflPath(S, t, fut, base, mode, rnd, cons, seq) {
  const ib = new Uint8Array(H), zs = [new Float64Array(H), new Float64Array(H), new Float64Array(H)];
  base.forEach((B, q) => {
    // Only future levels are mutable; historical levels already exist in B.lv.
    const L = new Float64Array(H), level = i => i <= t ? B.lv[i] : L[i - t - 1];
    let last = B.lv[t], lv = last, ni = 0;
    for (let h = 0; h < H; h++) {
      const d = fut[h];
      if (q !== 1) { if (mode === 'mc' && B.draws.length) lv *= Math.exp(B.draws[Math.floor(rnd() * B.draws.length)]);
        else if (mode === 'blk' && seq) { const j = seq[h]; if (B.lv[j] > 0 && B.lv[j - 1] > 0) lv *= B.lv[j] / B.lv[j - 1]; } }
      else while (ni < B.next.length && B.next[ni][0] <= d) { const mon = B.next[ni][1], cv = cons && cons[mon];
        if (cv != null) lv *= 1 + cv; else if ((mode === 'mc' || mode === 'blk') && B.draws.length) lv *= 1 + B.draws[Math.floor(rnd() * B.draws.length)]; ni++; }
      L[h] = isFinite(last) ? lv : NaN;
    }
    let { s, s2, c } = B; const rawAt = i => i <= t ? B.rawv[i] : (level(i) > 0 && level(i - B.k) > 0 ? level(i) / level(i - B.k) - 1 : NaN);
    for (let h = 0; h < H; h++) {
      const i = t + 1 + h, v = rawAt(i), o = i - 756 >= 0 ? rawAt(i - 756) : NaN;
      if (!isNaN(v)) { s += v; s2 += v * v; c++; } if (!isNaN(o)) { s -= o; s2 -= o * o; c--; }
      zs[q][h] = zval(v, s, s2, c);
    }
  });
  for (let h = 0; h < H; h++) { let k = 0; for (let q = 0; q < 3; q++) if (zs[q][h] > 1.5) k++; ib[h] = k >= 2 ? 1 : 0; }
  return { ib, zs };
}

// ---------- 가격 경로 하나 → 앞날 H일의 축 상태 ----------
// 반환: st[h] 비트(1 변동성 2 급락 4 추세 8 급팽창), ma[h](20일선 위), calm[h](10일 < 60일 변동성)
function pricePath(S, t, fut, wkF, r) {
  const { D, ret, W } = S, b = t - TAIL + 1, L = TAIL + H, X = new Float64Array(L), R = new Float64Array(L);
  for (let i = 0; i < TAIL; i++) { X[i] = D.px[b + i]; R[i] = ret[b + i]; }
  for (let h = 0; h < H; h++) { R[TAIL + h] = r[h]; X[TAIL + h] = X[TAIL + h - 1] * (1 + r[h]); }
  const e = TAIL - 1; let dn = 0, up = 0, s10 = 0, q10 = 0, s60 = 0, q60 = 0, m20 = 0;
  for (let i = e - 19; i <= e; i++) { const v = R[i]; if (v < 0) dn += v * v; else if (v > 0) up += v * v; m20 += X[i]; }
  for (let i = e - 9; i <= e; i++) { s10 += R[i]; q10 += R[i] * R[i]; }
  for (let i = e - 59; i <= e; i++) { s60 += R[i]; q60 += R[i] * R[i]; }
  let k = W.k[t], u = W.u[t], d = W.d[t], c = W.c[t];
  const st = new Uint8Array(H), ma = new Uint8Array(H), calm = new Uint8Array(H);
  for (let h = 0; h < H; h++) {
    const i = TAIL + h, v = R[i], o20 = R[i - 20], o10 = R[i - 10], o60 = R[i - 60];
    if (v < 0) dn += v * v; else if (v > 0) up += v * v; if (o20 < 0) dn -= o20 * o20; else if (o20 > 0) up -= o20 * o20;
    s10 += v - o10; q10 += v * v - o10 * o10; s60 += v - o60; q60 += v * v - o60 * o60; m20 += X[i] - X[i - 20];
    if (wkF[h]) { k++; const ch = X[i] - c, a = Math.max(ch, 0), bb = Math.max(-ch, 0); if (k === 1) { u = a; d = bb; } else { u += (a - u) / 14; d += (bb - d) / 14; } c = X[i]; }
    const d20 = Math.sqrt(Math.max(dn, 0) / 20 * 252) * Math.SQRT2, u20 = Math.sqrt(Math.max(up, 0) / 20 * 252) * Math.SQRT2;
    const rv10 = Math.sqrt(Math.max(q10 - s10 * s10 / 10, 0) / 9) * SQ, v60 = Math.sqrt(Math.max(q60 - s60 * s60 / 60, 0) / 59) * SQ;
    const rsi = k >= 14 ? (d === 0 ? 100 : 100 - 100 / (1 + u / d)) : NaN, r10 = X[i] / X[i - 10] - 1;
    st[h] = (d20 > P.dnHi || u20 > P.upHi ? 1 : 0) | (r10 < P.crash ? 2 : 0) | (rsi < P.rsiW ? 4 : 0) | (rv10 / v60 > P.expand ? 8 : 0);
    ma[h] = X[i] > m20 / 20 ? 1 : 0; calm[h] = rv10 < v60 ? 1 : 0;
  }
  return { st, ma, calm, X };
}

// HAR-RV: y = r²(i+1), x = [1, r²(i), 5일 평균 r², 22일 평균 r²], 신호일 전 2,520거래일 최소제곱. 앞날은 예측값을 이어 붙여 반복
function harPath(S, t) {
  S._har = S._har || new Map(); if (S._har.has(t)) return S._har.get(t);
  const r2 = i => S.ret[i] * S.ret[i], X = [], Y = [];
  const avg = (i, n) => { let s = 0; for (let k = i - n + 1; k <= i; k++) s += r2(k); return s / n; };
  for (let i = Math.max(23, t - 2520); i < t; i++) { X.push([1, r2(i), avg(i, 5), avg(i, 22)]); Y.push(r2(i + 1)); }
  const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], b = [0, 0, 0, 0];
  X.forEach((x, n) => { for (let a = 0; a < 4; a++) { b[a] += x[a] * Y[n]; for (let c = 0; c < 4; c++) A[a][c] += x[a] * x[c]; } });
  for (let a = 0; a < 4; a++) { let p = a; for (let r = a + 1; r < 4; r++) if (Math.abs(A[r][a]) > Math.abs(A[p][a])) p = r;
    [A[a], A[p]] = [A[p], A[a]]; [b[a], b[p]] = [b[p], b[a]];
    for (let r = 0; r < 4; r++) if (r !== a) { const f = A[r][a] / A[a][a]; for (let c = a; c < 4; c++) A[r][c] -= f * A[a][c]; b[r] -= f * b[a]; } }
  const beta = b.map((v, a) => v / A[a][a]), hist = []; for (let i = t - 21; i <= t; i++) hist.push(r2(i));
  const lr = Y.reduce((s, v) => s + v, 0) / Y.length, o = new Float64Array(H);
  for (let h = 0; h < H; h++) { const n = hist.length, d = hist[n - 1], w = hist.slice(n - 5).reduce((s, v) => s + v, 0) / 5, m = hist.slice(n - 22).reduce((s, v) => s + v, 0) / 22;
    const pr = Math.max(beta[0] + beta[1] * d + beta[2] * w + beta[3] * m, 0.04 * lr); hist.push(pr); o[h] = Math.sqrt(pr); }
  S._har.set(t, o); return o;
}
// 후보의 하루 sigma(경로 h마다)
function sigmas(S, t, spec, fut) {
  const { D, ret, vxn } = S, [, shock, sg, , ev] = spec, o = new Float64Array(H);
  let base;
  if (sg === 'H') { const a = []; for (let i = Math.max(1, t - 251); i <= t; i++) a.push(ret[i]);
    if (shock === 'alt') { const b = a.map(Math.abs).sort((x, y) => x - y); base = b[b.length >> 1]; }
    else { const m = a.reduce((x, y) => x + y, 0) / a.length; base = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); } }
  const iv = isFinite(vxn[t]) ? vxn[t] / 100 / SQ : null;
  for (let h = 0; h < H; h++) {
    let s;
    if (sg === 'H') s = base;
    else if (sg === 'HAR') s = harPath(S, t)[h];
    else if (sg === 'D') { const lr = (iv ?? D.rv[t] / SQ) * 0.7, s0 = D.rv[t] / SQ; s = lr + (s0 - lr) * Math.pow(0.5, (h + 1) / 20); }
    else s = (iv ?? D.rv[t] / SQ) * { V6: 0.6, V8: 0.8, V10: 1 }[sg];
    if (ev.includes('F') && S.fomc.has(fut[h])) s *= 1.6;
    if (ev.includes('C') && S.cpi.has(fut[h])) s *= 1.4;
    o[h] = s;
  }
  return o;
}

// Attribution on the same paths and same reentry rule: marginal probability gain if
// exactly one condition were waived. Diagnostic only, never a change to trading rules.
// The median-day explanation uses the preceding session (why not earlier).
function reentryBottleneck(paths, inflPaths, median) {
  const keys = ['votes', 'ma20', 'calm', 'infl'];
  const n = Math.max(paths.length, inflPaths.length);
  if (!n || !paths.length || !inflPaths.length || (paths.length !== 1 && inflPaths.length !== 1 && paths.length !== inflPaths.length)) return null;
  const actual = [], waived = keys.map(() => []);
  for (let p = 0; p < n; p++) {
    const pp = paths[paths.length === 1 ? 0 : p], ib = inflPaths[inflPaths.length === 1 ? 0 : p];
    let first = H + 1; const alt = keys.map(() => H + 1);
    for (let h = 0; h < H; h++) {
      const b = pp.st[h], votes = (b & 1) + (b >> 1 & 1) + (b >> 2 & 1) + (b >> 3 & 1);
      const fail = (votes > P.reMaxVotes ? 1 : 0) | (!pp.ma[h] ? 2 : 0) | (!pp.calm[h] ? 4 : 0) | (ib[h] ? 8 : 0);
      if (fail === 0 && first > H) first = h + 1;
      for (let k = 0; k < keys.length; k++) if (alt[k] > H && (fail & ~(1 << k)) === 0) alt[k] = h + 1;
      if (first <= H) break;
    }
    actual.push(first); alt.forEach((a,k) => waived[k].push(a));
  }
  const row = h => {
    const count = actual.filter(a => a <= h).length;
    const gain = Object.fromEntries(keys.map((k,i) => [k, waived[i].filter(a => a <= h).length - count]));
    const max = Math.max(...Object.values(gain));
    return { h, n, count, gain, leaders: max > 0 ? keys.filter(k => gain[k] === max) : [] };
  };
  const before = Number.isInteger(median) && median > 1 && median <= H ? row(median - 1) : null;
  return { method: 'single-gate-waiver-v1', before, horizons: CK.map(row) };
}

// 경로별 처음 바뀐 날(1..H, 안 바뀌면 H+1) → 분위수·확률. 분위수 = 누적확률이 처음 f 이상이 되는 거래일(그 안에 안 되면 H+1).
// cdf는 반올림하지 않은 비율, cnt는 그 개수(화면에서만 반올림)
function summarizeFlips(a, full) {
  const s = Float64Array.from(a).sort(), N = s.length, q = f => s[Math.max(0, Math.ceil(f * N - 1e-9) - 1)];
  const cnt = CK.map(h => { let c = 0; for (const x of s) if (x <= h) c++; else break; return c; }), cdf = cnt.map(c => c / N);
  const o = { p: q(0.5), q1: q(0.25), q3: q(0.75), pr: cdf[cdf.length - 1], cdf, cnt, n: N };
  if (full) { const c = new Uint16Array(H); for (const x of s) if (x <= H) c[x - 1]++; for (let h = 1; h < H; h++) c[h] += c[h - 1]; o.full = c; }   // full[h-1] = h거래일 안 바뀐 경로 수
  return o;
}

// ---------- 신호일 t의 모든 후보 예측 ----------
// 결과: res[candidate][item] = {p: 중앙값 바뀌는 날(1..H, 안 바뀌면 H+1), q1, q3, pr: H일 안에 바뀔 확률}
//   축 4개·인플레는 각자 가격 후보·인플레 후보로, 복귀·이탈은 (가격 후보, 인플레 후보) 조합으로
function forecastAll(S, t, opt = {}) {
  const { D, A, rs } = S;
  const known = Array.from(D.day.slice(t + 1, t + 1 + H + 6));
  const fut = known.length < H + 6 ? known.concat(F.sessionsAfter(known.length ? known[known.length - 1] : D.day[t], H + 6 - known.length)) : known;
  const wk = d => Math.floor((d + 5) / 7), wkF = new Uint8Array(H); for (let h = 0; h < H; h++) wkF[h] = wk(fut[h + 1]) !== wk(fut[h]) ? 1 : 0;
  const now = {}; for (const k of ITEMS) now[k] = A[k][t];
  const reg0 = rs.reg[t], le0 = rs.lastEntry[t];
  const base = inflBase(S, t, fut.slice(0, H)), cons = opt.cons || null;
  const rnd = rng(D.day[t] * 7919 + 17), N = opt.nmc || NMC;
  // 충격(공통 난수): mc 후보 모두 같은 뽑기를 쓴다
  const pool = []; for (let i = Math.max(22, t - 2519); i <= t; i++) if (isFinite(S.z[i])) pool.push(S.z[i]);
  const eps = []; for (let p = 0; p < N; p++) { const a = new Float64Array(H); for (let h = 0; h < H; h++) a[h] = pool[Math.floor(rnd() * pool.length)]; eps.push(a); }
  const inflF = inflPath(S, t, fut, base, 'flat', rnd, cons), inflM = []; for (let p = 0; p < N; p++) inflM.push(inflPath(S, t, fut, base, 'mc', rnd, cons));
  // 3단계 결합 블록(별도 난수, 기존 후보의 난수는 그대로): 5거래일 묶음마다 지난 10년 중 시작일을 뽑아 나스닥 충격·달러·유가 변화를 같은 날짜로
  let epsJ = null, inflJ = null;
  if (opt.extra) { const rj = rng(D.day[t] * 104729 + 3), lo = Math.max(23, t - 2519), hiS = t - BLK; epsJ = []; inflJ = [];
    for (let p = 0; p < N; p++) { const seq = new Int32Array(H), e = new Float64Array(H); let s0 = 0;
      for (let h = 0; h < H; h++) { if (h % BLK === 0) s0 = lo + Math.floor(rj() * (hiS - lo + 1)); const j = s0 + h % BLK; seq[h] = j; e[h] = isFinite(S.z[j]) ? S.z[j] : 0; }
      epsJ.push(e); inflJ.push(inflPath(S, t, fut, base, 'blk', rj, cons, seq)); } }
  const firstFlip = (arr, nowv, bit = 0) => { for (let h = 0; h < H; h++) if ((bit ? (arr[h] & bit ? 1 : 0) : arr[h]) !== nowv) return h + 1; return H + 1; };
  const regFlip = (pp, ib) => { let reg = reg0, le = le0;
    for (let h = 0; h < H; h++) { const sbits = pp.st[h], votes = (sbits & 1) + (sbits >> 1 & 1) + (sbits >> 2 & 1) + (sbits >> 3 & 1), j = t + 1 + h;
      if (reg === 0) { if (votes <= P.reMaxVotes && pp.ma[h] && pp.calm[h] && !ib[h]) return h + 1; }
      else if (votes >= P.votes && (j - le >= P.hold || votes >= P.strongVotes)) return h + 1; }
    return H + 1; };
  const summ = a => summarizeFlips(a, !!opt.full);
  const res = {};
  // 인플레 항목(가격과 무관)
  const infl = { flat: summ([firstFlip(inflF.ib, now.infl)]), mc: summ(inflM.map(x => firstFlip(x.ib, now.infl))) };
  if (inflJ) infl.blk = summ(inflJ.map(x => firstFlip(x.ib, now.infl)));
  for (const spec of opt.extra ? PRICE.concat(PRICE_X) : PRICE) {
    if (opt.only && !opt.only.includes(spec[0])) continue;                       // 필요한 후보만(병목 검증 등)
    const [id, shock, , mu] = spec, sg = sigmas(S, t, spec, fut), paths = [];
    if (shock === 'alt') { const r = new Float64Array(H); for (let h = 0; h < H; h++) r[h] = mu + (h % 2 === 0 ? sg[h] : -sg[h]); paths.push(pricePath(S, t, fut, wkF, r)); }
    else { const E0 = shock === 'mcj' ? epsJ : eps; for (let p = 0; p < N; p++) { const r = new Float64Array(H); for (let h = 0; h < H; h++) r[h] = mu + sg[h] * E0[p][h]; paths.push(pricePath(S, t, fut, wkF, r)); } }
    const out = {};
    [['vol', 1], ['crash', 2], ['trend', 4], ['expand', 8]].forEach(([k, bit]) => { out[k] = summ(paths.map(pp => firstFlip(pp.st, now[k], bit))); });
    out['regime:flat'] = summ(paths.map(pp => regFlip(pp, inflF.ib)));
    out['regime:mc'] = summ(paths.length === 1 ? inflM.map(x => regFlip(paths[0], x.ib)) : paths.map((pp, p) => regFlip(pp, inflM[p].ib)));
    if (shock === 'mcj') out['regime:blk'] = summ(paths.map((pp, p) => regFlip(pp, inflJ[p].ib)));
    if (opt.keepPaths && (Array.isArray(opt.keepPaths) ? opt.keepPaths.includes(id) : id === opt.keepPaths)) out.paths = paths;   // 여러 개(배열)도 가능(2026-12-05, M3 병목)
    res[id] = out;
  }
  return { t, date: F.ISO(D.day[t]), fut: fut.slice(0, H), now, infl, res, inflF, ...(opt.keepPaths ? { inflM, inflJ } : {}) };
}
// 실제로 처음 바뀐 날(1..H, 그 안에 안 바뀌면 H+1, 아직 모르면 null)
function actualFlip(S, k, t) {
  const { A, D } = S, v0 = A[k][t];
  for (let h = 1; h <= H; h++) { if (t + h > D.n - 1) return null; if (A[k][t + h] !== v0) return h; }
  return H + 1;
}
// 보유 중 '기술적 이탈'의 실제 정답: 신호일 t 이후 처음으로 기술 이탈 조건(켜진 축 ≥ 2, 복귀 후 40거래일 안은 ≥ 3)이 실제로 충족된 날.
// 매크로 경보로 먼저 이탈했어도 기술 조건이 언제 충족됐는지로 본다(예측 대상과 같은 사건). 모르면 null, H일 안에 없으면 H+1
function actualTechExit(S, t) {
  const { A, D, rs } = S, le = rs.lastEntry[t];
  for (let h = 1; h <= H; h++) { const j = t + h; if (j > D.n - 1) return null;
    const v = A.vol[j] + A.crash[j] + A.trend[j] + A.expand[j]; if (v >= P.votes && (j - le >= P.hold || v >= P.strongVotes)) return h; }
  return H + 1;
}
module.exports = { rng, PRICE_X, harPath, actualTechExit, summarizeFlips, NMC_LIVE, CK, prepare, forecastAll, actualFlip, inflPath, inflBase, pricePath, PRICE, INFLM, LABEL, ITEMS, H, NMC, reentryBottleneck };
