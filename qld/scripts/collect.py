#!/usr/bin/env python3
"""Daily close collection for the QLD builder: success means the required sessions are present.

A provider returning *some* rows is not success (2026-12-15: Yahoo returned QQQ only through
2026-12-11, the build counted 5/5 series and never tried a fallback). Each series is checked
against the NYSE sessions it must cover; only the missing series are re-fetched, Yahoo first
(with one retry), then Stooq, then the Nasdaq official API. The old GitHub mirrors were removed:
kydchen/qqq-tqqq-signal-dashboard stopped at 2026-11-20 and specterz/tqqq_161ma is gone (404).

QQQ must be dividend/split-adjusted. Yahoo supplies Adj Close; Stooq and Nasdaq supply plain
closes, whose levels must never be spliced onto the adjusted series. A plain-close fallback is
accepted only as *returns*: its returns over the overlap with Yahoo's adjusted series must match
(no dividend-sized jump), and missing days are chained onto the last adjusted level. If the
returns disagree, the fallback is rejected rather than fabricating a return. NDX proxy returns
are never substituted for QQQ returns.
"""
import csv, datetime as dt, json, sys, urllib.request
from zoneinfo import ZoneInfo

NY = ZoneInfo('America/New_York')
SERIES = ('ndx', 'qqq', 'fx', 'tb', 'vix')
REQUIRED = ('ndx', 'qqq')  # must cover every required session; fx/tb/vix forward-fill as before

