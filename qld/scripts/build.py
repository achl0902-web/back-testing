#!/usr/bin/env python3
"""Rebuild the QLD risk-signal DCA backtester with the latest daily closes.

Run from the repository root:
    python3 scripts/build.py            # writes site/index.html, site/status.json, data/status.json
Outputs alert.md when the daily signal deserves attention (used by the workflow to open an issue).

Data for days after data/base.json's last date:
  1st choice : Yahoo Finance via yfinance  (^NDX close, QQQ adjusted close, KRW=X, ^IRX)
  fallback   : public GitHub mirrors        (specterz/tqqq_161ma, kydchen/qqq-tqqq-signal-dashboard, datasets/exchange-rates)
"""
import csv, datetime as dt, json, os, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = lambda *a: os.path.join(ROOT, *a)
KST = dt.timezone(dt.timedelta(hours=9))

base = json.load(open(P('data', 'base.json')))
days = [base['d0']]
for x in base['dd']:
    days.append(days[-1] + x)
iso = lambda n: (dt.date(1970, 1, 1) + dt.timedelta(days=n)).isoformat()
base_last = iso(days[-1])
start = (dt.date.fromisoformat(base_last) - dt.timedelta(days=20)).isoformat()

ndx, qqq, tb, fx, vix = {}, {}, {}, {}, {}
used = []

# ---------- Yahoo first; public GitHub mirrors only when Yahoo misses a series (Yahoo wins where both have data) ----------
def num(s):
    return float(str(s).replace(',', '').strip())

def mirrors():
    work = tempfile.mkdtemp(prefix='qldsrc-')
    repos = {'spz': 'https://github.com/specterz/tqqq_161ma',
             'kyd': 'https://github.com/kydchen/qqq-tqqq-signal-dashboard',
             'fx': 'https://github.com/datasets/exchange-rates'}
    ok = {}
    for k, url in repos.items():
        r = subprocess.run(['git', 'clone', '-q', '--depth', '1', url, os.path.join(work, k)],
                           capture_output=True, text=True, timeout=900)  # Shadow M3 격자(1988~) 추가로 약 3.5분(2026-12-05)
        ok[k] = r.returncode == 0
    if ok['kyd']:
        for row in json.load(open(os.path.join(work, 'kyd/data/ndx-snapshot.json'))):
            ndx[row['date'][:10]] = float(row['value'])
        try:
            for row in json.load(open(os.path.join(work, 'kyd/data/vix-snapshot.json'))):
                vix[row['date'][:10]] = float(row['value'])
        except Exception: pass
        for row in json.load(open(os.path.join(work, 'kyd/data/qqq-snapshot.json'))):
            if row.get('adjClose') is not None:
                qqq[row['date'][:10]] = float(row['adjClose'])
    if ok['spz']:
        with open(os.path.join(work, 'spz/data/NDX.csv'), newline='') as f:
            for row in csv.DictReader(f):
                try: ndx[row['Date'][:10]] = num(row['Price'])
                except Exception: pass
        with open(os.path.join(work, 'spz/data/tbill_dgs3mo.csv'), newline='') as f:
            for row in csv.DictReader(f):
                try: tb[row['observation_date'][:10]] = num(row['DGS3MO']) / 100
                except Exception: pass
    if ok['fx']:
        with open(os.path.join(work, 'fx/data/daily.csv'), newline='') as f:
            for row in csv.DictReader(f):
                if row.get('Country') == 'South Korea':
                    try: fx[row['Date'][:10]] = num(row['Exchange rate'])
                    except Exception: pass
    if any(ok.values()):
        used.append('github-mirrors')

def yahoo():
    try:
        import yfinance as yf
        import pandas as pd
    except Exception as e:
        print('yfinance unavailable:', e, file=sys.stderr); return []
    def col(ticker, name):
        try:
            df = yf.download(ticker, start=start, auto_adjust=False, progress=False, threads=False)
            if df is None or df.empty: return {}
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = df.columns.get_level_values(0)
            s = df[name].dropna()
            return {d.strftime('%Y-%m-%d'): float(v) for d, v in s.items()}
        except Exception as e:
            print(f'yahoo {ticker} failed:', e, file=sys.stderr); return {}
    got = []
    for target, ticker, name, scale in [(ndx, '^NDX', 'Close', 1), (qqq, 'QQQ', 'Adj Close', 1),
                                        (fx, 'KRW=X', 'Close', 1), (tb, '^IRX', 'Close', 0.01), (vix, '^VIX', 'Close', 1)]:
        d = col(ticker, name)
        if d:
            got.append((target, {k: v * scale for k, v in d.items()}))
    if got: used.append(f'yahoo({len(got)}/5)')
    return got

