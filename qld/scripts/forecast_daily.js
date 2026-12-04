#!/usr/bin/env node
// 매일 빌드(scripts/build.py)에서 부른다: node scripts/forecast_daily.js RAW.json LOG.json
//   RAW: 빌드가 만든 신호 자료(d0·dd·px·rq·tb·fx·ms·ib·weekDone), LOG: 지금까지의 예측 기록(data/forecast_log.json)
// 출력(JSON 한 줄): forecast(오늘 예측·보정·성적, status.json에 들어감), log(오늘 예측을 넣은 기록), calib(과거 채점 요약)
// 파일은 쓰지 않는다. 언제 저장할지는 build.py가 정한다(오래된 자료·연구용 빌드에서는 저장하지 않음).
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), F = require(path.join(ROOT, 'src', 'forecast.js'));
const raw = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let log = []; try { log = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')); } catch (e) { }

const D = E.prepData(raw); D.name = 'DAILY';
if (!D.ib) throw new Error('inflation block (ib) missing');
const rs = F.regimeSeries(D), A = F.actualStates(D, D.ib, rs), t = D.n - 1;
const st = { regime: rs.reg[t] ? 'in' : 'out', lastEntry: rs.lastEntry[t] };
const pred = F.predictAt(raw, t, st);
const thr = F.trendThreshold(raw, t, st);

// 오늘 예측을 기록에 넣는다(같은 신호일이면 바꿔 쓴다: 두 번째 실행이 늦게 들어온 자료로 다시 계산할 때)
const rec = Object.assign(F.compact(pred), thr ? { thr } : {});
log = log.filter(r => r.date !== rec.date && r.date < rec.date).concat([rec]);

// 과거 채점(2010~, 매 거래일): 그날까지의 자료로 다시 낸 예측 vs 실제. 약 30초
const retro = [];
const t0 = E.idxOfDay(D, F.DAY('2010-01-01'), true);
for (let j = t0; j < t; j++) {
  const known = Array.from(D.day.slice(j + 1, j + 1 + F.H));
  const fut = known.length < F.H ? known.concat(F.sessionsAfter(known.length ? known[known.length - 1] : D.day[j], F.H - known.length)) : known;
  const p = F.predictAt(raw, j, { regime: rs.reg[j] ? 'in' : 'out', lastEntry: rs.lastEntry[j] }, { future: fut });
  retro.push(F.score(F.compact(p), D, A));
}
const retroS = F.summarize(retro);
const liveScored = log.map(r => F.score(r, D, A)), liveS = F.summarize(liveScored);

// 보정: 실제 기록(live)의 날짜 예측이 10건 이상 채점되면 그쪽 오차 중앙값, 그 전에는 과거 채점 값
const use = {}, src = {};
for (const [k] of F.ITEMS) { const L = liveS[k]; const live = L && L.n >= 10; use[k] = { adj: live ? L.adj : retroS[k].adj }; src[k] = live ? 'live' : 'retro'; }
const adj = F.adjusted(pred, use);

const items = F.ITEMS.map(([k, label]) => {
  const it = pred.items[k], R = retroS[k], L = liveS[k];
  return { k, label, now: it.now, at: it.at, date: it.date, adjDate: adj[k], adj: use[k].adj, src: src[k],
           retro: { n: R.n, hit: R.hit, hit5: R.hit5, median: R.median, mae: R.mae, none: R.none, miss: R.miss },
           live: { n: L.n, hit: L.hit, hit5: L.hit5, median: L.median, mae: L.mae, wait: L.wait, none: L.none, miss: L.miss } };
});
// 최근 예측 10개와 채점 결과(페이지 기록 표)
const recent = log.slice(-10).reverse().map(r => { const sc = F.score(r, D, A);
  return { date: r.date, items: Object.fromEntries(F.ITEMS.map(([k]) => { const it = r.items[k] || {}; return [k, { now: it.now, date: it.date, res: sc && sc[k] }]; })) }; });

const forecast = { date: pred.date, s: Math.round(pred.s * 1e4) / 1e4, mu: 0.0004, H: F.H, regime: st.regime, items, trend: thr, recent,
  logN: log.length, retroFrom: F.ISO(D.day[t0]), retroTo: F.ISO(D.day[t - 1]) };
const calib = { built: new Date().toISOString().slice(0, 10), from: forecast.retroFrom, to: forecast.retroTo, step: 1, scale: 1, summary: retroS };
console.log(JSON.stringify({ forecast, log, calib }));
