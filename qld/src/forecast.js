// 앞날 예측 공용 도구와 '한 경로' 기준 예측(엔진 prepData로 계산). 매일 예측은 src/fsim.js(후보 모델·몬테카를로)와
// src/fselect.js(워크포워드 선택)가 하고, 이 파일의 predictAt은 fsim 결정 경로(alt-H)가 엔진과 같은지 확인하는 기준(테스트)과
// ③ 추세 기준 종가(trendThreshold)에 쓴다. 거래일 달력·인플레 입력·실제 상태·국면 계산도 여기 있다.
//
// 가정한 앞날 (기본 경로)
//   - 나스닥100: 하루 수익률 = mu ± s 를 번갈아(+부터). s = 신호일까지 252거래일 |일간 수익률|의 중앙값 × scale, mu = 0.0004(연 10%쯤)
//   - 달러·PPI·유가: 신호일까지 나온 마지막 값 그대로(PPI는 다음 발표가 전월과 같다는 뜻), 매크로 경보 비율도 그대로(새 돌파 없음)
//   - 환율·단기금리 그대로. 거래일은 뉴욕증시 휴장일을 뺀 평일
// 판정은 엔진(src/engine.js)·인플레 규칙(research/lib/v2.js)과 같은 식을 쓴다. 날짜는 모두 '신호일'(그날 미국 종가로 판정, 알림은 다음 날 아침).
const fs = require('fs'), path = require('path');
const E = require('./engine.js');
const K = require('../research/lib/catalog.js');
const V2P = { strategy: true, inflBlock: true };
const H = 60;                       // 예측 범위(거래일)
const MU = 0.0004;
const ITEMS = [
  ['vol', '① 변동성'], ['crash', '② 급락'], ['trend', '③ 추세'], ['expand', '④ 급팽창'], ['infl', '인플레 과열'], ['regime', '복귀·이탈'],
];
const MACRO = path.join(__dirname, '..', 'data', 'macro');
const INFL = [['Y_DXY', 0, a => K.helpers.ret(a, 126)], ['PPIACO', 50, a => K.helpers.yoy(a)], ['DCOILWTICO', 1, a => K.helpers.ret(a, 126)]];

// ---------- 뉴욕증시 거래일 (scripts/build.py nyse_holidays와 같은 규칙) ----------
const DAY = s => Math.round(Date.parse(s) / 864e5);
const ISO = n => new Date(n * 864e5).toISOString().slice(0, 10);
const holCache = new Map();
function holidays(y) {
  if (holCache.has(y)) return holCache.get(y);
  const U = (m, d) => Date.UTC(y, m - 1, d) / 864e5, wd = n => new Date(n * 864e5).getUTCDay(); // 0 = 일
  const obs = n => wd(n) === 6 ? n - 1 : wd(n) === 0 ? n + 1 : n;
  const nth = (m, w, k) => { if (k > 0) { let d = U(m, 1); d += (w - wd(d) + 7) % 7; return d + 7 * (k - 1); }
    let d = U(m + 1, 1) - 1; return d - (wd(d) - w + 7) % 7; };
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const em = Math.floor((h + l - 7 * m + 114) / 31), ed = (h + l - 7 * m + 114) % 31 + 1;
  const s = new Set([nth(1, 1, 3), nth(2, 1, 3), U(em, ed) - 2, nth(5, 1, -1), obs(U(7, 4)), nth(9, 1, 1), nth(11, 4, 4), obs(U(12, 25))]);
  if (wd(U(1, 1)) !== 6) s.add(obs(U(1, 1)));
  if (y >= 2022) s.add(obs(U(6, 19)));
  holCache.set(y, s); return s;
}
const isSession = n => { const w = new Date(n * 864e5).getUTCDay(); return w > 0 && w < 6 && !holidays(new Date(n * 864e5).getUTCFullYear()).has(n); };
function sessionsAfter(n, count) { const o = []; while (o.length < count) { n++; if (isSession(n)) o.push(n); } return o; }

