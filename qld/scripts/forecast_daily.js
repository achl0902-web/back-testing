#!/usr/bin/env node
// 매일 빌드(scripts/build.py)에서 부른다: node scripts/forecast_daily.js RAW.json LOG.json
//   RAW: 빌드가 만든 신호 자료(d0·dd·px·rq·tb·fx·ms·ib·weekDone), LOG: 지금까지의 예측 기록(data/forecast_log.json)
// 출력(JSON 한 줄): forecast(오늘 예측, status.json·페이지), log(오늘 예측을 넣은 기록), calib(검증 요약, data/forecast_calib.json)
// 파일은 쓰지 않는다. 언제 저장할지는 build.py가 정한다(오래된 자료·연구용 빌드에서는 저장하지 않음).
//
// 방법(src/fsim.js, src/fselect.js): 2003년부터 2거래일마다 후보 모델 전부로 예측을 다시 만들고(약 70초),
// 항목·지금 상태마다 지난 5년 결과가 다 나온 예측의 확률 점수가 가장 좋은 모델로 오늘을 예측한다. 날마다 다시 고른다.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const F = require(path.join(ROOT, 'src', 'forecast.js')), X = require(path.join(ROOT, 'src', 'fsim.js')), G = require(path.join(ROOT, 'src', 'fselect.js'));
const raw = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let log = []; try { log = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')).filter(r => r.v === 2); } catch (e) { }   // v1(단일 경로) 기록은 버린다

const S = X.prepare(raw), D = S.D, t = D.n - 1, day = Array.from(D.day), H = X.H;
const g = G.buildGrid(S, '2003-01-01', 2);
const cons = {}; for (const [m, v] of Object.entries(S.EV.ppi_consensus || {})) if (v && isFinite(v.mom)) cons[m] = v.mom;
const fc = X.forecastAll(S, t, { cons });
const thr = F.trendThreshold(raw, t, { regime: S.rs.reg[t] ? 'in' : 'out', lastEntry: S.rs.lastEntry[t] });
const LBL = Object.fromEntries(F.ITEMS);
// 신호일 tt에서 h거래일 뒤의 날짜(자료에 있으면 실제 거래일, 없으면 달력)
function dateAfter(tt, h) { if (h == null || h > H) return null; const k = Array.from(D.day.slice(tt + 1, tt + 1 + h));
  return F.ISO(k.length >= h ? k[h - 1] : F.sessionsAfter(k.length ? k[k.length - 1] : D.day[tt], h - k.length).pop()); }

const items = [], calib = { built: new Date().toISOString().slice(0, 10), from: '2003-01-01', step: 2, scoredFrom: '2010-01-01', items: {} };
for (const [k] of F.ITEMS) {
  const now = S.A[k][t], sel = G.selectProb(g, k, now, t), r = G.pick(fc, k, sel.cand);
  const sk = G.probSkill(g, k, now, day), other = G.probSkill(g, k, now ? 0 : 1, day);
  calib.items[k] = { now, [now ? 'on' : 'off']: sk, [now ? 'off' : 'on']: other };
  items.push({ k, label: LBL[k], now, cand: sel.cand, candLabel: sel.cand.split(':').map(c => X.LABEL[c] || c).join(' + '), selN: sel.n, fallback: !!sel.fallback,
    p: r.p, date: dateAfter(t, r.p), q1: dateAfter(t, r.q1), q3: dateAfter(t, r.q3), cdf: r.cdf, skill: sk.skill ?? null, skillN: sk.n, mae: sk.mae ?? null });
}
// Reuse the selected regime model and its identical seeded paths for attribution.
const reg = items.find(x => x.k === 'regime');
let bottleneck = null;
if (reg && reg.now === 0) {
  const [price, inflMode] = reg.cand.split(':');
  const detail = X.forecastAll(S, t, { cons, keepPaths: price });
  const paths = detail.res[price].paths;
  bottleneck = X.reentryBottleneck(paths, inflMode === 'flat' ? [detail.inflF.ib] : detail.inflM.map(x => x.ib), reg.p);
  if (bottleneck) {
    // Never publish attribution if it disagrees with the displayed forecast.
    if (bottleneck.horizons.some((x,i) => Math.round(x.count / x.n * 100) / 100 !== reg.cdf[i])) bottleneck = null;
    else if (bottleneck.before) bottleneck.before.date = dateAfter(t, bottleneck.before.h);
  }
}
// 앞날 창 안의 일정
const last = fc.fut[H - 1], ev = [];
for (const [kind, nm] of [['fomc', 'FOMC 결정'], ['cpi', 'CPI'], ['ppi', 'PPI'], ['jobs', '고용']]) for (const s of S.EV[kind] || []) { const d = F.DAY(s); if (d > D.day[t] && d <= last) ev.push({ date: s, kind, name: nm }); }
ev.sort((a, b) => a.date < b.date ? -1 : 1);

// 기록과 채점(같은 신호일이면 덮어씀). 결과가 나온 기록은 항목별로 확률 점수·날짜 오차를 낸다
const rec = { v: 2, date: fc.date, items: Object.fromEntries(items.map(x => [x.k, { now: x.now, cand: x.cand, p: x.p, cdf: x.cdf }])), ...(thr ? { thr } : {}) };
log = log.filter(r => r.date < rec.date).concat([rec]);
function liveScore(r) {
  const tt = day.indexOf(F.DAY(r.date)); if (tt < 0) return null; const o = {};
  for (const [k] of F.ITEMS) { const it = r.items[k]; if (!it) continue;
    let a = null; for (let h = 1; h <= H; h++) { if (tt + h > t) break; if (S.A[k][tt + h] !== it.now) { a = h; break; } }
    const seen = t - tt;
    if (a == null && seen < H) { o[k] = { st: it.p <= seen ? 'late' : 'wait', seen }; continue; }
    const A = a ?? H + 1, br = X.CK.reduce((s, h, q) => s + (it.cdf[q] - (A <= h ? 1 : 0)) ** 2, 0) / X.CK.length;
    o[k] = { st: 'done', a: A, err: A - it.p, brier: +br.toFixed(3) };
  }
  return o;
}
const scored = log.map(r => liveScore(r));
const live = Object.fromEntries(F.ITEMS.map(([k]) => { const d = scored.map(x => x && x[k]).filter(x => x && x.st === 'done');
  return [k, { n: d.length, hit: d.filter(x => Math.abs(x.err) <= 1).length, brier: d.length ? +(d.reduce((s, x) => s + x.brier, 0) / d.length).toFixed(3) : null }]; }));
const recent = log.slice(-10).reverse().map(r => { const sc = liveScore(r), tt = day.indexOf(F.DAY(r.date));
  return { date: r.date, items: Object.fromEntries(F.ITEMS.map(([k]) => [k, { now: r.items[k]?.now, date: dateAfter(tt, r.items[k]?.p), res: sc && sc[k] }])) }; });

const forecast = { v: 2, date: fc.date, H, ck: X.CK, nmc: X.NMC, bottleneck, vxn: isFinite(S.vxn[t]) ? +S.vxn[t].toFixed(1) : null, items, trend: thr, events: ev,
  cons: Object.keys(cons).length ? S.EV.ppi_consensus : null, cpiDates: S.cpiOK, recent, live, logN: log.length, scoredFrom: calib.scoredFrom };
console.log(JSON.stringify({ forecast, log, calib }));