def stooq(names):
    """Second public source (CSV, no key) for the series Yahoo did not return: ^NDX, QQQ, USD/KRW."""
    import urllib.request
    out = []
    for target, sym in [(ndx, '%5Endx'), (qqq, 'qqq.us'), (fx, 'usdkrw')]:
        nm = {id(ndx): 'ndx', id(qqq): 'qqq', id(fx): 'fx'}[id(target)]
        if nm not in names: continue
        try:
            t = urllib.request.urlopen(urllib.request.Request(f'https://stooq.com/q/d/l/?s={sym}&i=d', headers={'User-Agent': 'Mozilla/5.0'}), timeout=30).read().decode()
            d = {}
            for row in csv.DictReader(t.splitlines()):
                if row.get('Date', '') >= start and row.get('Close') not in (None, '', 'N/D'): d[row['Date']] = float(row['Close'])
            if d: out.append((target, d))
        except Exception as e:
            print(f'stooq {sym} failed:', e, file=sys.stderr)
    if out: used.append(f'stooq({len(out)}/{len(names)})')
    return out

SRC = {}  # series -> source that supplied its latest date
NAMES = lambda t: {id(ndx): 'ndx', id(qqq): 'qqq', id(fx): 'fx', id(tb): 'tb', id(vix): 'vix'}[id(t)]
if '--offline' not in sys.argv:  # --offline: 저장된 데이터만으로 페이지를 만든다 (로컬 미리보기·비교용)
    got = yahoo()
    have = {NAMES(t) for t, _ in got}
    if len(got) < 5:  # 야후가 하나라도 비었을 때만 미러 3곳을 클론한다 (클론은 몇 분 걸림)
        mirrors()
        for t in (ndx, qqq, fx, tb, vix):
            if t: SRC[NAMES(t)] = 'github-mirrors'
    miss = {'ndx', 'qqq', 'fx'} - have
    if miss: got += stooq(miss)   # 야후가 빠뜨린 가격·환율은 Stooq로 한 번 더
    for target, d in got:  # 야후·Stooq 값이 미러보다 우선
        # QQQ adjusted prices are rescaled after each dividend: only ratios matter, keep the series self-consistent
        if target is qqq: qqq.clear()
        if not target or max(d) >= max(target): SRC[NAMES(target)] = 'yahoo' if NAMES(target) in have else 'stooq'
        target.update(d)

# ---------- append new rows ----------
def ffill(series, date, prev):
    keys = [k for k in series if k <= date]
    return series[max(keys)] if keys else prev

def closed_through(now_utc):
    """Last New York date whose close is final. A run delayed into US trading hours would otherwise take Yahoo's live
    price as today's close (2026-12-01·12-02), and the trade alert goes out only once per date."""
    from zoneinfo import ZoneInfo
    ny = now_utc.astimezone(ZoneInfo('America/New_York'))
    return (ny.date() if (ny.hour, ny.minute) >= (16, 30) else ny.date() - dt.timedelta(days=1)).isoformat()
cutoff = closed_through(dt.datetime.now(dt.timezone.utc))
dropped = sorted(k for k in ndx if k > cutoff)
if dropped: print(f'intraday bar dropped (close not final yet): {", ".join(dropped)}', file=sys.stderr)

px, rq, tbl, fxl = list(base['px']), list(base['rq']), list(base['tb']), list(base['fx'])
vxl = list(base.get('vix') or [None] * len(px))
dd = list(base['dd'])
prev_date, prev_px = base_last, px[-1]
added = 0
qqq_proxy_dates = []
for d in sorted(k for k in ndx if base_last < k <= cutoff):
    p = ndx[d]
    if not (p > 0) or dt.date.fromisoformat(d).weekday() >= 5:
        continue
    if d in qqq and prev_date in qqq and qqq[d] > 0 and qqq[prev_date] > 0:
        r = qqq[d] / qqq[prev_date] - 1
    else:
        r = p / prev_px - 1 + 0.003 / 252
        qqq_proxy_dates.append(d)
    n = (dt.date.fromisoformat(d) - dt.date(1970, 1, 1)).days
    dd.append(n - days[-1]); days.append(n)
    px.append(round(p, 2)); rq.append(float('%.7g' % r))
    tbl.append(round(ffill(tb, d, tbl[-1]), 4)); fxl.append(round(ffill(fx, d, fxl[-1]), 2))
    vv = ffill(vix, d, vxl[-1]); vxl.append(round(vv, 2) if vv is not None else None)
    prev_date, prev_px = d, p; added += 1