// ---------- 인플레 입력: 신호일(cut)까지 공개된 값만, 그 뒤는 마지막 값 유지 ----------
const csvCache = new Map();
function readCsv(name) {
  if (!csvCache.has(name)) {
    const rows = fs.readFileSync(path.join(MACRO, name + '.csv'), 'utf8').trim().split('\n').slice(1), out = [];
    for (const r of rows) { const [d, v] = r.split(','); const x = parseFloat(v); if (d && isFinite(x)) out.push([DAY(d.slice(0, 10)), x]); }
    csvCache.set(name, out.sort((p, q) => p[0] - q[0]));
  }
  return csvCache.get(name);
}
function levelAsOf(days, name, lag, cut) {
  const obs = readCsv(name).map(([d, v]) => [d + lag, v]).filter(o => o[0] <= cut);
  const a = new Float64Array(days.length).fill(NaN), last = obs.length ? obs[obs.length - 1][0] : -1e9; let k = -1;
  for (let i = 0; i < days.length; i++) {
    while (k + 1 < obs.length && obs[k + 1][0] <= days[i]) k++;
    if (k >= 0 && (days[i] > cut || days[i] <= last + 90)) a[i] = obs[k][1];   // 실제 날짜는 research/lib/macro.js series와 같은 규칙
  }
  return a;
}
function inflZ(days, cut) { return INFL.map(([nm, lag, f]) => K.zscore(Float64Array.from(f(levelAsOf(days, nm, lag, cut)), v => isFinite(v) ? v : NaN))); }
const blockOf = (zs, j) => { let c = 0; for (const z of zs) if (z[j] > 1.5) c++; return c >= 2 ? 1 : 0; };

// ---------- 앞날 붙이기 ----------
function scaleAt(raw, t, scale) {
  const r = []; for (let i = Math.max(1, t - 251); i <= t; i++) r.push(Math.abs(raw.px[i] / raw.px[i - 1] - 1));
  r.sort((a, b) => a - b); return r[r.length >> 1] * scale;
}
// raw를 신호일 t에서 자르고 H거래일의 기본 경로를 붙인다. future: 앞으로의 거래일(일 번호), 없으면 달력으로 만든다
function extend(raw, t, o = {}) {
  const day0 = raw.d0 + raw.dd.slice(0, t).reduce((a, b) => a + b, 0);
  const fut = o.future || sessionsAfter(day0, H), s = o.sigma != null ? o.sigma : scaleAt(raw, t, o.scale ?? 1);
  const x = { d0: raw.d0, dd: raw.dd.slice(0, t), weekDone: true };
  for (const k of ['px', 'rq', 'tb', 'fx', 'ms']) x[k] = raw[k] ? raw[k].slice(0, t + 1) : null;
  let p = raw.px[t], prev = day0;
  fut.forEach((d, k) => {
    const r = MU + (k % 2 === 0 ? s : -s);
    if (o.lastClose != null && k === o.lastCloseAt) p = o.lastClose; else p *= 1 + r;
    x.dd.push(d - prev); prev = d; x.px.push(p); x.rq.push(r); x.tb.push(x.tb[t]); x.fx.push(x.fx[t]); if (x.ms) x.ms.push(x.ms[t]);
  });
  return { x, s, fut };
}

// ---------- 예측: 신호일 t의 상태와 앞으로 처음 바뀌는 날 ----------
// st: 신호일 t를 처리한 뒤의 국면('in'|'out')과 마지막 복귀 신호일 인덱스(없으면 -1e9)
function predictAt(raw, t, st, o = {}) {
  const { x, s, fut } = extend(raw, t, o);
  const D = E.prepData(x), days = Array.from(D.day), cut = days[t];
  const zs = inflZ(days, cut); D.ib = Uint8Array.from(days, (_, j) => blockOf(zs, j));
  const P = Object.assign({}, E.DEFAULTS, V2P, { __merged: true });
  const stateAt = j => { const a = E.axesAt(D, P, j); return { vol: a[0], crash: a[1], trend: a[2], expand: a[3], infl: D.ib[j], votes: a[0] + a[1] + a[2] + a[3] }; };
  const now = stateAt(t), out = {};
  for (const [k] of ITEMS) if (k !== 'regime') out[k] = { now: now[k], at: null };
  let reg = st.regime, lastEntry = st.lastEntry;
  out.regime = { now: reg === 'in' ? 1 : 0, at: null };
  for (let j = t + 1; j < D.n; j++) {
    const c = stateAt(j), n = j - t;
    for (const [k] of ITEMS) if (k !== 'regime' && out[k].at == null && c[k] !== now[k]) out[k].at = n;
    if (out.regime.at == null) {
      if (reg === 'out') {
        if (c.votes <= P.reMaxVotes && D.px[j] > D.ma[20][j] && D.vols.rv10[j] < D.v60[j] && !D.ib[j]) { out.regime.at = n; reg = 'in'; lastEntry = j; }
      } else if (c.votes >= P.votes && (j - lastEntry >= P.hold || c.votes >= P.strongVotes)) { out.regime.at = n; reg = 'out'; }
    }
  }
  for (const k in out) out[k].date = out[k].at == null ? null : ISO(fut[out[k].at - 1]);
  return { date: ISO(cut), s, items: out, D, fut, zs };
}

