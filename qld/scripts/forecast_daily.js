#!/usr/bin/env node
// 매일 빌드(scripts/build.py)에서 부른다: node scripts/forecast_daily.js RAW.json LOG.json
//   RAW: 빌드가 만든 신호 자료(d0·dd·px·rq·tb·fx·ms·ib·weekDone), LOG: 지금까지의 예측 원장(data/forecast_log.json)
// 출력(JSON 한 줄): forecast(오늘 예측, status.json·페이지), log(원장: 지우지 않고 덧붙임), calib(검증 요약, data/forecast_calib.json)
// 파일은 쓰지 않는다. 언제 저장할지는 build.py가 정한다(오래된 자료·연구용 빌드에서는 저장하지 않음).
//
// 방법(src/fsim.js, src/fselect.js): 2003년부터 2거래일마다 후보 모델 전부로 예측을 다시 만들고(경로 100개, src/fgrid.js가 스레드로 나눠 계산),
// 항목·지금 상태마다 지난 5년 결과가 다 나온 예측의 확률 점수가 가장 좋은 모델을 고른다. 오늘 예측은 고른 모델로 경로 5,000개를
// 한 번 돌려 내고, 복귀 병목 분석(reentryBottleneck)도 같은 5,000개 경로로 계산한다.
//
// Shadow Mode(2026-12-05 승인, src/fm3.js): 4단계 확인을 통과한 M3(시간감쇠 + 계층 + 점진 혼합)을 연구와 같은 1988년 격자로 함께 계산해
// forecast.shadow와 원장(rec.shadow)에 따로 남긴다. 운영 게이트를 통과하면 M3 전체를 표시하며, 기존 모델은 계속 병행 기록한다.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');
const F = require(path.join(ROOT, 'src', 'forecast.js')), X = require(path.join(ROOT, 'src', 'fsim.js')), G = require(path.join(ROOT, 'src', 'fselect.js'));
const VF = require(path.join(ROOT, 'src', 'fverify.js')), P4 = require(path.join(ROOT, 'src', 'fphase4.js')), M3 = require(path.join(ROOT, 'src', 'fm3.js'));
const FH = require(path.join(ROOT, 'src', 'fhealth.js'));
const FD = require(path.join(ROOT, 'src', 'fdisplay.js'));
const FG = require(path.join(ROOT, 'src', 'fgates.js'));
const MODEL = 'fsim-2.1';   // 예측 방식이 바뀌면 올린다(원장·채점이 버전을 구분)
const raw = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const L = require(path.join(ROOT, 'src', 'fledger.js'));
const allLog = L.readLedger(process.argv[3]);
let log = allLog.filter(r => r.v === 2);

// FC_GRID_FROM·FC_GRID_STEP·FC_NMC_LIVE·FC_M3_GRID_FROM: 테스트에서만 줄여 쓴다(매일 빌드는 기본값). FC_M3=0이면 Shadow Mode를 건너뛴다
const ENV = process.env, GFROM = ENV.FC_GRID_FROM || '2003-01-01', GSTEP = +(ENV.FC_GRID_STEP || 2), SHADOW = ENV.FC_M3 !== '0';
const M3FROM = ENV.FC_M3_GRID_FROM || M3.GRID.from, M3STEP = +(ENV.FC_M3_GRID_STEP || M3.GRID.step), TIME = {}, tic = (k, t0) => { TIME[k] = +((Date.now() - t0) / 1000).toFixed(1); };
const T00 = Date.now();
const S = X.prepare(raw), D = S.D, t = D.n - 1, day = Array.from(D.day), H = X.H, N = +(ENV.FC_NMC_LIVE || X.NMC_LIVE);
// 두 격자(운영 2003년~, Shadow M3 1988년~)는 스레드로 나눠 함께 만든다. 결과는 차례로 만든 것과 같다(src/fgrid.js)
let T0 = Date.now();
const [g, g3 = null] = require(path.join(ROOT, 'src', 'fgrid.js')).buildGrids(raw, [{ from: GFROM, step: GSTEP, opt: { full: true } }].concat(SHADOW ? [{ from: M3FROM, step: M3STEP, opt: { full: true } }] : []));
tic('grid', T0);
// 2단계 검증(강화 기준 B1·신뢰구간): 매일 다시 계산(반복 2,000번, 약 1분)
T0 = Date.now(); const VR = VF.verify(S, g, { reps: +(ENV.FC_VERIFY_REPS || 2000) }); tic('verify', T0);
// Shadow M3: 연구와 같은 격자(1988년부터 2거래일)·준비·선택(fphase4.selectAcc)
let PS3 = null, sel3 = null, VR3 = null;
if (SHADOW) { T0 = Date.now(); PS3 = P4.prepare(S, g3); sel3 = M3.selectToday(S, g3, PS3, t); tic('prepareM3', T0);
  T0 = Date.now(); VR3 = M3.verify(S, g3, PS3, { reps: +(ENV.FC_VERIFY_REPS || 2000) }); tic('verifyM3', T0); }