# ---------- macro alarm share (see scripts/macro.py) ----------
ms_l, macro_now, macro_ok = [None] * len(px), [], False
try:
    sys.path.insert(0, P('scripts'))
    import macro, math
    import pandas as pd
    idx = pd.to_datetime([iso(n) for n in days])
    mraw, mz, mshare = macro.compute(P('data', 'macro'), idx)
    ms_l = [None if (v is None or math.isnan(v)) else round(float(v), 3) for v in mshare.values]
    zl = mz.iloc[-1]
    for k, label, how, lag in macro.SPEC:
        z = zl.get(k)
        macro_now.append(dict(k=k, l=label, h=how, z=None if z is None or math.isnan(z) else round(float(z), 2)))
    macro_ok = True
except Exception as e:
    print('macro share unavailable:', type(e).__name__, e, file=sys.stderr)

# ---------- real ETF series for the buy-and-hold comparison page (hold.html) ----------
# daily adjusted-close returns from each ETF's first day, plus dividend events (adj/close ratio, events > 3% dropped
# as split or capital-gain artifacts) so the page can take off the 15% US withholding.
etf = {}
try:
    import pandas as pd
    idx_days = pd.to_datetime([iso(n) for n in days])
    for nm in ['QQQ', 'QLD', 'TQQQ', 'SPY', 'SSO', 'UPRO', 'SPX']:  # SPX = S&P 500 price index, used before SPY existed
        fa, fc = P('data', 'macro', f'Y_{nm}.csv'), P('data', 'macro', f'Y_{nm}_C.csv')
        if not os.path.exists(fa):
            continue
        a = pd.read_csv(fa, parse_dates=['date'], index_col='date')['value'].dropna()
        a = a[~a.index.duplicated()].reindex(idx_days[idx_days >= a.index[0]]).ffill()
        s0 = len(idx_days) - len(a)
        r = (a / a.shift(1) - 1).fillna(0.0).values[1:]
        dv = []
        if os.path.exists(fc):
            c = pd.read_csv(fc, parse_dates=['date'], index_col='date')['value'].dropna()
            c = c[~c.index.duplicated()].reindex(a.index).ffill()
            d = ((a / a.shift(1)) / (c / c.shift(1)) - 1).fillna(0.0).values
            dv = [[s0 + k, round(float(x), 5)] for k, x in enumerate(d) if 1e-5 < x < 0.03]
        etf[nm] = dict(s=s0, r=[float('%.6g' % x) for x in r], d=dv)
except Exception as e:
    print('etf series unavailable:', type(e).__name__, e, file=sys.stderr)

last = iso(days[-1])
y, m, d_ = last.split('-')