// 실제 국면(신호일 기준, 그날 신호를 처리한 뒤)과 마지막 복귀 신호일: 엔진 runBT 기록에서. 체결일 하루 앞이 신호일.
// raw를 주면 마지막 날 신호도 반영한다: 엔진은 다음 거래일에 체결하므로 마지막 날 신호는 기록에 없어서, 빌드(scripts/build.py)처럼
// 마지막 날을 하루 복사해 붙여 한 번 더 돌린다. 반환
//   reg[j]      신호일 j를 처리한 뒤의 국면(1 보유, 0 이탈) = 다음 거래일 국면. 마지막 날도 오늘 종가 신호 반영
//   hold        마지막 날 지금 실제 보유 국면(체결 기준) · confirmed 오늘 종가로 다음 거래일 매매가 확정됐으면 'exit'|'reentry'
function replayRaw(raw) {
  const j = raw.px.length - 1, c = a => a ? a.concat([a[j]]) : a;
  return Object.assign({}, raw, { dd: raw.dd.concat([raw.weekDone === false ? 1 : 7]), weekDone: true, px: c(raw.px), rq: raw.rq.concat([0]),
    tb: c(raw.tb), fx: c(raw.fx), vix: c(raw.vix), ms: c(raw.ms), ib: c(raw.ib) });
}
function regimeSeries(D, raw) {
  const X = raw ? E.prepData(replayRaw(raw)) : D;
  let i0 = 0; while (isNaN(X.rv[i0])) i0++;
  const R = E.runBT(X, i0, X.n - 1, V2P, true), n = D.n, reg = new Uint8Array(n).fill(1), lastEntry = new Float64Array(n).fill(-1e9);
  const ev = R.log.filter(e => e.type === 'exit' || e.type === 'reentry').map(e => [E.idxOfDay(X, e.d) - 1, e.type]);
  let k = 0, r = 1, le = -1e9;
  for (let j = 0; j < n; j++) { while (k < ev.length && ev[k][0] <= j) { r = ev[k][1] === 'exit' ? 0 : 1; if (ev[k][1] === 'reentry') le = ev[k][0]; k++; } reg[j] = r; lastEntry[j] = le; }
  const hold = n > 1 ? reg[n - 2] : reg[n - 1], last = ev.length && ev[ev.length - 1][0] === n - 1 ? ev[ev.length - 1][1] : null;
  return { reg, lastEntry, last: R.regime, hold, confirmed: raw && reg[n - 1] !== hold ? last : null };
}

// 이번 주 마지막 거래일 종가가 몇이면 ③ 추세(주봉 RSI < 45)가 바뀌는지. 주가 이미 끝났으면 null
function trendThreshold(raw, t, st, o = {}) {
  const day0 = raw.d0 + raw.dd.slice(0, t).reduce((a, b) => a + b, 0), wk = n => Math.floor((n + 5) / 7);
  const fut = sessionsAfter(day0, H); let at = -1; for (let k = 0; k < fut.length && wk(fut[k]) === wk(day0); k++) at = k;
  if (at < 0) return null;
  const rsiFor = X => { const { x } = extend(raw, t, { scale: o.scale, lastClose: X, lastCloseAt: at, future: fut }); return E.prepData(x).rsiw[t + 1 + at]; };
  let lo = raw.px[t] * 0.8, hi = raw.px[t] * 1.2;
  if ((rsiFor(lo) < 45) === (rsiFor(hi) < 45)) return null;
  for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; if (rsiFor(m) < 45) lo = m; else hi = m; }
  return { date: ISO(fut[at]), close: Math.round(hi), pct: hi / raw.px[t] - 1 };
}

