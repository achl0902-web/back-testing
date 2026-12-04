#!/usr/bin/env node
// 매일 빌드(scripts/build.py)에서 부른다: node scripts/forecast_daily.js RAW.json LOG.json
//   RAW: 빌드가 만든 신호 자료(d0·dd·px·rq·tb·fx·ms·ib·weekDone), LOG: 지금까지의 예측 원장(data/forecast_log.json)
// 출력(JSON 한 줄): forecast(오늘 예측, status.json·페이지), log(원장: 지우지 않고 덧붙임), calib(검증 요약, data/forecast_calib.json)
// 파일은 쓰지 않는다. 언제 저장할지는 build.py가 정한다(오래된 자료·연구용 빌드에서는 저장하지 않음).
//
// 방법(src/fsim.js, src/fselect.js): 2003년부터 2거래일마다 후보 모델 전부로 예측을 다시 만들고(경로 100개, 약 70초),
// 항목·지금 상태마다 지난 5년 결과가 다 나온 예측의 확률 점수가 가장 좋은 모델을 고른다. 오늘 예측은 고른 모델로 경로 5,000개를
// 한 번 돌려 내고, 복귀 병목 분석(reentryBottleneck)도 같은 5,000개 경로로 계산한다.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');
const F = require(path.join(ROOT, 'src', 'forecast.js')), X = require(path.join(ROOT, 'src', 'fsim.js')), G = require(path.join(ROOT, 'src', 'fselect.js'));
const VF = require(path.join(ROOT, 'src', 'fverify.js'));
const MODEL = 'fsim-2.1';   // 예측 방식이 바뀌면 올린다(원장·채점이 버전을 구분)
const raw = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let log = []; try { log = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')).filter(r => r.v === 2); } catch (e) { }   // v1(단일 경로) 기록은 버린다

// FC_GRID_FROM·FC_GRID_STEP·FC_NMC_LIVE: 테스트에서만 줄여 쓴다(매일 빌드는 기본값)
const ENV = process.env, GFROM = ENV.FC_GRID_FROM || '2003-01-01', GSTEP = +(ENV.FC_GRID_STEP || 2);
const S = X.prepare(raw), D = S.D, t = D.n - 1, day = Array.from(D.day), H = X.H, N = +(ENV.FC_NMC_LIVE || X.NMC_LIVE);
const g = G.buildGrid(S, GFROM, GSTEP, { full: true });
// 2단계 검증(강화 기준 B1·신뢰구간): 매일 다시 계산(반복 2,000번, 약 1분)
const VR = VF.verify(S, g, { reps: +(ENV.FC_VERIFY_REPS || 2000) });
const cons = {}; for (const [m, v] of Object.entries(S.EV.ppi_consensus || {})) if (v && isFinite(v.mom)) cons[m] = v.mom;
const LBL = Object.fromEntries(F.ITEMS);
function dateAfter(tt, h) { if (h == null || h > H) return null; if (h === 0) return F.ISO(D.day[tt]); const k = Array.from(D.day.slice(tt + 1, tt + 1 + h));
  return F.ISO(k.length >= h ? k[h - 1] : F.sessionsAfter(k.length ? k[k.length - 1] : D.day[tt], h - k.length).pop()); }

// 항목마다 시작 상태(오늘 종가 신호까지 처리한 뒤)와 모델 선택. 복귀·이탈의 now는 지금 실제 보유(체결 기준)
const sels = {}; for (const [k] of F.ITEMS) { const st = S.A[k][t]; sels[k] = { start: st, sel: G.selectProb(g, k, st, t) }; }
const regPrice = sels.regime.sel.cand.split(':')[0];
const fc = X.forecastAll(S, t, { cons, nmc: N, keepPaths: regPrice });            // 오늘 표시용 5,000개 경로(모든 항목·병목 공통)
const thr = F.trendThreshold(raw, t, { regime: S.A.regime[t] ? 'in' : 'out', lastEntry: S.rs.lastEntry[t] });
const confirmed = S.rs.confirmed;                                               // 'exit' | 'reentry' | null
const items = [], calib = { built: new Date().toISOString().slice(0, 10), model: MODEL, from: GFROM, step: GSTEP, nmcGrid: X.NMC, scoredFrom: '2010-01-01', rule: 'selectProb 매 격자 재선택, 기본 모델 구간 포함', items: {} };
for (const [k] of F.ITEMS) {
  const { start, sel } = sels[k], isReg = k === 'regime', now = isReg ? S.rs.hold : start;
  const sk = G.probSkill(g, k, start, day), other = G.probSkill(g, k, start ? 0 : 1, day);
  calib.items[k] = { start, [start ? 'on' : 'off']: sk, [start ? 'off' : 'on']: other };
  let r = G.pick(fc, k, sel.cand);
  if (isReg && confirmed) r = { p: 0, q1: 0, q3: 0, cdf: X.CK.map(() => 1), cnt: X.CK.map(() => N), n: N };   // 오늘 종가로 이미 확정: 신호일 = 오늘
  const p20 = r.cdf[X.CK.indexOf(20)], relBin = sk.rel ? sk.rel[Math.min(9, Math.floor(p20 * 10))] : null;
  const it = { k, label: LBL[k], now, cand: sel.cand, candLabel: sel.cand.split(':').map(c => X.LABEL[c] || c).join(' + '), selN: sel.n, fallback: !!sel.fallback,
    p: r.p, date: dateAfter(t, r.p), q1: dateAfter(t, r.q1), q3: dateAfter(t, r.q3), cdf: r.cdf, skill: sk.skill ?? null, skillN: sk.n, mae: sk.mae ?? null,
    // 아래는 2026-12-04 1단계에서 추가한 필드
    cnt: r.cnt, mcse: r.cdf.map(p => +Math.sqrt(p * (1 - p) / N).toFixed(4)), start,
    reliability: relBin && relBin.n ? { h: 20, lo: relBin.lo, hi: relBin.hi, n: relBin.n, pred: relBin.pred, obs: relBin.obs } : null };
  const vr = VR.items[k + ':' + start];
  // 2단계: 실전 선택 예측의 RPS 개선율(B0 기후값, B1 강화 기준)과 B1 대비 95% 신뢰구간(사건·120거래일 블록 부트스트랩)
  it.verify = vr ? { metric: 'rps', n: vr.n, fallbackN: vr.fallbackN, vsB0: vr.rps.vsB0, vsB1: vr.rps.vsB1,
    ciB1: { episode: [vr.rps.ciB1.episode.lo, vr.rps.ciB1.episode.hi], block: [vr.rps.ciB1.block.lo, vr.rps.ciB1.block.hi] },
    ciB0: { episode: [vr.rps.ciB0.episode.lo, vr.rps.ciB0.episode.hi], block: [vr.rps.ciB0.block.lo, vr.rps.ciB0.block.hi] },
    episodes: vr.rps.ciB1.episode.groups, blocks: vr.rps.ciB1.block.groups,
    beatsB1: vr.rps.ciB1.episode.lo > 0 && vr.rps.ciB1.block.lo > 0 } : null;
  if (isReg) Object.assign(it, { next: start, confirmed: confirmed ? { type: confirmed, signalDate: F.ISO(D.day[t]), tradeDate: dateAfter(t, 1) } : null,
    scope: start ? 'technical-exit-only' : 'reentry' });
  items.push(it);
}
// 복귀 병목: 고른 복귀 모델과 같은 5,000개 경로. 표시 확률과 개수가 하나라도 다르면 싣지 않는다
const reg = items.find(x => x.k === 'regime');
let bottleneck = null;
if (reg && reg.start === 0 && !confirmed) {
  const inflMode = reg.cand.split(':')[1], paths = fc.res[regPrice].paths;
  bottleneck = X.reentryBottleneck(paths, inflMode === 'flat' ? [fc.inflF.ib] : fc.inflM.map(x => x.ib), reg.p);
  if (bottleneck) {
    if (bottleneck.horizons.some((x, i) => x.n !== N || x.count !== reg.cnt[i])) bottleneck = null;
    else if (bottleneck.before) bottleneck.before.date = dateAfter(t, bottleneck.before.h);
  }
}
// 앞날 창 안의 일정
const last = fc.fut[H - 1], ev = [];
for (const [kind, nm] of [['fomc', 'FOMC 결정'], ['cpi', 'CPI'], ['ppi', 'PPI'], ['jobs', '고용']]) for (const s of S.EV[kind] || []) { const d = F.DAY(s); if (d > D.day[t] && d <= last) ev.push({ date: s, kind, name: nm }); }
ev.sort((a, b) => a.date < b.date ? -1 : 1);

// ---------- 예측 원장: 지우지 않고 덧붙인다 ----------
// 같은 신호일에 다시 돌아도 입력·모델·결과가 같으면 새 줄을 만들지 않고, 하나라도 다르면 rev를 올려 덧붙인다(첫 발행 rev 0은 그대로 남음)
let gitSha = process.env.GITHUB_SHA || null; if (!gitSha) try { gitSha = cp.execSync('git rev-parse HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (e) { }
const tail = k => raw[k] ? raw[k].slice(-300) : null, lastObs = nm => { const o = F.readCsv(nm); return o.length ? o[o.length - 1] : null; };
const inputHash = crypto.createHash('sha256').update(JSON.stringify({ d0: raw.d0, n: raw.px.length, dd: raw.dd.slice(-300), px: tail('px'), rq: tail('rq'), tb: tail('tb'), fx: tail('fx'), ms: tail('ms'), ib: tail('ib'),
  weekDone: raw.weekDone, ev: S.EV, vxn: lastObs('VXNCLS'), dxy: lastObs('Y_DXY'), ppi: lastObs('PPIACO'), oil: lastObs('DCOILWTICO') })).digest('hex').slice(0, 16);
const recItems = Object.fromEntries(items.map(x => [x.k, { now: x.now, start: x.start, cand: x.cand, p: x.p, cdf: x.cdf }]));
const same = log.filter(r => r.date === F.ISO(D.day[t])), prevRev = same.length ? same[same.length - 1] : null;
let rec;
if (prevRev && prevRev.model === MODEL && prevRev.inputHash === inputHash && JSON.stringify(prevRev.items) === JSON.stringify(recItems)) rec = prevRev;
else {
  rec = { v: 2, date: F.ISO(D.day[t]), rev: same.length ? Math.max(...same.map(r => r.rev ?? 0)) + 1 : 0, issuedAt: new Date().toISOString(), model: MODEL, gitSha,
    inputHash, seed: D.day[t] * 7919 + 17, nmc: N, confirmed: confirmed || null, items: recItems, ...(thr ? { thr } : {}) };
  log = log.concat([rec]).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.rev ?? 0) - (b.rev ?? 0));   // 어떤 줄도 지우지 않는다
}
// ---------- 채점: 기간마다 그 기간이 지난 예측 전부(바뀐 것·안 바뀐 것 모두) ----------
function scoreRec(r) {
  const tt = day.indexOf(F.DAY(r.date)); if (tt < 0) return null; const o = {}, seen = t - tt;
  for (const [k] of F.ITEMS) { const it = r.items[k]; if (!it) continue; const st = it.start ?? it.now;
    let a = null;
    if (k === 'regime' && st === 1) { const b = X.actualTechExit(S, tt); a = b != null && b <= H ? b : null; }   // 보유 중 = 기술적 이탈로 채점(예측 대상과 같은 사건)
    else for (let h = 1; h <= Math.min(H, seen); h++) if (S.A[k][tt + h] !== st) { a = h; break; }
    const hz = X.CK.map((h, q) => (a != null && a <= h) || seen >= h ? { h, p: it.cdf[q], y: a != null && a <= h ? 1 : 0 } : null);
    o[k] = { a, seen, hz, err: a != null || seen >= H ? (a ?? H + 1) - it.p : null };
  }
  return o;
}
const firstOf = {}, latestOf = {}; for (const r of log) { if (!(r.date in firstOf) || (r.rev ?? 0) < (firstOf[r.date].rev ?? 0)) firstOf[r.date] = r; if (!(r.date in latestOf) || (r.rev ?? 0) >= (latestOf[r.date].rev ?? 0)) latestOf[r.date] = r; }
function summarizeLive(recs) {
  const sc = recs.map(scoreRec);
  return Object.fromEntries(F.ITEMS.map(([k]) => {
    const hz = X.CK.map((h, q) => { const v = sc.map(s => s && s[k] && s[k].hz[q]).filter(Boolean); return { h, n: v.length, brier: v.length ? +(v.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / v.length).toFixed(3) : null }; });
    const d = sc.map(s => s && s[k]).filter(x => x && x.err != null);
    return [k, { n: d.length, hit: d.filter(x => Math.abs(x.err) <= 1).length, hz, brier: hz[X.CK.indexOf(20)].brier }];
  }));
}
const live = summarizeLive(Object.values(firstOf));                       // 기존 필드: 첫 발행 기준
const liveLatest = summarizeLive(Object.values(latestOf));
const recent = Object.values(latestOf).sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 10).map(r => { const sc = scoreRec(r), tt = day.indexOf(F.DAY(r.date));
  return { date: r.date, rev: r.rev ?? 0, items: Object.fromEntries(F.ITEMS.map(([k]) => { const s = sc && sc[k];
    const res = !s ? null : s.err != null ? { st: 'done', a: s.a ?? H + 1, err: s.err } : r.items[k] && r.items[k].p <= s.seen ? { st: 'late', seen: s.seen } : { st: 'wait', seen: s.seen };
    return [k, { now: r.items[k]?.now, date: dateAfter(tt, r.items[k]?.p), res }]; })) }; });

const forecast = { v: 2, date: fc.date, H, ck: X.CK, nmc: N, nmcGrid: X.NMC, model: MODEL, rev: rec.rev ?? 0, issuedAt: rec.issuedAt ?? null, quantile: 'first-h-cdf-ge',
  bottleneck, vxn: isFinite(S.vxn[t]) ? +S.vxn[t].toFixed(1) : null, items, trend: thr, events: ev,
  cons: Object.keys(cons).length ? S.EV.ppi_consensus : null, cpiDates: S.cpiOK, recent, live, liveLatest, logN: log.length, scoredFrom: calib.scoredFrom };
calib.phase2 = VR;
console.log(JSON.stringify({ forecast, log, calib }));
