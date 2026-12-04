#!/usr/bin/env node
// 앞날 예측 2단계 검증(연구용): node scripts/forecast_phase2.js [--reps 5000]
// 2026-12-04 미리 정한 방법(결과를 보기 전에 고정):
//   예측       실전과 같은 워크포워드 선택(selectProb와 같은 규칙: 지난 5년 같은 상태, 결과가 다 나온 것, 브라이어 5점, 60건 미만이면 기본 모델)
//   기준 B0    기후값: 지난 5년 같은 상태 예측에서 h거래일 안에 바뀐 비율 (k+0.5)/(n+1)
//   기준 B1    강화 기준: 같은 과거 표본 중 특징이 가장 비슷한 50건(kNN, 과거 표본 표준편차로 표준화한 유클리드 거리)의 비율을
//              B0 쪽으로 m=10만큼 당김. 특징 = 상태 지속기간, 임계값과의 거리, 20일 변동성(복귀·이탈은 아래처럼 조건별)
//   점수       주 지표 RPS(h=1..60 누적확률의 브라이어 평균), 보조 지표 브라이어 5점(5·10·20·40·60)
//   신뢰구간   개선율 = 1 − Σ손실(예측)/Σ손실(기준)을 짝지어 다시 뽑기 5,000번: ① 사건(같은 상태가 이어진 한 구간) 단위 ② 120거래일 블록 단위
//   PPI 개정   PPIACO 첫 발표치(ALFRED)로 '그때 공개된 값'을 만들어 인플레 과열 판정이 며칠 달라지는지, 전략 매매가 달라지는지
const fs = require('fs'), path = require('path'), ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), F = require(path.join(ROOT, 'src', 'forecast.js')), X = require(path.join(ROOT, 'src', 'fsim.js'));
const G = require(path.join(ROOT, 'src', 'fselect.js')), V = require(path.join(ROOT, 'research', 'lib', 'v2.js')), K = require(path.join(ROOT, 'research', 'lib', 'catalog.js'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const REPS = +arg('--reps', 5000);
const VF = require(path.join(ROOT, 'src', 'fverify.js'));
const raw = require(path.join(ROOT, 'research', 'data', 'ndx_ms.json')); { const D = E.prepData(raw); D.name = 'P2'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'P2S' }), D = S.D, day = Array.from(D.day);
const t0 = Date.now(), g = G.buildGrid(S, '2003-01-01', 2, { full: true });
console.error(`grid ${g.ts.length} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

const result = VF.verify(S, g, { reps: REPS, log: s => console.log(s) });
result.method = 'phase2-v1 (2026-12-04 사전 고정)';

// ---------- PPI 개정값: 그때 공개된 값으로 만든 인플레 과열 ----------
{
  const rev = F.readCsv('PPIACO'), fr = fs.readFileSync(path.join(ROOT, 'research', 'data', 'vintage', 'PPIACO_first.csv'), 'utf8').trim().split('\n').slice(1)
    .map(r => r.split(',')).map(([d, v, rs]) => [F.DAY(d), parseFloat(v), F.DAY(rs)]);
  const first = new Map(fr.map(([d, v, rs]) => [d, [v, rs]])), REVISE = 120, LAG = 50;      // PPI(계절조정 안 함)는 첫 발표 약 4개월 뒤 한 번 개정
  const asOf = (o, x) => { const f = first.get(o[0]); return f && x < f[1] + REVISE ? f[0] : o[1]; };
  const lvAt = (x, at) => { let k = -1; for (let q = 0; q < rev.length && rev[q][0] + LAG <= x; q++) k = q; return k < 0 ? NaN : asOf(rev[k], at); };
  const rawPit = new Float64Array(D.n).fill(NaN), rawRev = new Float64Array(D.n).fill(NaN);
  for (let i = 252; i < D.n; i++) { const a = lvAt(day[i], day[i]), b = lvAt(day[i - 252], day[i]); if (a > 0 && b > 0) rawPit[i] = a / b - 1;
    const a2 = lvAt(day[i], 1e9), b2 = lvAt(day[i - 252], 1e9); if (a2 > 0 && b2 > 0) rawRev[i] = a2 / b2 - 1; }
  const zP = K.zscore(rawPit), zR = K.zscore(rawRev), ibP = new Uint8Array(D.n), ibR = new Uint8Array(D.n);
  const zs = F.inflZ(day, day[D.n - 1]);
  for (let j = 0; j < D.n; j++) { let c = 0, d = 0; if (zs[0][j] > 1.5) { c++; d++; } if (zs[2][j] > 1.5) { c++; d++; } if (zP[j] > 1.5) c++; if (zR[j] > 1.5) d++; ibP[j] = c >= 2 ? 1 : 0; ibR[j] = d >= 2 ? 1 : 0; }
  const i0 = E.idxOfDay(D, fr[0][2] + REVISE, true); let diff = 0, diffZ = 0, n = 0, matchEngine = 0;
  for (let j = i0; j < D.n; j++) { n++; if (ibP[j] !== ibR[j]) diff++; if (Math.abs(zP[j] - zR[j]) > 0.1) diffZ++; if (ibR[j] === D.ib[j]) matchEngine++; }
  let k0 = 0; while (isNaN(D.rv[k0])) k0++;
  const trades = ib => { const D2 = Object.assign({}, D, { ib }); return E.runBT(D2, k0, D.n - 1, { strategy: true, inflBlock: true }, true).log.filter(e => e.type === 'exit' || e.type === 'reentry').map(e => F.ISO(e.d) + ' ' + e.type); };
  const tr = trades(ibR), tp = trades(ibP), onlyR = tr.filter(x => !tp.includes(x)), onlyP = tp.filter(x => !tr.includes(x));
  result.ppiPit = { from: F.ISO(day[i0]), days: n, ibDiffDays: diff, zDiffDays: diffZ, revisedRebuildMatchesEngine: +(matchEngine / n).toFixed(4), tradesRevisedOnly: onlyR, tradesPitOnly: onlyP };
  console.log(`PPI 개정: ${F.ISO(day[i0])}~ ${n}거래일 중 인플레 과열 판정이 다른 날 ${diff}일, PPI z 차이 0.1 넘는 날 ${diffZ}일, 재구성 일치율(엔진 대비) ${result.ppiPit.revisedRebuildMatchesEngine}. 매매가 달라진 것: 개정값에만 ${JSON.stringify(onlyR)} · 첫 발표값에만 ${JSON.stringify(onlyP)}`);
}
fs.writeFileSync(path.join(ROOT, 'research', 'data', 'forecast_phase2.json'), JSON.stringify(result, null, 1));
