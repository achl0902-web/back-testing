#!/usr/bin/env python3
"""Download macro history into qld/data/macro/ and write a fetch log next to it.

FRED (public CSV, no key) for credit, rates, stress and labour series;
Yahoo Finance (yfinance) for market-based series such as the semiconductor index.
Run from the repository root: python3 qld/scripts/fetch_macro.py
"""
import csv, datetime as dt, io, json, os, sys, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

OUT = os.path.join('qld', 'data', 'macro')
os.makedirs(OUT, exist_ok=True)
log = []
UA = {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
      'Accept': 'text/csv,text/plain,*/*'}

FRED = ['NASDAQ100', 'BAA10Y', 'AAA10Y', 'BAMLH0A0HYM2', 'BAMLC0A0CM', 'T10Y3M', 'T10Y2Y', 'DGS10', 'DGS2', 'DGS3MO', 'DFF',
        'VIXCLS', 'VXNCLS', 'VXVCLS', 'STLFSI4', 'NFCI', 'ANFCI', 'NFCIRISK', 'ICSA', 'CCSA', 'SAHMREALTIME', 'UNRATE',
        'DTWEXBGS', 'DCOILWTICO', 'TEDRATE',
        # inflation / real-rate block (S08)
        'CPIAUCSL', 'CPILFESL', 'PPIACO', 'DFII10', 'T10YIE', 'T5YIFR', 'GS10', 'GS2', 'TB3MS', 'FEDFUNDS', 'M2SL', 'WALCL']
URLS = ['https://fred.stlouisfed.org/graph/fredgraph.csv?id={s}',
        'https://fred.stlouisfed.org/series/{s}/downloaddata/{s}.csv']

def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.status, r.read().decode('utf-8', 'replace')

fails = 0 if not os.environ.get('FRED_API_KEY') else 99
def write_merged(path, header, rows):
    # never shrink a stored series: FRED now serves some series (ICE BofA) for 3 years only; keep older stored dates
    old = {}
    if os.path.exists(path):
        for r in csv.reader(open(path)):
            if r and r[0][:4].isdigit(): old[r[0]] = r[1] if len(r) > 1 else ''
    new = {r[0]: (r[1] if len(r) > 1 else '') for r in rows if r and r[0][:4].isdigit()}
    # A temporary missing value must not overwrite an already observed number.
    import math
    def valid(v):
        try: return math.isfinite(float(v))
        except (ValueError, TypeError): return False
    old.update({d:v for d,v in new.items() if valid(v) or d not in old})
    tmp = path + '.tmp'
    with open(tmp, 'w') as f: f.write(header + '\n' + ''.join(f'{d},{v}\n' for d, v in sorted(old.items())))
    os.replace(tmp, path)
    return len(old)

# ---------- FRED API (needs a free key in the FRED_API_KEY secret) ----------
KEY = os.environ.get('FRED_API_KEY', '').strip()
api_ok = set()
def fetch_api(s):
    try:
        u = f'https://api.stlouisfed.org/fred/series/observations?series_id={s}&file_type=json&api_key={KEY}'
        with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60) as r:
            obs = json.loads(r.read())['observations']
        write_merged(os.path.join(OUT, f'{s}.csv'), 'observation_date,' + s, [[o['date'], o['value'] if o['value'] != '.' else ''] for o in obs])
        api_ok.add(s)
        return f'FRED-API {s}: ok {len(obs)} rows {obs[0]["date"]}..{obs[-1]["date"]}'
    except Exception as e:
        return f'FRED-API {s}: {type(e).__name__} {str(e)[:120]}'
if KEY:
    # each series has its own file; four at a time stays far below FRED's 120 requests a minute
    with ThreadPoolExecutor(4) as pool: log.extend(pool.map(fetch_api, FRED))

# ---------- public CSV: only what the API did not deliver (it often times out from GitHub runners) ----------
for s in FRED:
    if s in api_ok: continue
    if fails >= 3 and s != 'NASDAQ100':
        log.append(f'FRED {s}: skipped after 3 consecutive failures'); continue
    done = False
    for u in URLS:
        url = u.format(s=s)
        for attempt in range(1):
            try:
                code, body = get(url)
                rows = [r for r in csv.reader(io.StringIO(body)) if r]
                if code == 200 and len(rows) > 10 and len(rows[0]) >= 2:
                    write_merged(os.path.join(OUT, f'{s}.csv'), ','.join(rows[0]), rows[1:])
                    log.append(f'FRED {s}: ok {len(rows) - 1} rows {rows[1][0]}..{rows[-1][0]} via {url}')
                    done = True
                    break
                log.append(f'FRED {s}: bad response {code} {len(rows)} rows head={body[:80]!r} via {url}')
            except Exception as e:
                log.append(f'FRED {s}: {type(e).__name__} {str(e)[:120]} via {url}')
            time.sleep(2)
        if done:
            break
    if s != 'NASDAQ100': fails = 0 if done else fails + 1