// ---------- 채점: 예측 기록 vs 실제 ----------
// actual(k, j): 실제 자료로 본 신호일 j의 항목 k 상태(0/1). 예측일 t 이후 처음 상태가 바뀐 거래일 수와 비교한다.
//   적중 = |오차| ≤ 1거래일 · 오차 = 실제 − 예측(+면 예측보다 늦게 바뀜)
function actualStates(D, ib, rs) {
  const P = Object.assign({}, E.DEFAULTS, V2P, { __merged: true }), n = D.n;
  const A = { vol: new Uint8Array(n), crash: new Uint8Array(n), trend: new Uint8Array(n), expand: new Uint8Array(n), infl: Uint8Array.from(ib || []), regime: rs.reg };
  for (let j = 0; j < n; j++) { const a = E.axesAt(D, P, j); A.vol[j] = a[0]; A.crash[j] = a[1]; A.trend[j] = a[2]; A.expand[j] = a[3]; }
  return A;
}
function score(rec, D, A) {
  const t = E.idxOfDay(D, DAY(rec.date)); if (ISO(D.day[t]) !== rec.date) return null;
  const last = D.n - 1, out = {};
  for (const [k] of ITEMS) {
    const it = rec.items[k]; if (!it) continue;
    let a = null; for (let j = t + 1; j <= Math.min(last, t + H); j++) if (A[k][j] !== it.now) { a = j - t; break; }
    const seen = Math.min(last - t, H), p = it.at;
    let r;
    if (a != null) r = p == null ? { st: 'miss', act: a } : { st: 'done', act: a, err: a - p };   // miss: "60일 안엔 안 바뀜" 예측이 틀림
    else if (p == null) r = seen >= H ? { st: 'done', act: null, err: 0 } : { st: 'wait' };          // 60일 동안 안 바뀜도 맞힌 것
    else if (seen > p + 1) r = { st: 'late', errMin: seen - p };                                     // 예측일이 지났는데 아직 안 바뀜
    else r = { st: 'wait' };
    out[k] = r;
  }
  return out;
}
// 항목별 성적과 보정값. 날짜를 낸 예측(dated)과 "60거래일 안엔 안 바뀜" 예측(none)을 따로 센다.
//   dated: 적중(|오차| ≤ 1거래일, hit5는 ≤ 5거래일), 오차 중앙값(+면 실제가 늦음), 평균 절대오차. late(예측일이 지났는데 아직 안 바뀜)는 '적어도 이만큼 늦음'으로 넣는다
//   none : 그 사이에 바뀌어 버린 비율(miss)
//   adj  : dated가 10건 이상이면 오차 중앙값(거래일)만큼 예측일을 옮긴다
function summarize(scored) {
  const S = {};
  for (const [k, label] of ITEMS) {
    const errs = [], row = { label, n: 0, hit: 0, hit5: 0, late: 0, none: 0, miss: 0, wait: 0 };
    for (const sc of scored) { const r = sc && sc[k]; if (!r) continue;
      if (r.st === 'wait') { row.wait++; continue; }
      if (r.st === 'miss' || (r.st === 'done' && r.act == null)) { row.none++; if (r.st === 'miss') row.miss++; continue; }
      row.n++;
      if (r.st === 'done') { errs.push(r.err); if (Math.abs(r.err) <= 1) row.hit++; if (Math.abs(r.err) <= 5) row.hit5++; }
      else { errs.push(r.errMin); row.late++; }
    }
    errs.sort((a, b) => a - b);
    row.median = errs.length ? errs[errs.length >> 1] : null;
    row.mae = errs.length ? Math.round(errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length * 10) / 10 : null;
    row.adj = errs.length >= 10 ? Math.round(row.median) : 0;
    S[k] = row;
  }
  return S;
}
// 보정: 예측 거래일 수에 adj를 더한 날(최소 1거래일 뒤)
function adjusted(pred, S) {
  const o = {};
  for (const k in pred.items) { const it = pred.items[k], a = S && S[k] ? S[k].adj : 0;
    o[k] = it.at == null || !a ? it.date : ISO(pred.fut[Math.min(H, Math.max(1, it.at + a)) - 1]); }
  return o;
}
const compact = p => ({ date: p.date, s: Math.round(p.s * 1e5) / 1e5, items: Object.fromEntries(Object.entries(p.items).map(([k, v]) => [k, { now: v.now, at: v.at, date: v.date }])) });

module.exports = { replayRaw, levelAsOf, readCsv, INFL, MU, H, ITEMS, predictAt, regimeSeries, trendThreshold, actualStates, score, summarize, adjusted, compact, inflZ, blockOf, sessionsAfter, isSession, ISO, DAY };
