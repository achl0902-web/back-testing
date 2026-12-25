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
const REPS = +arg('--reps', 5000), H = X.H;
const VF = require(path.join(ROOT, 'src', 'fverify.js'));
const raw = require(path.join(ROOT, 'research', 'data', 'ndx_ms.json')); { const D = E.prepData(raw); D.name = 'P2'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'P2S' }), D = S.D, day = Array.from(D.day);
const t0 = Date.now(), g = G.buildGrid(S, '2003-01-01', 2, { full: true });
console.error(`grid ${g.ts.length} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

const result = VF.verify(S, g, { reps: REPS, log: s => console.log(s), keepRows: true });
result.method = 'phase2-v1 (2026-12-04 사전 고정)';

// ---------- PPI: 실제 발표일·개정 시점으로 '그때 공개된 값' ----------
// 전략 규칙은 관측월 + 50일부터 값을 쓴다(엔진·백테스트). 실시간에는 FRED에 올라온 값만 쓰므로 실제로는 max(관측월+50일, 첫 발표일)부터다.
//   rule    : 관측월+50일, 개정 끝난 값(지금 엔진과 같음)
//   live    : max(관측월+50일, 첫 발표일), 개정 시점은 전체 개정 이력(PPIACO_vintages.csv)이 있으면 실제, 없으면 첫 발표 120일 뒤로 근사
// 첫 발표일은 ALFRED realtime_start(FRED 반영일)라 BLS 발표일과 하루~며칠 다를 수 있다. 1997년 이전은 첫 발표 자료가 없어 rule과 같다.
{
  const V = path.join(ROOT, 'research', 'data', 'vintage'), rev = F.readCsv('PPIACO'), LAG = 50, REVISE = 120;
  const fr = fs.readFileSync(path.join(V, 'PPIACO_first.csv'), 'utf8').trim().split('\n').slice(1).map(r => r.split(',')).map(([d, v, rs]) => [F.DAY(d), parseFloat(v), F.DAY(rs)]);
  const first = new Map(fr.map(([d, v, rs]) => [d, [v, rs]]));
  const vf = path.join(V, 'PPIACO_vintages.csv'), vint = new Map();
  if (fs.existsSync(vf)) for (const r of fs.readFileSync(vf, 'utf8').trim().split('\n').slice(1)) { const [d, v, rs, re] = r.split(','); const k = F.DAY(d);
    if (!vint.has(k)) vint.set(k, []); vint.get(k).push([F.DAY(rs), re.startsWith('9999') ? 1e9 : F.DAY(re), parseFloat(v)]); }
  const revMode = vint.size ? 'vintages' : 'approx-120d';
  const availRule = o => o[0] + LAG, availLive = o => { const f = first.get(o[0]); return Math.max(o[0] + LAG, f ? f[1] : -1e9); };
  const valAt = (o, x, mode) => { if (mode === 'rule') return o[1];
    const vs = vint.get(o[0]); if (vs) { for (const [s, e, v] of vs) if (x >= s && x <= e) return v; }
    const f = first.get(o[0]); return f && x < f[1] + REVISE ? f[0] : o[1]; };
  const lvAt = (x, at, mode) => { const av = mode === 'rule' ? availRule : availLive; let k = -1; for (let q = 0; q < rev.length; q++) if (av(rev[q]) <= x) k = q; return k < 0 ? NaN : valAt(rev[k], at, mode); };
  const zs = F.inflZ(day, day[D.n - 1]);
  const ibOf = mode => { const rw = new Float64Array(D.n).fill(NaN);
    for (let i = 252; i < D.n; i++) { const a = lvAt(day[i], day[i], mode), b = lvAt(day[i - 252], day[i], mode); if (a > 0 && b > 0) rw[i] = a / b - 1; }
    const z = K.zscore(rw), ib = new Uint8Array(D.n); for (let j = 0; j < D.n; j++) { let c = 0; if (zs[0][j] > 1.5) c++; if (zs[2][j] > 1.5) c++; if (z[j] > 1.5) c++; ib[j] = c >= 2 ? 1 : 0; } return ib; };
  const ibR = ibOf('rule'), ibL = ibOf('live');
  const late = fr.filter(([d, , rs]) => rs > d + LAG).map(([d, , rs]) => ({ month: F.ISO(d).slice(0, 7), release: F.ISO(rs), ruleEarlyDays: rs - (d + LAG) }));
  const i0 = E.idxOfDay(D, fr[0][2], true); let diff = 0, n = 0, match = 0; const diffDays = [];
  for (let j = i0; j < D.n; j++) { n++; if (ibR[j] !== ibL[j]) { diff++; diffDays.push(F.ISO(day[j])); } if (ibR[j] === D.ib[j]) match++; }
  let k0 = 0; while (isNaN(D.rv[k0])) k0++;
  const trades = ib => { const D2 = Object.assign({}, D, { ib }); return E.runBT(D2, k0, D.n - 1, { strategy: true, inflBlock: true }, true).log.filter(e => e.type === 'exit' || e.type === 'reentry').map(e => F.ISO(e.d) + ' ' + e.type); };
  const tr = trades(ibR), tl = trades(ibL);
  const span = s => s.length ? `${s[0]}~${s[s.length - 1]}` : '';
  result.ppiPit = { revisionTiming: revMode, from: F.ISO(day[i0]), days: n, ruleEarlierThanRelease: late, ibDiffDays: diff, ibDiffSpans: diffDays.length ? [diffDays[0], diffDays[diffDays.length - 1]] : [], ruleRebuildMatchesEngine: +(match / n).toFixed(4),
    tradesRuleOnly: tr.filter(x => !tl.includes(x)), tradesLiveOnly: tl.filter(x => !tr.includes(x)) };
  console.log(`PPI(개정 시점: ${revMode}) ${F.ISO(day[i0])}~ ${n}거래일. 규칙이 실제 발표보다 먼저 쓴 달 ${late.length}개(${late.map(x => x.month + ' +' + x.ruleEarlyDays + '일').join(', ')}). 인플레 과열 판정이 다른 날 ${diff}일(${span(diffDays)}). 규칙 재구성 = 엔진 ${result.ppiPit.ruleRebuildMatchesEngine}. 매매 차이: 규칙에만 ${JSON.stringify(result.ppiPit.tradesRuleOnly)} · 실시간에만 ${JSON.stringify(result.ppiPit.tradesLiveOnly)}`);
}

// ---------- 경로 100개(과거 검증) vs 5,000개(오늘 표시): 같은 선택 모델의 RPS 비교 ----------
if (process.argv.includes('--conv')) {
  const every = +arg('--conv-every', 10), N2 = 5000, out = {}, cache = new Map();
  const rpsF = (Fh, a) => { let s = 0; for (let h = 1; h <= H; h++) s += (Fh(h) - (a <= h ? 1 : 0)) ** 2; return s / H; };
  for (const key of Object.keys(result.items)) {
    const rows = result.rows[key].filter((r, q) => q % every === 0); if (!rows.length) continue;
    const [k] = key.split(':'); let s100 = 0, s5k = 0, s0 = 0;
    for (const r of rows) {
      if (!cache.has(r.t)) cache.set(r.t, X.forecastAll(S, r.t, { nmc: N2, full: true }));
      const fc = cache.get(r.t), x = G.pick(fc, k, r.sel), F5 = h => x.full[h - 1] / N2;
      s100 += r.rm; s5k += rpsF(F5, r.a); s0 += r.r0;
    }
    out[key] = { n: rows.length, rps100: +(s100 / rows.length).toFixed(4), rps5000: +(s5k / rows.length).toFixed(4), skill100: +(1 - s100 / s0).toFixed(3), skill5000: +(1 - s5k / s0).toFixed(3) };
    console.log(`경로 수 ${key.padEnd(16)} n=${String(rows.length).padStart(3)} RPS 100개 ${out[key].rps100} · 5,000개 ${out[key].rps5000} | B0 대비 ${out[key].skill100} → ${out[key].skill5000}`);
  }
  result.convergence = { every, dates: cache.size, items: out };
}
delete result.rows;
fs.writeFileSync(path.join(ROOT, 'research', 'data', 'forecast_phase2.json'), JSON.stringify(result, null, 1));
