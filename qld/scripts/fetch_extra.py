#!/usr/bin/env python3
"""T16: one-off download of the indicators the user asked about (2026-10-24) that the research data does not have yet.
Writes date,value CSVs into qld/data/macro (read by research/lib/macro.js) and a log to qld/research/data/extra_fetch_log.txt:
  MARGIN_Z1.csv    Fed Z.1 margin accounts at brokers and dealers (FRED BOGZ1FL663067003Q, quarterly, 1945~)
  CBOE_TOTALPC.csv / CBOE_EQUITYPC.csv / CBOE_PCARCHIVE.csv  CBOE put/call ratios (daily; the public CSVs stop in 2019)
Each source is independent: a failure is logged and the others still run.
"""
import csv, datetime as dt, io, json, os, re, time
from fetchlib import KEY, OUT, get, log, save
LOG = os.path.join('qld', 'research', 'data', 'extra_fetch_log.txt')

# 1) Fed Z.1 margin accounts (FRED)
try:
    u = (f'https://api.stlouisfed.org/fred/series/observations?series_id=BOGZ1FL663067003Q&file_type=json&api_key={KEY}' if KEY
         else 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=BOGZ1FL663067003Q')
    t = get(u).decode()
    rows = ([(o['date'], o['value']) for o in json.loads(t)['observations'] if o['value'] not in ('.', '')] if KEY
            else [tuple(l.split(',')) for l in t.strip().split('\n')[1:] if not l.endswith(',.')])
    save('MARGIN_Z1.csv', rows, 'FRED BOGZ1FL663067003Q')
except Exception as e: log.append(f'MARGIN_Z1: failed {e}')

# 3) CBOE put/call CSVs
for nm, f in [('CBOE_TOTALPC.csv', 'totalpc.csv'), ('CBOE_EQUITYPC.csv', 'equitypc.csv'), ('CBOE_PCARCHIVE.csv', 'pcratioarchive.csv')]:
    try:
        t = get('https://cdn.cboe.com/resources/options/volume_and_call_put_ratios/' + f).decode('utf8', 'ignore'); rows = []
        for r in csv.reader(io.StringIO(t)):
            if not r: continue
            try: d = dt.datetime.strptime(r[0].strip(), '%m/%d/%Y').date()
            except ValueError: continue
            vals = [x for x in (c.strip() for c in r[1:]) if re.fullmatch(r'-?\d+(\.\d+)?', x)]
            if vals: rows.append((d.isoformat(), float(vals[-1])))  # last numeric column = P/C ratio
        save(nm, rows, 'cdn.cboe.com/' + f)
    except Exception as e: log.append(f'{nm}: failed {e}')

# 3b) CBOE daily market statistics JSON (free, by date, 2019-10-07 onward): fills the gap after the CSVs end
try:
    def _load(n):
        p = os.path.join(OUT, n)
        return [tuple(l.split(',')) for l in open(p).read().strip().split('\n')[1:]] if os.path.exists(p) else []
    rows_t, rows_e = _load('CBOE_TOTALPC_D.csv'), _load('CBOE_EQUITYPC_D.csv'); miss = 0  # incremental: start after the last saved day
    d = (dt.date.fromisoformat(rows_t[-1][0]) + dt.timedelta(days=1)) if rows_t else dt.date(2019, 10, 7)
    while d <= dt.date.today():
        if d.weekday() < 5:
            try:
                j = json.loads(get(f'https://cdn.cboe.com/data/us/options/market_statistics/daily/{d.isoformat()}_daily_options', tries=2))
                r = {x['name'].upper(): x['value'] for x in j.get('ratios', [])}
                if 'TOTAL PUT/CALL RATIO' in r: rows_t.append((d.isoformat(), float(r['TOTAL PUT/CALL RATIO'])))
                if 'EQUITY PUT/CALL RATIO' in r: rows_e.append((d.isoformat(), float(r['EQUITY PUT/CALL RATIO'])))
            except Exception: miss += 1
            time.sleep(0.2)
        d += dt.timedelta(days=1)
    save('CBOE_TOTALPC_D.csv', rows_t, f'cdn.cboe.com daily json, {miss} weekdays missing (holidays included)')
    save('CBOE_EQUITYPC_D.csv', rows_e, 'cdn.cboe.com daily json')
except Exception as e: log.append(f'CBOE daily: failed {e}')

os.makedirs(os.path.dirname(LOG), exist_ok=True)
open(LOG, 'w').write(dt.datetime.utcnow().strftime('%Y-%m-%dT%H:%MZ') + '\n' + '\n'.join(log) + '\n'); print('\n'.join(log))
