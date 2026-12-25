#!/usr/bin/env python3
"""T09: first-release (ALFRED, output_type=4) values for revised macro series -> qld/research/data/vintage/<S>_first.csv.

Every run fetches again and adds what is new. A stored first release is never replaced by a later one, and a failed
request leaves the stored file as it is.
"""
import csv, datetime as dt, json, os, time, urllib.request
OUT = os.path.join('qld', 'research', 'data', 'vintage')
KEY = os.environ.get('FRED_API_KEY'); log = []

def observations(query, timeout=240):
    u = f'https://api.stlouisfed.org/fred/series/observations?{query}&file_type=json&api_key={KEY}'
    for attempt in range(3):
        try: return [o for o in json.load(urllib.request.urlopen(u, timeout=timeout))['observations'] if o['value'] not in ('.', '')]
        except Exception as e:
            if attempt == 2: log.append(f'{query.split("&")[0]}: failed {type(e).__name__} {str(e)[:120]}')
            else: time.sleep(10)
    return []

def read_first(path):
    if not os.path.exists(path): return {}
    with open(path) as f: return {r['date']: (r['value'], r['realtime_start']) for r in csv.DictReader(f)}

def merge_first(stored, obs):
    """date -> (value, first release date); the earliest release wins."""
    out = dict(stored)
    for o in obs:
        if o['date'] not in out or o['realtime_start'] < out[o['date']][1]: out[o['date']] = (o['value'], o['realtime_start'])
    return out

def year_windows(stored, today):
    """Release windows still to ask for: from the last stored release year to today. ALFRED rejects a window that ends in the future."""
    first = int(max(rs for _, rs in stored.values())[:4]) if stored else 2011
    return [(f'{y}-01-01', min(f'{y}-12-31', today.isoformat())) for y in range(first, today.year + 1) if f'{y}-01-01' <= today.isoformat()]

def write(path, header, rows):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f: f.write(header + '\n' + '\n'.join(','.join(r) for r in rows) + '\n')
    os.replace(tmp, path)

def main():
    os.makedirs(OUT, exist_ok=True)
    today = dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)  # FRED의 오늘은 미국 중부 시각이라 하루 앞까지만 묻는다
    # PPIACO: 첫 발표치로 인플레 과열·앞날 예측 개정값 영향 재검증(2단계). CPIAUCSL: 첫 발표일(realtime_start)을 앞날 예측의 CPI 발표일 이벤트로 씀(src/fsim.js)
    for s in ['ICSA', 'NFCIRISK', 'STLFSI4', 'CPIAUCSL', 'PPIACO']:
        path = os.path.join(OUT, f'{s}_first.csv'); stored = read_first(path)
        # NFCIRISK: the full first-release query times out (504); ask year by year of release instead
        windows = year_windows(stored, today) if s == 'NFCIRISK' else [('1776-07-04', '9999-12-31')]
        obs = [o for a, b in windows for o in observations(f'series_id={s}&realtime_start={a}&realtime_end={b}&output_type=4')]
        rows = merge_first(stored, obs)
        if not rows: continue
        write(path, 'date,value,realtime_start', [(d, *rows[d]) for d in sorted(rows)])
        log.append(f'{s}: {len(rows)} rows (+{len(rows) - len(stored)}) {min(rows)}..{max(rows)} · first vintage {min(r[1] for r in rows.values())}')
    # PPIACO 전체 개정 이력(output_type=1): 실제 개정 시점으로 '그때 공개된 값'을 만든다(앞날 예측 2단계 PPI 점검)
    obs = observations('series_id=PPIACO&realtime_start=1776-07-04&realtime_end=9999-12-31&output_type=1&observation_start=1995-01-01', 300)
    if obs:
        write(os.path.join(OUT, 'PPIACO_vintages.csv'), 'date,value,realtime_start,realtime_end',
              [(o['date'], o['value'], o['realtime_start'], o['realtime_end']) for o in obs])
        log.append(f'PPIACO vintages: {len(obs)} rows')
    open(os.path.join(OUT, 'fetch_log.txt'), 'w').write('\n'.join(log) + '\n'); print('\n'.join(log))

if __name__ == '__main__': main()
