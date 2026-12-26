#!/usr/bin/env node
// T24 (2026-11-07): external-audit checks pre-registered in steps/T24-plan.md (committed before any result).
// Does not change the strategy, the engine, the page or the daily alert. Scored variants go to trials.jsonl as step T24.
//   node lib/t24.js simple                      A: G1 200-day MA, G2 10-month SMA, QQQ DCA (reference) vs v2 / v1 / DCA
// Tables use weekly 1,000,000 KRW (the user's amount); standard scores use weekly 700,000 KRW (comparable with trials.jsonl).
const fs = require('fs'), path = require('path');
const C = require('./core.js'), { med } = C, V2 = require('./v2.js');
const { E, load, sets, episodes, eraWins, allStarts, day } = require('./data.js');
const R = path.join(__dirname, '..');
const args = process.argv.slice(2), cmd = args[0];
const pc = (x, d = 1) => (x * 100).toFixed(d);
const sg = (x, d = 1) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d);
const qtl = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]; };
const W = 1e6;

// ---------- the two published rules, as exitSig/enterSig arrays by signal day (the engine trades at the next close) ----------
// G1 Gayed & Bilello (2016): index above its 200-day simple moving average -> hold the 2x fund, below -> T-bills. Daily, no band.
function g1(D) {
  const n = D.n, m = D.ma[200], ex = new Uint8Array(n), en = new Uint8Array(n);
  for (let j = 0; j < n; j++) if (!isNaN(m[j])) { ex[j] = D.px[j] < m[j] ? 1 : 0; en[j] = D.px[j] > m[j] ? 1 : 0; }
  return { exitSig: ex, enterSig: en, sigName: '200일선' };
}
// G2 Faber (2007): on the last trading day of a month, close vs the mean of the last 10 month-end closes (this one included).
function g2(D) {
  const n = D.n, ex = new Uint8Array(n), en = new Uint8Array(n), me = [];
  for (let j = 0; j < n - 1; j++) if (D.month[j + 1] !== D.month[j]) {
    me.push(D.px[j]);
    if (me.length >= 10) { let s = 0; for (let k = me.length - 10; k < me.length; k++) s += me[k]; const a = s / 10; ex[j] = D.px[j] < a ? 1 : 0; en[j] = D.px[j] > a ? 1 : 0; }
  }
  return { exitSig: ex, enterSig: en, sigName: '10개월선' };
}
// QQQ (1x) DCA with the same engine tax handling: always "slow" (QQQ), never exits
const qqq = D => ({ strategy: true, rule: 'final', votes: 99, strongVotes: 99, useMacro: false, slowSig: new Uint8Array(D.n).fill(1), slowName: 'QQQ' });

const memo = new Map();
const cached = (D, key, f) => { const k = (D.name || '?') + '|' + key; if (!memo.has(k)) memo.set(k, f(D)); return memo.get(k); };
const ibStd = D => (D.ib || (D.ib = V2.inflBlock(D)));
const STR = [
  ['v2', D => (ibStd(D), { strategy: true, rule: 'final', inflBlock: true })],
  ['v1', () => ({ strategy: true, rule: 'final' })],
  ['G1 200일선', D => Object.assign({ strategy: true }, cached(D, 'g1', g1))],
  ['G2 10개월선', D => Object.assign({ strategy: true }, cached(D, 'g2', g2))],
  ['DCA', () => ({ strategy: false })],
  ['QQQ 적립(참고)', D => cached(D, 'qqq', qqq)],
];
const run = (D, a, b, p, weekly = W, extra = {}) => E.runBT(D, a, b, Object.assign({ weeklyKRW: weekly, initialKRW: 0 }, p, extra), false);
const stats = rs => { const irr = rs.map(r => r.irr); return { med: med(irr), p10: qtl(irr, 0.1), min: Math.min(...irr), mdd: med(rs.map(r => r.mddTwr)), irr }; };

const hist = (file, name) => { const D = E.prepData(JSON.parse(fs.readFileSync(path.join(R, 'data', file))), 2, 0.0089); D.name = name; D.ib = V2.inflBlockHist(D); return D; };

// standard score (weekly 700,000, champion v2 as base), logged as T24 like every other scored variant
const CFG = { money: { weekly: 700000 } };
function evaluateP(pf, dsMap = null) {
  const pick = D => (dsMap ? dsMap[D.name] : D);
  const out = { sets: {}, episodes: {}, full: null };
  for (const S of sets(1)) { const D = pick(S.D); out.sets[S.key] = S.w.map(([a, b]) => slim(run(D, a, b, pf(D), 700000))); }
  for (const ep of episodes()) { const D = pick(ep.D); out.episodes[ep.key] = slim(run(D, ep.i0, ep.i1, pf(D), 700000)); }
  const { ND } = load(), D = pick(ND); out.full = slim(run(D, E.idxOfDay(D, day('1999-01-04'), true), D.n - 1, pf(D), 700000));
  return out;
}
const slim = r => ({ irr: r.irr, mdd: r.mddTwr == null ? NaN : r.mddTwr, mddVal: r.mddValue, fin: r.finalAfter, exits: r.exits || 0, tax: r.taxesPaid || 0 });
function score(name, pf, dsMap = null) {
  const s = C.summarize(evaluateP(pf, dsMap), CFG);
  C.logTrial(Object.assign({ step: 'T24', by: 'audit', name }, CFG, { params: { audit: name } }), s);
  return s;
}