const cons = {}; for (const [m, v] of Object.entries(S.EV.ppi_consensus || {})) if (v && isFinite(v.mom)) cons[m] = v.mom;
const LBL = Object.fromEntries(F.ITEMS);
function dateAfter(tt, h) { if (h == null || h > H) return null; if (h === 0) return F.ISO(D.day[tt]); const k = Array.from(D.day.slice(tt + 1, tt + 1 + h));
  return F.ISO(k.length >= h ? k[h - 1] : F.sessionsAfter(k.length ? k[k.length - 1] : D.day[tt], h - k.length).pop()); }

const tradeAfter = h => { const signal = dateAfter(t,h); return signal ? F.ISO(F.sessionsAfter(F.DAY(signal),1)[0]) : null; };
// 항목마다 시작 상태(오늘 종가 신호까지 처리한 뒤)와 모델 선택. 복귀·이탈의 now는 지금 실제 보유(체결 기준)
const sels = {}; for (const [k] of F.ITEMS) { const st = S.A[k][t]; sels[k] = { start: st, sel: G.selectProb(g, k, st, t) }; }
const regPrice = sels.regime.sel.cand.split(':')[0];
// 오늘 표시용 5,000개 경로(모든 항목·병목 공통). full: 60거래일 누적(M3 혼합용, 기존 값은 안 바뀜), 병목 경로는 fsim-2.1과 M3 구성 모델 것을 함께 보관
const keep = [regPrice]; if (sel3) for (const c of [sel3.regime.a, sel3.regime.b]) { const pr = c.split(':')[0]; if (!keep.includes(pr)) keep.push(pr); }
T0 = Date.now(); const fc = X.forecastAll(S, t, { cons, nmc: N, keepPaths: keep, full: true }); tic('live', T0);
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
    scope: start ? 'technical-exit-only' : 'reentry', tradeDate: tradeAfter(r.p) });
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
    else { if (bottleneck.before) bottleneck.before.date = dateAfter(t, bottleneck.before.h);
      // 2026-12-05 추가(기존 필드는 그대로): 병목을 계산한 모델(단일 모델 = 가중치 1)과 과거 유효성 요약(판정 diagnostic)
      bottleneck.basis = M3.basisOf(MODEL, 'single', [{ cand: reg.cand, w: 1, bn: bottleneck }], bottleneck);
      bottleneck.validity = M3.validity(); }
  }
}
const reentryGates = reg.start === 0 && !confirmed ? FG.build(S,t,fc,MODEL,[{cand:reg.cand,w:1}],N,h=>dateAfter(t,h)) : null;
// ---------- Shadow M3: 오늘 예측(표시하지 않음, 원장에 따로 기록) ----------
let shadow = null;
if (sel3) {
  const sitems = [];
  for (const [k] of F.ITEMS) {
    const s = sel3[k], isReg = k === 'regime', start = s.start, now = isReg ? S.rs.hold : start, ra = G.pick(fc, k, s.a), rb = G.pick(fc, k, s.b);
    let m = M3.mixFlips(ra, rb, s.w, N);
    if (isReg && confirmed) m = { p: 0, q1: 0, q3: 0, cdf: X.CK.map(() => 1), cnt: X.CK.map(() => N), n: N, mcse: X.CK.map(() => 0) };
    const vr = VR3.items[k + ':' + start], p20 = m.cdf[X.CK.indexOf(20)], relBin = vr && vr.rel ? vr.rel[Math.min(9, Math.floor(p20 * 10))] : null;
    const major = s.w >= 0.5 ? s.a : s.b, pct = x => Math.round(x * 100) + '%';
    const it = { k, label: LBL[k], now, start, cand: major, candLabel: s.a === s.b || s.w === 0 || s.w === 1 ? M3.labelOf(s.w === 0 ? s.b : s.a) : `혼합: ${M3.labelOf(s.a)} ${pct(s.w)} + ${M3.labelOf(s.b)} ${pct(1 - s.w)}`,
      selN: Math.round(s.neff), fallback: !!s.fb, p: m.p, date: dateAfter(t, m.p), q1: dateAfter(t, m.q1), q3: dateAfter(t, m.q3), cdf: m.cdf, cnt: m.cnt,
      mcse: m.mcse.map(x => +x.toFixed(4)), skill: vr ? vr.skill : null, skillN: vr ? vr.n : 0, mae: vr ? vr.mae : null,
      reliability: relBin && relBin.n ? { h: 20, lo: relBin.lo, hi: relBin.hi, n: relBin.n, pred: relBin.pred, obs: relBin.obs } : null,
      mix: { a: s.a, b: s.b, w: s.w, neff: +s.neff.toFixed(1), episodes: s.sp, bLevel: s.bLevel, bNeff: +(s.bNeff || 0).toFixed(1), vxn: s.vok,
        components: [[s.a, s.w, ra], [s.b, 1 - s.w, rb]].map(([c, w, r]) => ({ cand: c, label: M3.labelOf(c), w, p: r.p, cdf: r.cdf, cnt: r.cnt })) } };
    it.verify = vr ? { metric: 'rps', model: M3.MODEL, n: vr.n, fallbackN: vr.fallbackN, vsB0: vr.rps.vsB0, vsB1: vr.rps.vsB1,
      ciB1: { episode: [vr.rps.ciB1.episode.lo, vr.rps.ciB1.episode.hi], block: [vr.rps.ciB1.block.lo, vr.rps.ciB1.block.hi] },
      ciB0: { episode: [vr.rps.ciB0.episode.lo, vr.rps.ciB0.episode.hi], block: [vr.rps.ciB0.block.lo, vr.rps.ciB0.block.hi] },
      episodes: vr.rps.ciB1.episode.groups, blocks: vr.rps.ciB1.block.groups, beatsB1: vr.rps.ciB1.episode.lo > 0 && vr.rps.ciB1.block.lo > 0,
      from: VR3.from, period: 'M3 개발 구간(2010~)', base: vr.base, confirm: vr.confirm } : null;
    if (isReg) Object.assign(it, { next: start, confirmed: confirmed ? { type: confirmed, signalDate: F.ISO(D.day[t]), tradeDate: dateAfter(t, 1) } : null, scope: start ? 'technical-exit-only' : 'reentry', tradeDate: tradeAfter(m.p) });
    sitems.push(it);
  }
  // M3 복귀 병목: 구성 모델마다 같은 5,000경로로 조건 완화 효과를 계산(혼합 중앙값을 넘김)해 혼합 가중치로 섞는다
  let sbn = null; const sr = sitems.find(x => x.k === 'regime'), s = sel3.regime;
  if (sr.start === 0 && !confirmed) {
    const comps = (s.a === s.b || s.w === 1 ? [[s.a, 1]] : s.w === 0 ? [[s.b, 1]] : [[s.a, s.w], [s.b, 1 - s.w]]).map(([c, w]) => { const [pr, mode] = c.split(':'), r = G.pick(fc, 'regime', c);
      const bn = X.reentryBottleneck(fc.res[pr].paths, mode === 'flat' ? [fc.inflF.ib] : fc.inflM.map(x => x.ib), sr.p);
      const ok = bn && bn.horizons.every((x, i) => x.n === N && x.count === r.cnt[i]);   // 구성 모델 확률과 개수가 같아야 한다
      return { cand: c, w, bn: ok ? bn : null }; });
    if (comps.every(c => c.bn)) {
      const mixed = comps.length === 1 ? comps[0].bn : M3.mixBottleneck(comps[0].bn, comps[1].bn, comps[0].w);
      if (mixed && mixed.horizons.every((x, i) => Math.abs(x.count / x.n - sr.cdf[i]) < 1e-9)) {   // 혼합 병목의 원래 확률 = 표시할 혼합 확률
        sbn = { method: mixed.method, before: mixed.before, horizons: mixed.horizons };
        if (sbn.before) sbn.before.date = dateAfter(t, sbn.before.h);
        sbn.basis = M3.basisOf(M3.MODEL, comps.length === 1 ? 'single' : 'M3-mix', comps, mixed);
        sbn.validity = M3.validity();
      }
    }
  }
  shadow = { model: M3.MODEL, method: 'M3', cfg: M3.CFG, prereg: '41687b8', display: false, grid: { from: M3FROM, step: M3STEP, n: g3.ts.length, nmc: g3.nmc }, items: sitems, bottleneck: sbn, reentryGates: sr.start === 0 && !confirmed ? FG.build(S,t,fc,M3.MODEL,s.a===s.b?[{cand:s.a,w:1}]:[{cand:s.a,w:s.w},{cand:s.b,w:1-s.w}],N,h=>dateAfter(t,h)) : null };
}
// 앞날 창 안의 일정
const last = fc.fut[H - 1], ev = [];
for (const [kind, nm] of [['fomc', 'FOMC 결정'], ['cpi', 'CPI'], ['ppi', 'PPI'], ['jobs', '고용']]) for (const s of S.EV[kind] || []) { const d = F.DAY(s); if (d > D.day[t] && d <= last) ev.push({ date: s, kind, name: nm }); }
ev.sort((a, b) => a.date < b.date ? -1 : 1);

