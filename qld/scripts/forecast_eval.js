#!/usr/bin/env node
// 앞날 예측 검증(연구용, 파일은 안 바꿈): node scripts/forecast_eval.js [--from 2010-01-01]
// 항목·지금 상태마다 워크포워드로 고른 확률 예측이 기후값(지난 5년 같은 상황 실제 빈도)보다 얼마나 나은지,
// 그리고 한 경로 예측(alt-H, 이전 방식)의 같은 점수를 나란히 낸다. 매일 빌드가 쓰는 것과 같은 코드(src/fsim.js, src/fselect.js).
const path = require('path'), ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), F = require(path.join(ROOT, 'src', 'forecast.js')), X = require(path.join(ROOT, 'src', 'fsim.js'));
const G = require(path.join(ROOT, 'src', 'fselect.js')), V = require(path.join(ROOT, 'research', 'lib', 'v2.js'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const raw = require(path.join(ROOT, 'research', 'data', 'ndx_ms.json')); { const D = E.prepData(raw); D.name = 'EV'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw), g = G.buildGrid(S, '2003-01-01', 2), day = Array.from(S.D.day), from = arg('--from', '2010-01-01');
for (const [k, label] of F.ITEMS) for (const now of [1, 0]) {
  const sk = G.probSkill(g, k, now, day, from); if (!sk.n) continue;
  // 한 경로 예측의 확률(0/1)로 같은 점수
  let bd = 0, bc = 0; const rows = []; for (let j = 0; j < g.ts.length; j++) if (g.N[k][j] === now && g.A[k][j] > 0) rows.push(j);
  for (const i of rows) { const t = g.ts[i]; if (day[t] < F.DAY(from)) continue; const past = rows.filter(j => g.ts[j] >= t - G.WIN && g.ts[j] + X.H < t); if (past.length < 60) continue;
    X.CK.forEach(h => { const y = g.A[k][i] <= h ? 1 : 0, cl = past.filter(j => g.A[k][j] <= h).length / past.length; bd += ((g.P[k][G.DEF[k]][i] <= h ? 1 : 0) - y) ** 2; bc += (cl - y) ** 2; }); }
  const st = k === 'regime' ? (now ? '보유→이탈' : '이탈→복귀') : (now ? '켜짐→꺼짐' : '꺼짐→켜짐');
  console.log(`${label.padEnd(7)} ${st} n=${String(sk.n).padStart(4)}  개선율(기후값 대비): 고른 모델 ${sk.skill >= 0 ? '+' : ''}${sk.skill} · 한 경로 ${bc ? (1 - bd / bc).toFixed(2) : '–'}  날짜 오차 평균 ${sk.mae}  고른 모델: ${Object.entries(sk.used).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => c + ' ' + n).join(', ')}`);
}