// =====================================================================================================================
if (cmd === 'simple') {
  const AS = allStarts(), tab = {};
  console.log('■ A. 표준 5개 세트 · 시작 월 1~12 전부 · 주 100만 · 세후 원화 IRR: 중앙 / 하위10% / 최악 · 시간가중 MDD 중앙');
  for (const S of AS) {
    tab[S.key] = {};
    console.log(`  ${S.key} (구간 ${S.w.length}개)`);
    for (const [nm, pf] of STR) { const p = pf(S.D); const st = stats(S.w.map(([a, b]) => run(S.D, a, b, p))); tab[S.key][nm] = st;
      console.log(`    ${nm.padEnd(12)} ${pc(st.med).padStart(5)} / ${pc(st.p10).padStart(5)} / ${pc(st.min).padStart(6)} · MDD ${pc(st.mdd, 0)}`); }
  }
  // exits since 1999 on the full Nasdaq-100 series, and full-period IRR
  { const { ND, SP } = load();
    for (const D of [ND, SP]) { const a = E.idxOfDay(D, day('1999-01-04'), true);
      console.log(`  ${D.name} 1999-01~끝 매매(이탈) 횟수 · 전체 IRR: ` + STR.map(([nm, pf]) => { const r = run(D, a, D.n - 1, pf(D)); return `${nm} ${r.exits || 0}회 ${pc(r.irr)}%`; }).join(' · ')); } }
  // eras
  const ERA = [['1928~49 S&P 2배 (손대지 않은 시대, T23 틀)', hist('hist_spx1928.json', 'SPX1928'), [[1929, 1940, 10], [1929, 1945, 5]], '1949-12-31'],
    ['1960~85 S&P 2배 (T08 틀, v2 선택에 쓰임: 보고만)', hist('hist_spx.json', 'SPX1960'), [[1961, 1975, 10], [1961, 1980, 5]], '1985-12-31']];
  const era = {};
  for (const [title, D, specs, last] of ERA) {
    console.log(`■ ${title}: IRR 중앙 / 최악 · 시간가중 MDD 중앙 · 매매 중앙`); era[title] = {};
    for (const [y0, y1, len] of specs) {
      const w = eraWins(D, y0, y1, len, day(last)); era[title][len] = {};
      console.log(`  ${len}년 (${y0}~${y1} 시작, 1·7월, 구간 ${w.length}개)`);
      for (const [nm, pf] of STR) { const p = pf(D); const rs = w.map(([a, b]) => run(D, a, b, p)); const st = stats(rs); era[title][len][nm] = st;
        console.log(`    ${nm.padEnd(12)} ${pc(st.med).padStart(5)} / ${pc(st.min).padStart(6)} · MDD ${pc(st.mdd, 0)} · 매매 ${med(rs.map(r => r.exits || 0))}`); }
    }
  }
  // pre-registered judgment (steps/T24-plan.md A)
  console.log('■ 판정 (사전 등록)');
  const E28 = era[ERA[0][0]];
  for (const g of ['G1 200일선', 'G2 10개월선']) {
    const j1 = AS.map(S => { const a = tab[S.key][g], v = tab[S.key].v2; return { k: S.key, ok: a.med >= v.med - 0.01 && a.min >= v.min - 0.02, dm: a.med - v.med, dw: a.min - v.min }; });
    const J1 = j1.every(x => x.ok);
    const j2 = [10, 5].map(len => { const a = E28[len][g], v = E28[len].v1; return { len, ok: a.min >= v.min && a.mdd >= v.mdd, dw: a.min - v.min, dd: a.mdd - v.mdd }; });
    const J2 = j2.every(x => x.ok);
    const verdict = J1 && J2 ? '단순 규칙이 v2와 비열등하고 손대지 않은 시대에서 더 강함: 챔피언 교체 후보(사용자 결정)'
      : J2 ? '1986~에서는 v2가 낫지만(v2는 이 데이터로 고름) 손대지 않은 시대에서는 단순 규칙이 낫다: 교체하지 않고 페이지 참고선 후보'
      : J1 ? '비열등이지만 장기 확인 실패: 기록만' : 'v2 유지';
    console.log(`  ${g}: J1 ${J1 ? '통과' : '실패'} (${j1.map(x => `${x.k} ${sg(x.dm)}/${sg(x.dw)}${x.ok ? '' : '✗'}`).join(' · ')}) · J2 ${J2 ? '통과' : '실패'} (${j2.map(x => `${x.len}년 최악 ${sg(x.dw)} MDD ${sg(x.dd)}${x.ok ? '' : '✗'}`).join(' · ')}) → ${verdict}`);
  }
  // standard scores vs champion v2 (logged)
  console.log('■ 표준 점수 (주 70만, 챔피언 v2 대비; trials.jsonl T24 기록)');
  for (const [nm, pf] of STR.filter(([nm]) => !['v2', 'DCA'].includes(nm))) { const s = score(nm, pf); console.log('  ' + C.printBrief(nm, s)); }
}

else console.log('usage: node lib/t24.js simple');