// Check the unchanged base and shadow contract before choosing any display model.
let operational = null;
if (shadow) {
  try { operational = FH.check({items,bottleneck,shadow,ck:X.CK,nmc:N,confirmed,H}); }
  catch(e) { operational = {ok:false,errors:['contract check: '+String(e.message||e)]}; }
  if (!operational.ok) console.error('shadow operational check:',JSON.stringify(operational.errors));
}
// ---------- 예측 원장: 지우지 않고 덧붙인다 ----------
// 같은 신호일에 다시 돌아도 입력·모델·결과가 같으면 새 줄을 만들지 않고, 하나라도 다르면 rev를 올려 덧붙인다(첫 발행 rev 0은 그대로 남음)
let gitSha = process.env.GITHUB_SHA || null; if (!gitSha) try { gitSha = cp.execSync('git rev-parse HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (e) { }
const tail = k => raw[k] ? raw[k].slice(-300) : null, lastObs = nm => { const o = F.readCsv(nm); return o.length ? o[o.length - 1] : null; };
const inputHash = crypto.createHash('sha256').update(JSON.stringify({ d0: raw.d0, n: raw.px.length, dd: raw.dd.slice(-300), px: tail('px'), rq: tail('rq'), tb: tail('tb'), fx: tail('fx'), ms: tail('ms'), ib: tail('ib'),
  weekDone: raw.weekDone, ev: S.EV, vxn: lastObs('VXNCLS'), dxy: lastObs('Y_DXY'), ppi: lastObs('PPIACO'), oil: lastObs('DCOILWTICO') })).digest('hex').slice(0, 16);
const recItems = Object.fromEntries(items.map(x => [x.k, { now: x.now, start: x.start, cand: x.cand, p: x.p, cdf: x.cdf }]));
// Shadow M3는 rec.shadow에 따로(표시 모델 items와 섞지 않음). 앞으로 같은 발행 기록끼리 실제 결과로 비교한다
const recShadow = shadow ? { model: M3.MODEL, operational, items: Object.fromEntries(shadow.items.map(x => [x.k, { now: x.now, start: x.start, cand: x.cand, mix: { a: x.mix.a, b: x.mix.b, w: x.mix.w }, p: x.p, cdf: x.cdf }])) } : null;
const same = log.filter(r => r.date === F.ISO(D.day[t])), prevRev = same.length ? same[same.length - 1] : null;
// Canonical paired ledger: model/items always identify the fsim-2.1 calculation;
// shadow identifies M3. displayModel identifies what was actually published.
// Preserve old revisions and compare the first eligible paired issue, not later reissues.
const nextRev = same.length ? Math.max(...same.map(r => r.rev ?? 0)) + 1 : 0;
const candidate = {date:F.ISO(D.day[t]),rev:nextRev,model:MODEL,shadow:recShadow};
const display = FD.choose({fresh:ENV.FC_DISPLAY_FRESH === '1',enabled:ENV.FC_DISPLAY_M3 !== '0',
  operational, shadow, readiness:FH.readiness(log.concat([candidate]),day.map(F.ISO),5)});
let rec;
if (prevRev && (prevRev.displayModel || MODEL) === display.model && prevRev.model === MODEL && prevRev.inputHash === inputHash && JSON.stringify(prevRev.items) === JSON.stringify(recItems) && JSON.stringify(prevRev.shadow || null) === JSON.stringify(recShadow)) rec = prevRev;
else {
  rec = { v: 2, date: F.ISO(D.day[t]), rev: same.length ? Math.max(...same.map(r => r.rev ?? 0)) + 1 : 0, issuedAt: new Date().toISOString(), model: MODEL, gitSha,
    inputHash, seed: D.day[t] * 7919 + 17, nmc: N, confirmed: confirmed || null, displayModel: display.model, items: recItems, ...(recShadow ? { shadow: recShadow } : {}), ...(thr ? { thr } : {}) };
  log = log.concat([rec]).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.rev ?? 0) - (b.rev ?? 0));   // 어떤 줄도 지우지 않는다
}
// ---------- 채점: 기간마다 그 기간이 지난 예측 전부(바뀐 것·안 바뀐 것 모두) ----------
function scoreRec(r, part) {
  const tt = day.indexOf(F.DAY(r.date)); if (tt < 0) return null; const o = {}, seen = t - tt, its = part === 'shadow' ? (r.shadow && r.shadow.items) : r.items; if (!its) return null;
  for (const [k] of F.ITEMS) { const it = its[k]; if (!it || L.isConfirmed(r,k,it)) continue; const st = it.start ?? it.now;
    let a = null;
    if (k === 'regime' && st === 1) { const b = X.actualTechExit(S, tt); a = b != null && b <= H ? b : null; }   // 보유 중 = 기술적 이탈로 채점(예측 대상과 같은 사건)
    else for (let h = 1; h <= Math.min(H, seen); h++) if (S.A[k][tt + h] !== st) { a = h; break; }
    const hz = X.CK.map((h, q) => seen >= h ? { h, p: it.cdf[q], y: a != null && a <= h ? 1 : 0 } : null);
    o[k] = { a, seen, hz, err: a != null || seen >= H ? (a ?? H + 1) - it.p : null };
  }
  return o;
}
const firstOf = {}, latestOf = {}; for (const r of log) { if (!(r.date in firstOf) || (r.rev ?? 0) < (firstOf[r.date].rev ?? 0)) firstOf[r.date] = r; if (!(r.date in latestOf) || (r.rev ?? 0) >= (latestOf[r.date].rev ?? 0)) latestOf[r.date] = r; }
function summarizeLive(recs, part) {
  const sc = recs.map(r => scoreRec(r, part));
  return Object.fromEntries(F.ITEMS.map(([k]) => {
    const hz = X.CK.map((h, q) => { const v = sc.map(s => s && s[k] && s[k].hz[q]).filter(Boolean); return { h, n: v.length, brier: v.length ? +(v.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / v.length).toFixed(3) : null }; });
    const d = sc.map(s => s && s[k]).filter(x => x && x.seen >= H && x.err != null);
    return [k, { n: d.length, hit: d.filter(x => Math.abs(x.err) <= 1).length, hz, brier: hz[X.CK.indexOf(20)].brier }];
  }));
}
const live = summarizeLive(Object.values(firstOf));                       // 기존 필드: 첫 발행 기준
const liveLatest = summarizeLive(Object.values(latestOf));
// Shadow 비교: M3가 함께 기록된 첫 발행 기록만, 두 모델을 같은 기록에서 채점
const withShadow = L.firstPaired(log, date => { const i = day.indexOf(F.DAY(date)); return i >= 0 && i + 1 < day.length ? F.ISO(day[i+1]) : F.ISO(F.sessionsAfter(F.DAY(date), 1)[0]); });
const liveCompare = { n: withShadow.length, from: withShadow.length ? withShadow.map(r => r.date).sort()[0] : null, fsim21: summarizeLive(withShadow), m3: summarizeLive(withShadow, 'shadow') };
if (shadow) {
  shadow.live = liveCompare;
  shadow.operational = {...operational, ...FH.readiness(log, day.map(F.ISO), 5)};
}
function recentFor(rows, part) { return rows.slice().sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 10).map(r => { const sc = scoreRec(r,part), tt = day.indexOf(F.DAY(r.date)), ri = part === 'shadow' ? r.shadow.items : r.items;
  return { date: r.date, rev: r.rev ?? 0, items: Object.fromEntries(F.ITEMS.map(([k]) => { const s = sc && sc[k];
    const res = !s ? null : s.err != null ? { st: 'done', a: s.a ?? H + 1, err: s.err } : ri[k] && ri[k].p <= s.seen ? { st: 'late', seen: s.seen } : { st: 'wait', seen: s.seen };
    return [k, { now: ri[k]?.now, date: dateAfter(tt, ri[k]?.p), res }]; })) }; }); }
