#!/usr/bin/env node
// Shadow M3 동일성 점검(2026-12-05): 실전 M3(src/fm3.js)가 4단계 연구(src/fphase4.js, 사전 등록 41687b8)와 같은 것을 계산하는지 확인한다.
//   1) 1988년 격자 모든 표본에서 실전 선택(selectAtTime, 오늘처럼 시점으로 누적) = 연구 선택(select, 격자 누적): 구성 후보·가중치·n_eff·대체 여부
//   2) 확인 구간(1995~2009) 채점을 지금 코드로 다시 해 잠금 파일(forecast_phase4_confirm.json)과 같은지
//   3) 개발 구간 M3 지표를 다시 계산해 forecast_phase4_dev.json과 같은지(자료가 하루 이상 늘면 개발 구간 끝부분이 달라질 수 있다)
// 결과: research/data/forecast_m3_shadow_check.json
const fs = require('fs'), path = require('path'), cp = require('child_process'), ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'src', 'engine.js')), X = require(path.join(ROOT, 'src', 'fsim.js')), G = require(path.join(ROOT, 'src', 'fselect.js'));
const P4 = require(path.join(ROOT, 'src', 'fphase4.js')), M3 = require(path.join(ROOT, 'src', 'fm3.js')), V = require(path.join(ROOT, 'research', 'lib', 'v2.js'));
const raw = require(path.join(ROOT, 'research', 'data', 'ndx_ms.json')); { const D = E.prepData(raw); D.name = 'M3C'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'M3CS' }), T = {};
let t0 = Date.now(); const g = G.buildGrid(S, M3.GRID.from, M3.GRID.step, { full: true }); T.grid = (Date.now() - t0) / 1000;
t0 = Date.now(); const PS = P4.prepare(S, g); T.prepare = (Date.now() - t0) / 1000;
let n = 0; const bad = [];
for (const key in PS.KS) { const K = PS.KS[key];
  for (let r = 0; r < K.n; r++) { const i = K.rows[r], vok = !!PS.vokG[i], a = P4.select(PS, key, r, M3.CFG), b = P4.selectAtTime(PS, g, key, g.ts[i], vok, M3.CFG); n++;
    if (a.a !== b.a || a.b !== b.b || a.w !== b.w || a.neff !== b.neff || a.fb !== b.fb || a.bLevel !== b.bLevel) bad.push({ key, r }); } }
const lock = require(path.join(ROOT, 'research', 'data', 'forecast_phase4_confirm.json')), dev = require(path.join(ROOT, 'research', 'data', 'forecast_phase4_dev.json'));
const rc = P4.evaluate(S, g, PS, lock.final, P4.BASE, 'confirm', { reps: 5000 });
const f = ['P1', 'P1base', 'P2', 'P2base', 'P1diffCi', 'P2diffCi', 'P2stratDiffCi'], same = (x, y) => JSON.stringify(f.map(k => x[k])) === JSON.stringify(f.map(k => y[k]));
const keyDiff = Object.keys(lock.res.keys).filter(k => !rc.keys[k] || rc.keys[k].vsB1 !== lock.res.keys[k].vsB1 || rc.keys[k].n !== lock.res.keys[k].n);
const hM3 = dev.dev.find(h => h.step === 'M3'), rd = P4.evaluate(S, g, PS, hM3.cfg, P4.BASE, 'dev', { reps: 200 });
const sha = (() => { try { return cp.execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(); } catch (e) { return null; } })();
const out = { ranAt: new Date().toISOString(), gitSha: sha, dataLast: S.D.n ? new Date(S.D.day[S.D.n - 1] * 864e5).toISOString().slice(0, 10) : null,
  grid: { from: M3.GRID.from, step: M3.GRID.step, n: g.ts.length, nmc: g.nmc }, timing: T,
  selection: { rows: n, mismatch: bad.length, examples: bad.slice(0, 5) },
  confirm: { identical: same(rc, lock.res) && !keyDiff.length, now: Object.fromEntries(f.map(k => [k, rc[k]])), lock: Object.fromEntries(f.map(k => [k, lock.res[k]])), keyDiff },
  dev: { now: { P1: rd.P1, P2: rd.P2 }, stored: { P1: hM3.res.P1, P2: hM3.res.P2 }, identical: rd.P1 === hM3.res.P1 && rd.P2 === hM3.res.P2 } };
fs.writeFileSync(path.join(ROOT, 'research', 'data', 'forecast_m3_shadow_check.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ selection: out.selection, confirm: out.confirm.identical, dev: out.dev, timing: T }));
if (bad.length || !out.confirm.identical) process.exit(1);
