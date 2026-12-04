// node --test qld/src/fleak.test.js : 앞날 예측의 정합성·미래 정보 누출·원장 불변성
//   1) 마지막 날 상태: 오늘 종가로 확정된 매매가 예측 시작 상태에 들어가는지
//   2) Prefix 테스트: 자료를 신호일까지 실제로 잘라 돌린 예측 = 전체 자료로 같은 날 낸 예측
//   3) 발표 시점 테스트: 신호일까지 공개되지 않은 매크로 값(관측일 + 발표 시차 > 신호일)을 바꿔도 예측이 그대로인지
//   4) 확률·분위수: cdf 단조·0~1·개수 일치, 분위수 = 누적확률이 처음 25/50/75% 이상인 날
//   5) 경로 수: 5,000개와 2,500개 결과가 표본오차 안
//   6) 원장: 같은 입력으로 다시 돌리면 줄이 늘지 않고, 입력이 바뀌면 rev가 올라가며 첫 발행은 그대로
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const E = require('./engine.js'), F = require('./forecast.js'), X = require('./fsim.js'), V = require('../research/lib/v2.js');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'data', 'ndx_ms.json'), 'utf8'));
{ const D = E.prepData(raw); D.name = 'LEAKFULL'; raw.ib = Array.from(V.inflBlock(D)); }
const S = X.prepare(raw, { name: 'LEAKS' });
const wk = d => Math.floor((d + 5) / 7);
function cut(t, name) {
  const r = { d0: raw.d0, dd: raw.dd.slice(0, t), weekDone: wk(F.sessionsAfter(S.D.day[t], 1)[0]) !== wk(S.D.day[t]) };
  for (const k of ['px', 'rq', 'tb', 'fx', 'ms']) r[k] = raw[k].slice(0, t + 1);
  const D = E.prepData(r); D.name = name; r.ib = Array.from(V.inflBlock(D)); return r;
}
const signalDays = []; for (let j = S.D.n - 2500; j < S.D.n - 1; j++) if (S.rs.reg[j] !== S.rs.reg[j - 1]) signalDays.push(j);

test('마지막 날 상태: 신호일에서 자른 자료의 시작 국면·마지막 복귀일 = 전체 자료, 확정 매매 종류도 맞음', () => {
  assert.ok(signalDays.length >= 4);
  for (const s of signalDays.slice(-6)) {
    const r = cut(s, 'LAST' + s), D = E.prepData(r), rs = F.regimeSeries(D, r);
    assert.strictEqual(rs.reg[s], S.rs.reg[s], F.ISO(S.D.day[s]));
    assert.strictEqual(rs.lastEntry[s], S.rs.lastEntry[s], F.ISO(S.D.day[s]));
    assert.strictEqual(rs.hold, S.rs.reg[s - 1]);
    assert.strictEqual(rs.confirmed, S.rs.reg[s] ? 'reentry' : 'exit');
  }
});

test('Prefix: 신호일까지 자른 자료로 낸 모든 후보 예측 = 전체 자료로 같은 날 낸 예측', () => {
  const ts = [S.D.n - 1500, S.D.n - 700, signalDays[signalDays.length - 1], S.D.n - 90];
  for (const t of ts) {
    const r = cut(t, 'PFX' + t), Sc = X.prepare(r, { name: 'PFXS' + t });
    const a = X.forecastAll(S, t, { nmc: 40 }), b = X.forecastAll(Sc, t, { nmc: 40 });
    assert.deepStrictEqual(b.now, a.now, F.ISO(S.D.day[t]));
    assert.deepStrictEqual(b.infl, a.infl, F.ISO(S.D.day[t]));
    for (const c in a.res) for (const k in a.res[c]) assert.deepStrictEqual(b.res[c][k], a.res[c][k], `${F.ISO(S.D.day[t])} ${c} ${k}`);
  }
});

test('발표 시점: 신호일에 아직 공개 전인 달러·PPI·유가 값을 바꿔도 예측이 같다', () => {
  const t = S.D.n - 400, cutDay = S.D.day[t], a = X.forecastAll(S, t, { nmc: 40 });
  const saved = [];
  for (const [nm, lag] of F.INFL) { const obs = F.readCsv(nm); let k = 0;
    for (const o of obs) if (o[0] + lag > cutDay) { saved.push([o, o[1]]); o[1] *= 3; k++; }
    assert.ok(k > 5, nm); }
  try { const b = X.forecastAll(S, t, { nmc: 40 }); assert.deepStrictEqual(b.infl, a.infl); for (const c in a.res) assert.deepStrictEqual(b.res[c], a.res[c], c); }
  finally { for (const [o, v] of saved) o[1] = v; }
  // VXN은 하루 늦게: 신호일 값 = 신호일 전날까지 공개된 마지막 값
  const vx = F.readCsv('VXNCLS').filter(o => o[0] + 1 <= cutDay).pop();
  assert.strictEqual(S.vxn[t], vx[1]);
});