const recent = recentFor(Object.values(latestOf));

const baseForecast = { v: 2, date: fc.date, H, ck: X.CK, nmc: N, nmcGrid: X.NMC, model: MODEL, rev: rec.rev ?? 0, issuedAt: rec.issuedAt ?? null, quantile: 'first-h-cdf-ge',
  bottleneck, reentryGates, vxn: isFinite(S.vxn[t]) ? +S.vxn[t].toFixed(1) : null, items, trend: thr, events: ev,
  cons: Object.keys(cons).length ? S.EV.ppi_consensus : null, cpiDates: S.cpiOK, recent, live, liveLatest, logN: log.length, scoredFrom: calib.scoredFrom,
  shadow };
const forecast = FD.project(baseForecast,display,{recent:recentFor(withShadow,'shadow'),live:liveCompare.m3,logN:withShadow.length,nmcGrid:g3?.nmc});
calib.displayModel = display.model;
calib.phase2 = VR;
if (VR3) { calib.shadow = { model: M3.MODEL, verify: VR3, live: liveCompare, operational: shadow?.operational }; }
TIME.total = +((Date.now() - T00) / 1000).toFixed(1); calib.timing = TIME; if (shadow) shadow.timing = TIME; if (forecast.shadow) forecast.shadow.timing = TIME;
console.error('forecast timing ' + JSON.stringify(TIME));
// Retain every original row in its original order, including legacy formats.
console.log(JSON.stringify({ forecast, log: allLog.includes(rec) ? allLog : allLog.concat([rec]), calib }));
