#!/usr/bin/env node
// 앞날 예측 3단계 실행(연구용): node scripts/forecast_phase3.js            # 개발 구간(2010~2019)에서 단계별 채택·기각
//                              node scripts/forecast_phase3.js --confirm  # 위 결과의 최종 설정을 확인 구간(2020~, 이미 본 구간)에서 한 번 채점(잠금)
// 규칙은 src/fphase3.js 머리말(2026-12-04 사전 고정, 12-05 Purge·공동 부트스트랩 보정). 확인 구간은 research/data/forecast_phase3_confirm.json이 있으면 다시 돌지 않는다.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), X = require(path.join(ROOT, 'src', 'fsim.js')), G = require(path.join(ROOT, 'src', 'fselect.js'));
const P3 = require(path.join(ROOT, 'src', 'fphase3.js')), V = require(path.join(ROOT, 'research', 'lib', 'v2.js'));
const OUT = path.join(ROOT, 'research', 'data'), LOCK = path.join(OUT, 'forecast_phase3_confirm.json'), HOLD = process.argv.includes('--confirm');
if (HOLD && fs.existsSync(LOCK)) { console.error('확인 구간은 이미 한 번 채점했습니다: ' + LOCK); process.exit(2); }
const raw = require(path.join(ROOT, 'research', 'data', 'ndx_ms.json')); { const D = E.prepData(raw); D.name = 'P3'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'P3S' }), t0 = Date.now(), g = G.buildGrid(S, '2003-01-01', 2, { full: true, extra: true });
console.error(`grid ${g.ts.length} (+3단계 후보) ${((Date.now() - t0) / 1000).toFixed(0)}s`);
const KS = P3.prepare(S, g), log = s => console.log(s);
const strip = r => ({ cfg: r.cfg, period: r.period, mean: r.mean, meanCi: r.meanCi, keys: r.keys });
const steps = P3.runSteps(S, g, KS, { log, reps: 2000 });
for (const h of steps.hist) { log(`\n[${h.step}] ${h.name} ${h.accepted ? '채택' : '기각'} · 개발 평균 ${h.mean} 95%(근사) ${JSON.stringify(h.res.meanCi)}`);
  for (const [k, v] of Object.entries(h.res.keys)) log(`  ${k.padEnd(9)} ${v.label.padEnd(6)} n=${String(v.n).padStart(4)} B1 대비 ${v.vsB1} 사건 ${JSON.stringify(v.ciEpisode)} 블록 ${JSON.stringify(v.ciBlock)} (${v.episodes}개)`); }
const dev = { built: new Date().toISOString(), rule: 'src/fphase3.js 머리말', final: steps.final, steps: steps.hist.map(h => ({ step: h.step, name: h.name, accepted: h.accepted, gain: h.gain ?? null, worse: h.worse || [], res: strip(h.res) })) };
fs.writeFileSync(path.join(OUT, 'forecast_phase3_dev.json'), JSON.stringify(dev, null, 1));
log(`\n최종 설정(개발 구간 기준): ${JSON.stringify(steps.final)}`);
if (HOLD) {
  const base = P3.STEPS[0][1], rb = P3.evaluate(S, g, KS, base, P3.CONFIRM, { reps: 5000 }), rf = P3.evaluate(S, g, KS, steps.final, P3.CONFIRM, { reps: 5000 });
  const dm = rf.mean - rb.mean, dr = (rf.keys['regime:0']?.vsB1 ?? 0) - (rb.keys['regime:0']?.vsB1 ?? 0), adopt = dm >= -0.01 && dr >= -0.05;
  const lock = { ranAt: new Date().toISOString(), cfgHash: crypto.createHash('sha256').update(JSON.stringify(steps.final)).digest('hex').slice(0, 12), final: steps.final,
    base: strip(rb), finalRes: strip(rf), meanDiff: +dm.toFixed(4), reentryDiff: +dr.toFixed(4), adopt, rule: '평균 ≥ 현재 − 0.01, 이탈→복귀 ≥ 현재 − 0.05' };
  fs.writeFileSync(LOCK, JSON.stringify(lock, null, 1));
  log(`\n[확인 구간 2020~, 이미 본 구간] 현재 평균 ${rb.mean} ${JSON.stringify(rb.meanCi)} · 최종 설정 평균 ${rf.mean} ${JSON.stringify(rf.meanCi)} · 차이 ${dm.toFixed(4)} · 복귀 차이 ${dr.toFixed(4)} → ${adopt ? '채택' : '기각'}`);
  for (const k of Object.keys(rf.keys)) log(`  ${k.padEnd(9)} 현재 ${rb.keys[k]?.vsB1} → 최종 ${rf.keys[k].vsB1} 사건 ${JSON.stringify(rf.keys[k].ciEpisode)} (${rf.keys[k].episodes}개)`);
}