# ---------- freshness: compare the data's last close with the last completed NYSE session ----------
def nyse_holidays(yr):
    from datetime import date, timedelta as td
    def obs(d):  # Saturday -> Friday, Sunday -> Monday
        return d - td(1) if d.weekday() == 5 else d + td(1) if d.weekday() == 6 else d
    def nth(mo, wd, k):  # k-th weekday wd of month (k = -1: last)
        if k > 0: d = date(yr, mo, 1); d += td((wd - d.weekday()) % 7); return d + td(7 * (k - 1))
        d = date(yr, mo + 1, 1) - td(1) if mo < 12 else date(yr, 12, 31); return d - td((d.weekday() - wd) % 7)
    a = yr % 19; b, c = divmod(yr, 100); dd_ = (19 * a + b - b // 4 - (b - (8 * b + 13) // 25) + 15) % 30
    e = (32 + 2 * (b % 4) + 2 * (c // 4) - dd_ - c % 4) % 7; f_ = dd_ + e - 7 * ((a + 11 * dd_ + 22 * e) // 451) + 114
    easter = date(yr, f_ // 31, f_ % 31 + 1)
    h = {nth(1, 0, 3), nth(2, 0, 3), easter - td(2), nth(5, 0, -1), obs(date(yr, 7, 4)), nth(9, 0, 1), nth(11, 3, 4), obs(date(yr, 12, 25))}
    if date(yr, 1, 1).weekday() != 5: h.add(obs(date(yr, 1, 1)))   # New Year on Saturday is not observed
    if yr >= 2022: h.add(obs(date(yr, 6, 19)))
    return h
def is_session(d): return d.weekday() < 5 and d not in nyse_holidays(d.year)
def expected_session(now_utc):
    from zoneinfo import ZoneInfo
    ny = now_utc.astimezone(ZoneInfo('America/New_York')); d = ny.date()
    if not (is_session(d) and (ny.hour, ny.minute) >= (16, 30)):
        d -= dt.timedelta(days=1)
        while not is_session(d): d -= dt.timedelta(days=1)
    return d
# weekDone: no NYSE session follows the last close in its (Sat..Fri) week, so the weekly RSI bar may close on it
nxt = dt.date.fromisoformat(last) + dt.timedelta(days=1)
while not is_session(nxt): nxt += dt.timedelta(days=1)
week_done = (days[-1] + 5) // 7 != ((nxt - dt.date(1970, 1, 1)).days + 5) // 7
data = dict(d0=base['d0'], dd=dd, px=px, rq=rq, tb=tbl, fx=fxl, vix=vxl, ms=ms_l, weekDone=week_done, macroNow=macro_now, etf=etf)

# ---------- 최종 전략 v2: inflation re-entry block (research/lib/v2.js: one definition for research, page and alert) ----------
ib_l, infl_now, infl_ok = None, None, False
try:
    tmpj = os.path.join(tempfile.mkdtemp(), 'raw.json'); json.dump({k: data[k] for k in ('d0', 'dd', 'px', 'rq', 'tb', 'fx', 'ms')}, open(tmpj, 'w'))
    code = ("const E=require(%s),V=require(%s);const D=E.prepData(require(%s));D.name='PAGE';const b=V.inflBlock(D),z=V.zNow(D,D.n-1);"
            "console.log(JSON.stringify({ib:Array.from(b),z:z.map(v=>isFinite(v)?Math.round(v*100)/100:null)}))"
            % (json.dumps(P('src', 'engine.js')), json.dumps(P('research', 'lib', 'v2.js')), json.dumps(tmpj)))
    r = subprocess.run(['node', '-e', code], capture_output=True, text=True, timeout=300)
    o = json.loads(r.stdout.strip().splitlines()[-1]); ib_l = o['ib']; infl_ok = len(ib_l) == len(px)
    infl_now = dict(z=o['z'], on=bool(ib_l[-1]), keys=['달러 6개월 상승', 'PPI 전년비', '유가 6개월 상승'])
except Exception as e:
    print('inflation block unavailable:', type(e).__name__, e, file=sys.stderr)
if not infl_ok: ib_l = None
data.update(ib=ib_l, inflNow=infl_now)
data_js = json.dumps({k: v for k, v in data.items() if k != 'etf'}, separators=(',', ':'))
# Historical sensitivity vectors only: today's status, forecast, and stored research inputs remain untouched.
history = None
if macro_ok and infl_ok:
    try:
        import history_quality
        history = history_quality.prepare(ROOT, idx, px, mz, ib_l)
    except Exception as e:
        print('historical sensitivity unavailable:', type(e).__name__, str(e), file=sys.stderr)
page_data_js = json.dumps(dict({k:v for k,v in data.items() if k != 'etf'}, history=history), separators=(',', ':'), allow_nan=False)
hold_js = json.dumps({k: v for k, v in data.items() if k not in ('ms', 'macroNow', 'vix', 'ib', 'inflNow')}, separators=(',', ':'))
now_utc = dt.datetime.now(dt.timezone.utc)
exp = expected_session(now_utc)
missing = []
observed = {iso(n) for n in days}
k = dt.date.fromisoformat(base_last) + dt.timedelta(days=1)
while k <= exp:
    if is_session(k) and k.isoformat() not in observed: missing.append(k.isoformat())
    k += dt.timedelta(days=1)
STALE = len(missing) > 0 and '--offline' not in sys.argv
series_last = {nm: max((d for d in s if d <= cutoff), default=None) for nm, s in [('ndx', ndx), ('qqq', qqq), ('fx', fx), ('tb', tb), ('vix', vix)]}
missing_series = [nm for nm in ('ndx', 'qqq') if last > base_last and series_last[nm] != last]
if qqq_proxy_dates: missing_series.append('qqq-return-proxy')
if missing_series and '--offline' not in sys.argv: STALE = True
def file_last(name):
    # Use the last finite observation by the signal date, not blank/future rows.
    import math
    try:
        with open(P('data', 'macro', f'{name}.csv')) as fh:
            dates = []
            for row in csv.reader(fh):
                if len(row) < 2: continue
                try:
                    day = dt.date.fromisoformat(row[0][:10]).isoformat()
                    if day <= last and math.isfinite(float(row[1])): dates.append(day)
                except (ValueError, TypeError): pass
            return max(dates, default=None)
    except OSError: return None
macro_last = {k: file_last(k) for k in ['BAA10Y', 'AAA10Y', 'T10Y3M', 'DFF', 'STLFSI4', 'NFCIRISK', 'VIXCLS', 'VXVCLS', 'ICSA', 'SAHMREALTIME', 'Y_DXY', 'Y_RUT', 'Y_SPX', 'Y_COPPER', 'Y_GOLD', 'PPIACO', 'DCOILWTICO']}
# Diagnostic only: publication delays can be legitimate.
macro_age_days = {k: ((dt.date.fromisoformat(last) - dt.date.fromisoformat(v)).days if v else None) for k,v in macro_last.items()}
# Consumer-side expiry: the next completed trading session invalidates this snapshot,
# even when the producer job did not run. Use the same cutoff as expected_session().
from zoneinfo import ZoneInfo
valid_until = dt.datetime.combine(nxt, dt.time(16, 30), tzinfo=ZoneInfo('America/New_York')).isoformat()
fresh = dict(data_last=last, expected_last=exp.isoformat(), stale=STALE, missing_sessions=missing[:10], missing_series=missing_series, valid_until=valid_until, series_last=series_last,
             series_source=SRC, qqq_proxy_dates=qqq_proxy_dates[:20], macro_last=macro_last, macro_age_days=macro_age_days, checked=now_utc.strftime('%Y-%m-%dT%H:%MZ'))
if STALE: print(f'STALE: data ends {last}, last NYSE session {exp} (missing {len(missing)})', file=sys.stderr)
RESEARCH_ONLY = '--research' in sys.argv  # research/refresh_data.py: rebuild data only, never touch status.json or alert.md
prev = {}
if not RESEARCH_ONLY:
    status_path = P('data', 'status.json')
    if os.path.exists(status_path):
        with open(status_path) as fh: prev = json.load(fh)
        if not isinstance(prev, dict): raise ValueError('invalid previous status')
    if prev.get('date') and prev['date'] > last:
        raise RuntimeError(f'refusing older build: saved {prev["date"]}, input {last}')
    subprocess.run(['node', '-e', 'require(process.argv[1]).readLedger(process.argv[2])', P('src', 'fledger.js'), P('data', 'forecast_log.json')], check=True)
    if not infl_ok or not macro_ok or ms_l[-1] is None or not infl_now or any(z is None for z in infl_now['z']):
        raise RuntimeError('required macro/inflation data unavailable; preserving previous published data')

# ---------- 앞날 예측 (src/forecast.js): 전일 종가 기준으로 각 축·인플레 과열·복귀가 언제 바뀔지, 예측 기록 채점·보정 ----------
fc_out = None
if infl_ok and not RESEARCH_ONLY:
    try:
        tmpf = os.path.join(tempfile.mkdtemp(), 'fc_raw.json')
        json.dump({k: data[k] for k in ('d0', 'dd', 'px', 'rq', 'tb', 'fx', 'ms', 'ib', 'weekDone')}, open(tmpf, 'w'))
        def run_forecast(env):
            fr = subprocess.run(['node', P('scripts', 'forecast_daily.js'), tmpf, P('data', 'forecast_log.json')], capture_output=True, text=True, timeout=900, env=env)
            if fr.returncode != 0: raise RuntimeError(fr.stderr[-800:])
            return json.loads(fr.stdout.strip().splitlines()[-1])
        try:
            fc_out = run_forecast(dict(os.environ, FC_DISPLAY_FRESH='0' if STALE else '1'))
        except Exception as shadow_error:
            if os.environ.get('FC_M3') == '0': raise
            print('Shadow forecast failed; retrying unchanged fsim-2.1:', type(shadow_error).__name__, shadow_error, file=sys.stderr)
            fc_out = run_forecast(dict(os.environ, FC_M3='0'))
            fc_out['forecast']['shadowFailure'] = True

    except Exception as e:
        print('forecast unavailable:', type(e).__name__, e, file=sys.stderr)
        raise
fc_js = json.dumps(fc_out['forecast'] if fc_out else None, ensure_ascii=False, separators=(',', ':'))
assert '</script' not in fc_js
built = dt.datetime.now(KST).strftime('%Y-%m-%d %H:%M KST')
eng = open(P('src', 'engine.js')).read()
ui_js, ui_css = open(P('src', 'ui.js')).read(), open(P('src', 'ui.css')).read()  # 두 페이지 공통 화면 코드
assert '</script' not in page_data_js and '</script' not in eng and '</script' not in ui_js


def fill(tpl, data):
    return (tpl.replace('__UI_CSS__', ui_css).replace('__DATA__', data).replace('__ENGINE__', eng).replace('__UI_JS__', ui_js)
               .replace('__LASTDATE__', f'{int(y)}년 {int(m)}월 {int(d_)}일').replace('__BUILT__', built)
               .replace('__FORECAST__', fc_js).replace('__FRESH__', json.dumps(dict(stale=fresh['stale'], last=last, expected=fresh['expected_last'], missing=len(missing), builtUtc=fresh['checked']))))


page = fill(open(P('src', 'page_tpl.html')).read(), page_data_js)
html = ('<!doctype html><html lang="ko"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        '<meta name="description" content="QLD 적립 전략 백테스터: 하락장 방어 규칙과 단순 적립을 세후 원화 기준으로 비교합니다.">'
        '<meta name="theme-color" content="#000000"><meta name="color-scheme" content="dark">'
        '<style>:root{color-scheme:dark;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}'
        'body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>'
        '</head><body>' + page + '</body></html>')
os.makedirs(P('site'), exist_ok=True)
open(P('site', 'index.html'), 'w').write(html)
hold = fill(open(P('src', 'hold_tpl.html')).read(), hold_js)
open(P('site', 'hold.html'), 'w').write(html.replace(page, hold))

# ---------- daily signal: 최종 전략 v2 (since 2026-10-24; v1 and the exposure-step rule kept as references) ----------
V2 = "{inflBlock:true}"  # D04 (2026-10-24): 월초 규칙은 빼고 인플레 복귀 금지만
RULES = {
    'final': ('최종 전략 v2 (v1 + 인플레 과열 복귀 금지)', V2),
    'v1': ('최종 전략 v1 (기술 4축 + 매크로 경보)', "{}"),
    'tech': ('기술 4축만', "{useMacro:false}"),
    'kelly': ('노출 조절 (참고)', "{rule:'kelly'}"),
}
js = os.path.join(tempfile.mkdtemp(), 'status.js')
open(js, 'w').write(f"""
const E=require({json.dumps(P('src','engine.js'))});
const RAW={data_js};
const D=E.prepData(RAW);
const j=D.n-1; let i0=0; while(isNaN(D.rv[i0])) i0++;
const P=Object.assign({{}},E.DEFAULTS,{{strategy:true}},{V2});
const ax=E.axesAt(D,P,j);
const out={{rv20:D.rv[j],down20:D.vols.down20[j],up20:D.vols.up20[j],r10:D.r10[j],rsiw:D.rsiw[j],expand:D.vols.rv10[j]/D.v60[j],
  axes:ax,votes:ax.reduce((a,b)=>a+b,0),ms:isNaN(D.ms[j])?null:D.ms[j],
  macroOnset:E.macroOnset(D,P,j),reentry:ax.reduce((a,b)=>a+b,0)<=P.reMaxVotes&&D.px[j]>D.ma[20][j]&&D.vols.rv10[j]<D.v60[j],
  px:D.px[j],ma20:D.ma[20][j],monthWin:P.monthPad>=0&&!!E.monthWin(D,P.monthPad)[j],inflBlock:!!(D.ib&&D.ib[j]),inflReady:!!D.ib,rules:{{}}}};
// today's regime, and tomorrow's: replay one copied day so the engine executes today's signal at the next close
const R=E.runBT(D,i0,j,P,true);
const R2raw=Object.assign({{}},RAW,{{dd:RAW.dd.concat([RAW.weekDone===false?1:7]),weekDone:true,px:RAW.px.concat([RAW.px[j]]),rq:RAW.rq.concat([0]),tb:RAW.tb.concat([RAW.tb[j]]),fx:RAW.fx.concat([RAW.fx[j]]),
  vix:RAW.vix?RAW.vix.concat([RAW.vix[j]]):RAW.vix,ms:RAW.ms?RAW.ms.concat([RAW.ms[j]]):RAW.ms,ib:RAW.ib?RAW.ib.concat([RAW.ib[j]]):RAW.ib}});
const D2=E.prepData(R2raw), R2=E.runBT(D2,i0,D2.n-1,P,true);
const ev=R2.log.filter(x=>(x.type==='exit'||x.type==='reentry')&&x.d===D2.day[D2.n-1]).pop()||null;
const lastEv=R.log.filter(x=>x.type==='exit'||x.type==='reentry').pop()||null;
out.regime=R.regime; out.next=R2.regime; out.action=ev?{{type:ev.type,msg:ev.msg}}:null; out.lastTrade=lastEv?{{d:lastEv.d,type:lastEv.type}}:null;
""" + ''.join(f"{{const R=E.runBT(D,i0,j,Object.assign({{strategy:true}},{cfg}),false);out.rules[{json.dumps(k)}]={{regime:R.regime}};}}\n" for k, (_, cfg) in RULES.items())
 + "console.log(JSON.stringify(out));\n")
st = subprocess.run(['node', js], capture_output=True, text=True, timeout=900)  # Shadow M3 격자(1988~) 추가로 약 3.5분(2026-12-05)
if st.returncode != 0:
    print(st.stderr, file=sys.stderr); sys.exit(1)
s = json.loads(st.stdout.strip().splitlines()[-1])
r4 = lambda x: None if x is None else round(x, 4)
NAME = {'in': 'QLD 보유', 'out': '이탈 중 (SGOV)', 'staged': '단계 복귀 중'}
action = s['action']
status = dict(date=last, strategy='v2', regime=s['regime'], next=s['next'],
              action=None if not action else dict(type=action['type'], msg=action['msg']),
              lastTrade=None if not s['lastTrade'] else dict(date=iso(s['lastTrade']['d']), type=s['lastTrade']['type']),
              votes=s['votes'], axes=s['axes'],
              down20=r4(s['down20']), up20=r4(s['up20']), r10=r4(s['r10']), rsiw=round(s['rsiw'], 1), expand=round(s['expand'], 2),
              macro=r4(s['ms']), macroOnset=s['macroOnset'], reentryOK=s['reentry'], rv20=r4(s['rv20']),
              ndx=round(s['px'], 2), ma20=round(s['ma20'], 2), monthWin=s['monthWin'], inflBlock=s['inflBlock'], inflNow=infl_now, infl_ok=s['inflReady'],
              rules={k: dict(name=RULES[k][0], regime=v['regime']) for k, v in s['rules'].items()},
              macroNow={m['k']: m['z'] for m in macro_now}, macro_ok=macro_ok,
              built=built, sources=used, added_rows=added)
status.update(fresh=fresh, stale=fresh['stale'])
if fc_out:  # web Today projection, tested separately from data collection
    from forecast_public import public_forecast
    status['forecast'] = public_forecast(fc_out['forecast'])
status['title'] = (f"[QLD] {last} 다음 거래일 " + ('이탈: QLD 전량 매도 → SGOV' if action and action['type'] == 'exit' else '복귀: SGOV 전량 → QLD')
                   if action else f"[QLD] {last} {NAME[status['regime']]}")

# research data: the daily run keeps research/data/ndx_ms.json fresh, but never replaces it with an older series
def save_research():
    out = P('research', 'data', 'ndx_ms.json')
    try: old_last = (lambda r: r['d0'] + sum(r['dd']))(json.load(open(out)))
    except Exception: old_last = -1
    if days[-1] >= old_last:
        json.dump({k: data[k] for k in ('d0', 'dd', 'px', 'rq', 'tb', 'fx', 'ms')}, open(out, 'w'), separators=(',', ':'))
        print(f'research data: {last} ({len(px)} rows)', file=sys.stderr)
    else: print(f'research data kept: saved series is newer than {last}', file=sys.stderr)
save_research()
if RESEARCH_ONLY:
    print(json.dumps(dict(date=last, stale=STALE, expected=fresh['expected_last']), ensure_ascii=False)); sys.exit(0)

# ---------- alert ----------
try: os.remove(P('alert.md'))  # a leftover from an earlier local run must not be sent again
except FileNotFoundError: pass
#   trade alert: only when the next close brings an exit or re-entry AND the data is fresh
#   stale alert: once per stale episode (data ends before the last completed NYSE session) — no buy/sell instruction
AX = ['변동성', '급락', '추세', '급팽창']
pv = lambda x: '–' if x is None else f'{x*100:.1f}%'
msgs = []
if STALE:
    status['title'] = f"[QLD] 데이터 지연: 마지막 종가 {last} (정상이면 {fresh['expected_last']})"
    if not (prev.get('stale') and (prev.get('fresh') or {}).get('data_last') == last):
        msgs.append(f"**데이터가 오래됐거나 일부 누락됐습니다.** 마지막 종가 {last}, 정상이라면 {fresh['expected_last']}까지 있어야 합니다(빠진 거래일 {len(missing)}일: {', '.join(missing[:5])}; 누락 시리즈: {', '.join(missing_series) or '없음'}). "
                    f"이 상태로는 매수·매도 알림을 보내지 않습니다. 데이터가 복구되면 다음 실행에서 정상 신호를 다시 계산합니다.")
        msgs.append('시리즈별 최신 날짜: ' + ' · '.join(f"{k} {v or '–'}({SRC.get(k, '저장값')})" for k, v in series_last.items()))
else:
    if action and (prev.get('date') != last or prev.get('stale') or (prev.get('action') or {}).get('type') != action['type']):
        msgs.append(('**다음 거래일 종가에 QLD를 모두 팔아 SGOV로 옮깁니다.**' if action['type'] == 'exit' else '**다음 거래일 종가에 SGOV를 모두 QLD로 옮깁니다.**')
                    + f" 사유: {action['msg'].split(' → ')[0]}")
    if prev.get('strategy') != 'v2':
        msgs.append(f"알림 기준이 **최종 전략 v2**(v1 + 인플레 과열 시 복귀 금지)로 바뀌었습니다. 현재 상태: **{NAME[status['regime']]}**.")
        if not action: status['title'] = f"[QLD] {last} 알림 기준 변경: 최종 전략 v2 · {NAME[status['regime']]}"
def atomic_write(path, text):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=os.path.dirname(path), delete=False) as fh:
        tmp = fh.name
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)

if fc_out and not STALE:
    with open(P('data', 'forecast_log.json')) as fh: old_log = json.load(fh)
    if fc_out['log'][:len(old_log)] != old_log:
        raise RuntimeError('forecast ledger prefix changed; refusing publication')
    atomic_write(P('data', 'forecast_log.json'), '[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in fc_out['log']) + '\n]\n')
    atomic_write(P('data', 'forecast_calib.json'), json.dumps(fc_out['calib'], ensure_ascii=False, indent=1))
atomic_write(P('data', 'status.json'), json.dumps(status, ensure_ascii=False, indent=1))
atomic_write(P('site', 'status.json'), json.dumps(status, ensure_ascii=False, indent=1))
if msgs:
    lines = [f"- {m}" for m in msgs]
    lines.append(f"\n신호: 기술 {status['votes']}/4축" + (f" ({'·'.join(a for a, on in zip(AX, status['axes']) if on)})" if status['votes'] else '')
                 + f" · 하방 변동성 {pv(status['down20'])} · 상방 {pv(status['up20'])} · 10일 {pv(status['r10'])} · 주봉 RSI {status['rsiw']}"
                 + f" · 10일/60일 변동성 {status['expand']}배 · 매크로 경보 {pv(status['macro'])}"
                 + (" · 월초 창(기술 축 1개 더 필요)" if status['monthWin'] else '')
                 + (f" · 인플레 과열 {'켜짐(복귀 금지)' if status['inflBlock'] else '꺼짐'}" if status['infl_ok'] else ' · 인플레 자료 없음'))
    lines.append('규칙(최종 전략 v2): 기술 4축 중 2개 이상(복귀 후 40거래일은 3개) 또는 매크로 경보 50% 신규 돌파 → 전량 SGOV. '
                 '축 1개 이하 · 20일선 위 · 10일 변동성 < 60일 변동성이고 인플레 과열(달러·PPI·유가 중 2개 이상 z>1.5)이 아닐 때 → 전량 QLD.')
    lines.append(f"데이터 출처: {', '.join(used) or '저장값'} · 점검 {fresh['checked']}")
    open(P('alert.md'), 'w').write(f"**참고용 백테스트 가상 전략 · 실계좌 매매 지시 아님 · {last} 종가 기준**\n\n" + '\n'.join(lines) + '\n')
print(json.dumps(status, ensure_ascii=False))