# ---------- direct official sources (not via FRED) ----------
DIRECT = {
    'CHICAGOFED_nfci.csv': 'https://www.chicagofed.org/-/media/publications/nfci/nfci-data-series-csv.csv',
}
for fn, url in DIRECT.items():
    try:
        code, body = get(url)
        if code == 200 and len(body) > 1000:
            open(os.path.join(OUT, fn), 'w').write(body)
            log.append(f'DIRECT {fn}: ok {len(body)} bytes head={body[:100]!r}')
        else:
            log.append(f'DIRECT {fn}: bad {code} {len(body)} bytes')
    except Exception as e:
        log.append(f'DIRECT {fn}: {type(e).__name__} {str(e)[:120]}')

def save_yahoo(df, name, **fmt):
    """야후 응답을 저장한다. 응답에서 빠진 날(2026-12-23 응답에 12-22가 없었다)은 이미 저장한 값을 남긴다."""
    from collect import keep_dropped
    path = os.path.join(OUT, name)
    df = df.dropna(); df.index = df.index.strftime('%Y-%m-%d')
    df = keep_dropped(df, path)
    df.to_csv(path, index_label='date', **fmt)
    return df

YAHOO = {'N225': '^N225', 'GDAXI': '^GDAXI', 'KS11': '^KS11', 'FTSE': '^FTSE', 'HSI': '^HSI', 'STOXX50E': '^STOXX50E', 'MOVE': '^MOVE', 'TNX': '^TNX', 'TLT': 'TLT', 'SOX': '^SOX', 'VIX3M': '^VIX3M', 'DXY': 'DX-Y.NYB', 'COPPER': 'HG=F', 'GOLD': 'GC=F', 'RUT': '^RUT', 'SPX': '^GSPC',
         # ETFs for the buy-and-hold comparison page (adjusted closes = total return before withholding)
         'QQQ': 'QQQ', 'QLD': 'QLD', 'TQQQ': 'TQQQ', 'SPY': 'SPY', 'SSO': 'SSO', 'UPRO': 'UPRO'}
ETF_CLOSE = {'QQQ', 'QLD', 'TQQQ', 'SPY', 'SSO', 'UPRO'}
try:
    import yfinance as yf
    import pandas as pd
    for name, t in YAHOO.items():
        try:
            df = yf.download(t, start='1980-01-01', auto_adjust=False, progress=False, threads=False)
            if df is None or df.empty:
                log.append(f'YAHOO {name} {t}: empty'); continue
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = df.columns.get_level_values(0)
            col = 'Adj Close' if 'Adj Close' in df.columns else 'Close'
            save_yahoo(df[[col]].set_axis(['value'], axis=1), f'Y_{name}.csv')
            s = df[col].dropna(); s.index = s.index.strftime('%Y-%m-%d')
            if name in ETF_CLOSE and 'Close' in df.columns:  # unadjusted close too, to recover dividends (adj/close ratio)
                save_yahoo(df[['Close']].set_axis(['value'], axis=1), f'Y_{name}_C.csv')
            log.append(f'YAHOO {name} {t}: ok {len(s)} rows {s.index[0]}..{s.index[-1]} ({col})')
        except Exception as e:
            log.append(f'YAHOO {name} {t}: {type(e).__name__} {str(e)[:120]}')
except Exception as e:
    log.append(f'yfinance unavailable: {e}')

# daily high/low/close for oscillators that need the range (e.g. stochastics)
try:
    import yfinance as yf
    import pandas as pd
    for name, t in {'NDX': '^NDX', 'SPX': '^GSPC'}.items():
        try:
            df = yf.download(t, start='1985-01-01', auto_adjust=False, progress=False, threads=False)
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = df.columns.get_level_values(0)
            df = save_yahoo(df[['High', 'Low', 'Close']], f'OHLC_{name}.csv', float_format='%.4f')
            log.append(f'OHLC {name}: ok {len(df)} rows {df.index[0]}..{df.index[-1]}')
        except Exception as e:
            log.append(f'OHLC {name}: {type(e).__name__} {str(e)[:120]}')
except Exception as e:
    log.append(f'OHLC skipped: {e}')

with open(os.path.join(OUT, '_fetch_log.txt'), 'w') as f:
    f.write(f'fetched {dt.datetime.utcnow():%Y-%m-%d %H:%M} UTC\n' + '\n'.join(log) + '\n')
print('\n'.join(log))