# ---------- NYSE calendar ----------
def nyse_holidays(yr):
    from datetime import date, timedelta as td
    def obs(d):  # Saturday -> Friday, Sunday -> Monday
        return d - td(1) if d.weekday() == 5 else d + td(1) if d.weekday() == 6 else d
    def nth(mo, wd, k):  # k-th weekday wd of month (k = -1: last)
        if k > 0: d = date(yr, mo, 1); d += td((wd - d.weekday()) % 7); return d + td(7 * (k - 1))
        d = date(yr, mo + 1, 1) - td(1) if mo < 12 else date(yr, 12, 31); return d - td((d.weekday() - wd) % 7)
    a = yr % 19; b, c = divmod(yr, 100); dd_ = (19 * a + b - b // 4 - (b - (b + 8) // 25 + 1) // 3 + 15) % 30
    e = (32 + 2 * (b % 4) + 2 * (c // 4) - dd_ - c % 4) % 7; f_ = dd_ + e - 7 * ((a + 11 * dd_ + 22 * e) // 451) + 114
    easter = date(yr, f_ // 31, f_ % 31 + 1)
    h = {nth(1, 0, 3), nth(2, 0, 3), easter - td(2), nth(5, 0, -1), obs(date(yr, 7, 4)), nth(9, 0, 1), nth(11, 3, 4), obs(date(yr, 12, 25))}
    if date(yr, 1, 1).weekday() != 5: h.add(obs(date(yr, 1, 1)))   # New Year on Saturday is not observed
    if yr >= 2022: h.add(obs(date(yr, 6, 19)))
    return h

def is_session(d): return d.weekday() < 5 and d not in nyse_holidays(d.year)

def early_close(d):
    """13:00 ET close: day after Thanksgiving, Christmas Eve, day before Independence Day."""
    if not is_session(d): return False
    if (d.month, d.day) in ((12, 24), (7, 3)): return True
    return d.month == 11 and d.weekday() == 4 and 23 <= d.day <= 29  # Friday after 4th Thursday

def close_final(d):
    """When session d's close is final (30 min after the bell, as before)."""
    return dt.datetime.combine(d, dt.time(13, 30) if early_close(d) else dt.time(16, 30), tzinfo=NY)

def expected_session(now_utc):
    """Last NYSE session whose close is final at now_utc."""
    d = now_utc.astimezone(NY).date()
    while not (is_session(d) and now_utc >= close_final(d)):
        d -= dt.timedelta(days=1)
    return d

def sessions_between(after, through):
    """Sessions d with after < d <= through (dates)."""
    out, d = [], after + dt.timedelta(days=1)
    while d <= through:
        if is_session(d): out.append(d)
        d += dt.timedelta(days=1)
    return out

# ---------- providers: each returns ({date_iso: value}, kind) or ({}, kind) ----------
# kind 'adj' = dividend/split-adjusted (QQQ from Yahoo); 'close' = plain close/index level.
def yahoo_series(name, start):
    tickers = {'ndx': ('^NDX', 'Close', 1), 'qqq': ('QQQ', 'Adj Close', 1), 'fx': ('KRW=X', 'Close', 1),
               'tb': ('^IRX', 'Close', 0.01), 'vix': ('^VIX', 'Close', 1)}
    ticker, col, scale = tickers[name]
    kind = 'adj' if name == 'qqq' else 'close'
    try:
        import yfinance as yf
        import pandas as pd
        df = yf.download(ticker, start=start, auto_adjust=False, progress=False, threads=False)
        if df is None or df.empty: return {}, kind
        if isinstance(df.columns, pd.MultiIndex):
            df.columns = df.columns.get_level_values(0)
        s = df[col].dropna()
        return {d.strftime('%Y-%m-%d'): float(v) * scale for d, v in s.items()}, kind
    except Exception as e:
        print(f'yahoo {ticker} failed:', e, file=sys.stderr); return {}, kind

def _get(url, timeout=30):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json,text/csv,*/*'})
    return urllib.request.urlopen(req, timeout=timeout).read().decode()

def stooq_series(name, start):
    sym = {'ndx': '%5Endx', 'qqq': 'qqq.us', 'fx': 'usdkrw'}.get(name)
    if not sym: return {}, 'close'
    try:
        d = {}
        for row in csv.DictReader(_get(f'https://stooq.com/q/d/l/?s={sym}&i=d').splitlines()):
            if row.get('Date', '') >= start and row.get('Close') not in (None, '', 'N/D'):
                d[row['Date']] = float(row['Close'])
        return d, 'close'
    except Exception as e:
        print(f'stooq {sym} failed:', e, file=sys.stderr); return {}, 'close'

def nasdaq_series(name, start):
    # Official Nasdaq API, plain closes only. QQQ is an ETF, NDX an index.
    path = {'qqq': 'QQQ', 'ndx': 'NDX'}.get(name)
    if not path: return {}, 'close'
    try:
        url = (f'https://api.nasdaq.com/api/quote/{path}/historical?assetclass='
               f'{"etf" if name == "qqq" else "index"}&fromdate={start}&limit=9999')
        rows = json.loads(_get(url))['data']['tradesTable']['rows'] or []
        d = {}
        for row in rows:
            day = dt.datetime.strptime(row['date'], '%m/%d/%Y').date().isoformat()
            if day >= start: d[day] = float(str(row['close']).replace(',', '').replace('$', ''))
        return d, 'close'
    except Exception as e:
        print(f'nasdaq {name} failed:', e, file=sys.stderr); return {}, 'close'

PROVIDERS = (('yahoo', yahoo_series), ('yahoo-retry', yahoo_series),
             ('stooq', stooq_series), ('nasdaq', nasdaq_series))

def _chain_adjusted(adj, plain, tol=0.002):
    """Extend adjusted QQQ with plain-close returns, or return None if bases disagree.

    Overlap returns must match within tol (a dividend ex-date inside the overlap makes plain
    returns differ by the dividend yield, ~0.1-0.3% for QQQ, and the fallback is rejected).
    Missing days after the last adjusted date are chained by plain returns, so the level stays
    on the adjusted basis. Days before/within the adjusted range are never overwritten.
    """
    if not adj or not plain: return None
    overlap = sorted(set(adj) & set(plain))
    if len(overlap) < 3: return None
    for prev, cur in zip(overlap, overlap[1:]):
        if adj[prev] <= 0 or plain[prev] <= 0: return None
        if abs((adj[cur] / adj[prev]) / (plain[cur] / plain[prev]) - 1) > tol: return None
    out, last = {}, max(adj)
    level, prev_plain = adj[last], plain.get(last)
    if prev_plain is None: return None
    for day in sorted(d for d in plain if d > last):
        if plain[day] <= 0 or prev_plain <= 0: return None
        level *= plain[day] / prev_plain
        out[day] = level
        prev_plain = plain[day]
    return out

def saved_history(path):
    """Closes already published by earlier successful runs (research/data/ndx_ms.json).

    Returns {'ndx': {iso: close}, 'qqq': {iso: adjusted daily return}}; {} when unreadable.
    """
    try:
        with open(path) as fh: raw = json.load(fh)
        day, days = raw['d0'], [raw['d0']]
        for step in raw['dd']:
            day += step; days.append(day)
        iso = [(dt.date(1970, 1, 1) + dt.timedelta(days=n)).isoformat() for n in days]
        if not len(iso) == len(raw['px']) == len(raw['rq']): return {}
        return {'ndx': dict(zip(iso, raw['px'])), 'qqq': dict(zip(iso, raw['rq']))}
    except (OSError, ValueError, KeyError, TypeError):
        return {}

def keep_dropped(df, path):
    """df(날짜 문자열 인덱스)에 없고 저장본에만 있는 날을 저장값으로 채운다. 배당·분할로 과거 수준이 다시 매겨진
    시리즈는 직전 공통일의 비율로 맞춰, 옛 수준과 새 수준이 섞이지 않게 한다."""
    import os
    import pandas as pd
    if not os.path.exists(path): return df
    old = pd.read_csv(path, index_col='date')[list(df.columns)].dropna()
    common = old.index.intersection(df.index).sort_values()
    kept = {}
    for d in old.index.difference(df.index):
        before = common[common < d]
        if len(before): kept[d] = old.loc[d] * (df.loc[before[-1]] / old.loc[before[-1]])
    if not kept: return df
    return pd.concat([df, pd.DataFrame.from_dict(kept, orient='index')]).sort_index()

def fill_saved(name, series, need, saved, tol=2e-4):
    """Fill required sessions a provider dropped again with the close verified when it was published.

    2026-12-24: Yahoo returned 12-21 and 12-23 for ^NDX and QQQ but no 12-22, which had been
    collected and published the day before. Only dates present in the saved series are filled, and
    only when the three saved sessions before the gap still agree with the provider. QQQ is chained
    by its saved adjusted return, so the level stays on the provider's current adjustment basis.
    Returns the filled dates.
    """
    known, filled = saved.get(name) or {}, []
    order = sorted(known)
    for day in need:
        if day in series or day not in known: continue
        i = order.index(day)
        if name == 'ndx':
            checks = [d for d in order[max(0, i - 10):i] if d in series and d not in filled][-3:]
            same = all(abs(known[d] / series[d] - 1) <= tol for d in checks)
            value = known[day]
        else:
            before = order[max(0, i - 10):i]
            checks = [(a, b) for a, b in zip(before, before[1:]) if a in series and b in series][-3:]
            same = all(abs(series[b] / series[a] - 1 - known[b]) <= tol for a, b in checks)
            if i == 0 or order[i - 1] not in series: continue
            value = series[order[i - 1]] * (1 + known[day])
        if len(checks) < 3 or not same or not value > 0:
            print(f'saved {name} {day}: rejected, history disagrees with provider', file=sys.stderr); continue
        series[day] = value; filled.append(day)
    return filled

def collect(required_dates, start, providers=PROVIDERS, saved=None):
    """Collect all series; a required series is done only when it covers required_dates[name].

    required_dates: {name: [date, ...]} sessions that must be present (empty = best effort).
    Returns (series, sources, attempts): series {name: {iso: value}}, sources {name: provider
    that supplied the latest date}, attempts {name: [(provider, latest_date_or_None), ...]}.
    Earlier providers win per date; later providers only fill missing dates. saved (saved_history)
    is used after Yahoo's retry and before the slower fallbacks.
    """
    series = {nm: {} for nm in SERIES}
    sources, attempts = {}, {}
    for nm in SERIES:
        need = [d.isoformat() for d in required_dates.get(nm, [])]
        attempts[nm] = []
        def use_saved():
            days = fill_saved(nm, series[nm], need, saved) if saved and nm in REQUIRED and series[nm] else []
            if days:
                attempts[nm].append(('saved', max(days)))
                print(f'saved {nm}: filled {", ".join(days)}', file=sys.stderr)
        for pname, fetch in providers:
            if not pname.startswith('yahoo'): use_saved()
            if need and all(d in series[nm] for d in need): break
            if not need and series[nm]: break
            data, kind = fetch(nm, start)
            attempts[nm].append((pname, max(data) if data else None))
            if not data: continue
            if nm == 'qqq' and kind != 'adj':
                data = _chain_adjusted(series[nm], data)
                if data is None:
                    attempts[nm][-1] = (pname, 'rejected:return-basis-mismatch')
                    continue
            filled = False
            for day, value in data.items():
                if day not in series[nm] and value > 0:
                    series[nm][day] = value; filled = True
            if filled and (not sources.get(nm) or max(data) >= max(series[nm])):
                if max(data) == max(series[nm]): sources[nm] = pname
        if need and any(d not in series[nm] for d in need): use_saved()
        if series[nm] and nm not in sources: sources[nm] = attempts[nm][0][0] if attempts[nm] else None
    return series, sources, attempts

def assess(base_last, expected, series, appended_last, offline=False):
    """Freshness verdict. appended_last = last date actually appended to the base series.

    Stale when a required session is missing from the appended data or a required series does
    not reach the expected session. Returns dict with stale/missing/missing_series/failure.
    """
    want = [d.isoformat() for d in sessions_between(base_last, expected)]
    missing = [d for d in want if d > appended_last.isoformat()]
    series_last = {nm: max((d for d in series[nm] if d <= expected.isoformat()), default=None) for nm in SERIES}
    missing_series = [nm for nm in REQUIRED if series_last[nm] != expected.isoformat()]
    stale = bool(missing or missing_series) and not offline
    failure = None
    if stale:
        failure = dict(kind='data', missing_sessions=missing[:10], missing_series=missing_series,
                       detail='required close data incomplete; signal and ledger publication blocked')
    return dict(stale=stale, missing=missing, missing_series=missing_series,
                series_last=series_last, failure=failure)
