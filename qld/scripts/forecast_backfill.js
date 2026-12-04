#!/usr/bin/env node
// 과거 채점 연구용: 지난 날마다 "그날까지의 자료"로 예측을 다시 만들어 실제와 맞춰 보고 출력만 한다(파일은 안 바꿈).
// 매일 빌드는 scripts/forecast_daily.js가 같은 채점을 해서 data/forecast_calib.json에 저장한다.
//   node scripts/forecast_backfill.js                 # 2010년부터 매 거래일, 기본 경로 크기(scale) 1
//   node scripts/forecast_backfill.js --scan          # 경로 크기 0.5·0.75·1 비교 (2026-12-04 비교에서 차이가 거의 없어 1을 씀)
//   node scripts/forecast_backfill.js --from 2015-01-01 --step 5
// 자료: research/data/ndx_ms.json(매일 빌드가 갱신) + data/macro. 엔진·인플레 규칙은 매일 빌드와 같다.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), F = require(path.join(ROOT, 'src', 'forecast.js')), V = require(path.join(ROOT, 'research', 'lib', 'v2.js'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = arg('--from', '2010-01-01'), STEP = +arg('--step', 1), SCAN = process.argv.includes('--scan');

const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'data', 'ndx_ms.json')));
const D = E.prepData(raw); D.name = 'BACKFILL'; D.ib = V.inflBlock(D);
const rs = F.regimeSeries(D), A = F.actualStates(D, D.ib, rs);
const t0 = E.idxOfDay(D, F.DAY(FROM), true), t1 = D.n - 2;

function run(scale) {
  const scored = [];
  for (let t = t0; t <= t1; t += STEP) {
    const known = Array.from(D.day.slice(t + 1, t + 1 + F.H));
    const fut = known.length < F.H ? known.concat(F.sessionsAfter(known.length ? known[known.length - 1] : D.day[t], F.H - known.length)) : known;
    const p = F.predictAt(raw, t, { regime: rs.reg[t] ? 'in' : 'out', lastEntry: rs.lastEntry[t] }, { scale, future: fut });
    scored.push(F.score(F.compact(p), D, A));
  }
  return F.summarize(scored);
}
const pc = (a, b) => (b ? a / b * 100 : 0).toFixed(0).padStart(3) + '%';
const line = (k, r) => `${r.label.padEnd(8)} 날짜 예측 ${String(r.n).padStart(4)}건: 적중(±1일) ${pc(r.hit, r.n)} · 오차 중앙값 ${r.median} · 평균 절대오차 ${r.mae} · 늦음 ${r.late}  |  '안 바뀜' 예측 ${String(r.none).padStart(4)}건: 빗나감 ${pc(r.miss, r.none)}`;

if (SCAN) {
  for (const sc of [0.5, 0.75, 1]) { const S = run(sc); console.log(`\nscale ${sc}`); for (const k in S) console.log(line(k, S[k])); }
} else {
  const S = run(1);
  for (const k in S) console.log(line(k, S[k]));
}
