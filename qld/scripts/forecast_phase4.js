#!/usr/bin/env node
// 앞날 예측 4단계 실행(연구용). 규칙: research/forecast_phase4_prereg.md(커밋 41687b8). 결과를 보고 규칙을 바꾸지 않는다.
//   node scripts/forecast_phase4.js            # 개발 구간 단계 판정 → (채택이 있으면) 확인 구간 한 번(잠금) → 병목 유효성 검증
//   --skip-bottleneck                         # 병목 검증 생략
const fs = require('fs'), path = require('path'), cp = require('child_process'), ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), X = require(path.join(ROOT, 'src', 'fsim.js')), G = require(path.join(ROOT, 'src', 'fselect.js'));
const P4 = require(path.join(ROOT, 'src', 'fphase4.js')), V = require(path.join(ROOT, 'research', 'lib', 'v2.js'));
const OUT = path.join(ROOT, 'research', 'data'), LOCK = path.join(OUT, 'forecast_phase4_confirm.json'), PREREG = '41687b8';
const sha = (() => { try { return cp.execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(); } catch (e) { return null; } })();
const raw = require(path.join(ROOT, 'research', 'data', 'ndx_ms.json')); { const D = E.prepData(raw); D.name = 'P4'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'P4S' }), t0 = Date.now(), g = G.buildGrid(S, '1988-01-01', 2, { full: true });
console.error(`grid ${g.ts.length} from 1988 · ${((Date.now() - t0) / 1000).toFixed(0)}s`);
const t1 = Date.now(), PS = P4.prepare(S, g); console.error(`prepare ${((Date.now() - t1) / 1000).toFixed(0)}s`);
const log = s => console.log(s);
const dev = P4.runDev(S, g, PS, { log, reps: 5000 });
const out = { prereg: PREREG, gitSha: sha, ranAt: new Date().toISOString(), final: dev.final, dev: dev.hist };
fs.writeFileSync(path.join(OUT, 'forecast_phase4_dev.json'), JSON.stringify(out, null, 1));
const accepted = dev.hist.some(h => h.step !== 'base' && h.accepted);
if (accepted) {
  if (fs.existsSync(LOCK)) { log('확인 구간은 이미 한 번 채점했습니다: ' + LOCK); }
  else {
    const r = P4.evaluate(S, g, PS, dev.final, P4.BASE, 'confirm', { reps: 5000 });
    const passPoint = r.P2 >= r.P2base - 0.01 && r.P1 >= r.P1base - 0.05, passStat = r.P2diffCi[0] >= -0.01 && r.P1diffCi[0] >= -0.05;
    fs.writeFileSync(LOCK, JSON.stringify({ prereg: PREREG, gitSha: sha, ranAt: new Date().toISOString(), final: dev.final, res: r, passPoint, passStat }, null, 1));
    log(`[확인 1995~2009] P1 ${r.P1} (현재 ${r.P1base}, 차이 95% ${JSON.stringify(r.P1diffCi)}) · P2 ${r.P2} (현재 ${r.P2base}, 차이 95% ${JSON.stringify(r.P2diffCi)}) → 점추정 ${passPoint ? '통과' : '불통과'} · 통계적 비열등 ${passStat ? '예' : '아니오'}`);
  }
} else log('개발 단계에서 채택된 방법이 없어 확인 구간을 열지 않습니다(사전 등록 6절 3).');
if (!process.argv.includes('--skip-bottleneck')) require(path.join(ROOT, 'scripts', 'forecast_phase4_bottleneck.js'))(S, g, PS, { log, prereg: PREREG, sha });