test('확률·분위수: cdf 단조·0~1·개수 일치, 분위수는 누적확률이 처음 25/50/75% 이상인 날', () => {
  const f = X.forecastAll(S, S.D.n - 300, { nmc: 200 });
  for (const c in f.res) for (const k in f.res[c]) { const r = f.res[c][k]; if (!r.cdf) continue;
    for (let q = 0; q < r.cdf.length; q++) { assert.ok(r.cdf[q] >= 0 && r.cdf[q] <= 1); assert.strictEqual(r.cdf[q], r.cnt[q] / r.n); if (q) assert.ok(r.cdf[q] >= r.cdf[q - 1]); } }
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let it = 0; it < 200; it++) {
    const N = 4 + Math.floor(rnd() * 60), a = Array.from({ length: N }, () => 1 + Math.floor(rnd() * (X.H + 1)));
    const s = X.summarizeFlips(a), first = f => { for (let h = 1; h <= X.H + 1; h++) if (a.filter(x => x <= h).length / N >= f - 1e-12) return h; };
    assert.strictEqual(s.p, first(0.5)); assert.strictEqual(s.q1, first(0.25)); assert.strictEqual(s.q3, first(0.75));
  }
});

test('경로 수: 5,000개와 2,500개의 확률 차이가 표본오차 4배 안', () => {
  const t = S.D.n - 1, a = X.forecastAll(S, t, { nmc: 5000 }), b = X.forecastAll(S, t, { nmc: 2500 });
  for (const k of ['vol', 'trend', 'regime:mc']) a.res['mc-V8'][k].cdf.forEach((p, q) => {
    const p2 = b.res['mc-V8'][k].cdf[q], se = Math.sqrt(Math.max(p * (1 - p), 1e-4) / 2500); assert.ok(Math.abs(p - p2) <= 4 * se + 1e-9, `${k} ${q} ${p} ${p2}`); });
});

test('원장: 같은 입력이면 그대로, 입력이 바뀌면 rev가 올라가고 첫 발행은 남는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fcl-')), rf = path.join(dir, 'raw.json'), lf = path.join(dir, 'log.json');
  const r = Object.assign({}, raw, { weekDone: true }); fs.writeFileSync(rf, JSON.stringify(r)); fs.writeFileSync(lf, '[]');
  const env = Object.assign({}, process.env, { FC_GRID_FROM: '2023-01-01', FC_GRID_STEP: '20', FC_NMC_LIVE: '200', FC_M3_GRID_FROM: '2023-01-01', FC_M3_GRID_STEP: '20' });
  const run = () => JSON.parse(cp.execFileSync('node', [path.join(__dirname, '..', 'scripts', 'forecast_daily.js'), rf, lf], { env, maxBuffer: 1 << 28 }).toString().trim().split('\n').pop());
  const o1 = run(); fs.writeFileSync(lf, JSON.stringify(o1.log)); assert.strictEqual(o1.log.length, 1); assert.strictEqual(o1.log[0].rev, 0);
  // Shadow M3는 rec.shadow에 따로: 표시 모델(fsim-2.1) items에는 혼합 정보가 섞이지 않는다
  assert.strictEqual(o1.log[0].model, 'fsim-2.1'); assert.strictEqual(o1.log[0].shadow.model, 'fsim-3.0-m3');
  for (const k in o1.log[0].items) { assert.ok(!('mix' in o1.log[0].items[k])); assert.ok('mix' in o1.log[0].shadow.items[k]); }
  const o2 = run(); assert.deepStrictEqual(o2.log, o1.log);
  r.ms = r.ms.slice(); r.ms[r.ms.length - 1] = (r.ms[r.ms.length - 1] || 0) + 0.01; fs.writeFileSync(rf, JSON.stringify(r));
  const o3 = run(); assert.strictEqual(o3.log.length, 2); assert.deepStrictEqual(o3.log[0], o1.log[0]); assert.strictEqual(o3.log[1].rev, 1);
  assert.strictEqual(o3.forecast.rev, 1); assert.notStrictEqual(o3.log[1].inputHash, o1.log[0].inputHash);
});

test('2단계 검증: 구조와 구간 순서(작은 격자)', () => {
  const G = require('./fselect.js'), VF = require('./fverify.js');
  const g = G.buildGrid(S, '2019-01-01', 10, { full: true, nmc: 100 }), r = VF.verify(S, g, { reps: 200, from: '2021-01-01' });
  assert.ok(Object.keys(r.items).length >= 6);
  for (const v of Object.values(r.items)) for (const c of [v.rps.ciB0.episode, v.rps.ciB0.block, v.rps.ciB1.episode, v.rps.ciB1.block]) { assert.ok(c.lo <= c.hi); assert.ok(c.groups >= 1); }
});
