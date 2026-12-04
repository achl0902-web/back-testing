#!/usr/bin/env python3
"""T09: first-release (ALFRED, output_type=4) values for revised macro series -> qld/research/data/vintage/<S>_first.csv."""
import json, os, time, urllib.request
OUT = os.path.join('qld', 'research', 'data', 'vintage'); os.makedirs(OUT, exist_ok=True)
KEY = os.environ.get('FRED_API_KEY'); log = []
for s in ['ICSA', 'NFCIRISK', 'STLFSI4', 'CPIAUCSL', 'PPIACO']:  # PPIACO: 첫 발표치로 인플레 과열·앞날 예측 개정값 영향 재검증(2단계)  # CPIAUCSL: 첫 발표일(realtime_start)을 앞날 예측의 CPI 발표일 이벤트로 씀(src/fsim.js)
  if os.path.exists(os.path.join(OUT, f'{s}_first.csv')): log.append(f'{s}: kept'); continue
  for attempt in range(3):
    try:
        u = (f'https://api.stlouisfed.org/fred/series/observations?series_id={s}&realtime_start=1776-07-04&realtime_end=9999-12-31'
             f'&output_type=4&file_type=json&api_key={KEY}')
        obs = json.load(urllib.request.urlopen(u, timeout=240))['observations']
        rows = [(o['date'], o['value'], o.get('realtime_start', '')) for o in obs if o['value'] not in ('.', '')]
        open(os.path.join(OUT, f'{s}_first.csv'), 'w').write('date,value,realtime_start\n' + '\n'.join(','.join(r) for r in rows) + '\n')
        log.append(f'{s}: {len(rows)} rows {rows[0][0]}..{rows[-1][0]} · first vintage {min(r[2] for r in rows)}'); break
    except Exception as e:
        if attempt == 2: log.append(f'{s}: failed {type(e).__name__} {e}')
        time.sleep(10)
# NFCIRISK: the full first-release query times out (504); ask year by year of release instead
if not os.path.exists(os.path.join(OUT, 'NFCIRISK_first.csv')):
    rows = {}
    for yr in range(2011, 2027):
        for attempt in range(3):
            try:
                u = (f'https://api.stlouisfed.org/fred/series/observations?series_id=NFCIRISK&realtime_start={yr}-01-01&realtime_end={yr}-12-31'
                     f'&output_type=4&file_type=json&api_key={KEY}')
                for o in json.load(urllib.request.urlopen(u, timeout=240))['observations']:
                    if o['value'] not in ('.', '') and (o['date'] not in rows or o.get('realtime_start', '') < rows[o['date']][1]):
                        rows[o['date']] = (o['value'], o.get('realtime_start', ''))
                break
            except Exception as e:
                if attempt == 2: log.append(f'NFCIRISK {yr}: failed {type(e).__name__} {e}')
                time.sleep(10)
    if rows:
        ks = sorted(rows)
        open(os.path.join(OUT, 'NFCIRISK_first.csv'), 'w').write('date,value,realtime_start\n' + '\n'.join(f'{k},{rows[k][0]},{rows[k][1]}' for k in ks) + '\n')
        log.append(f'NFCIRISK (by year): {len(ks)} rows {ks[0]}..{ks[-1]} · first vintage {min(v[1] for v in rows.values())}')
# PPIACO 전체 개정 이력(output_type=1): 실제 개정 시점으로 '그때 공개된 값'을 만든다(앞날 예측 2단계 PPI 점검)
if not os.path.exists(os.path.join(OUT, 'PPIACO_vintages.csv')):
    for attempt in range(3):
        try:
            u = ('https://api.stlouisfed.org/fred/series/observations?series_id=PPIACO&realtime_start=1776-07-04&realtime_end=9999-12-31'
                 f'&output_type=1&observation_start=1995-01-01&file_type=json&api_key={KEY}')
            obs = json.load(urllib.request.urlopen(u, timeout=300))['observations']
            rows = [(o['date'], o['value'], o['realtime_start'], o['realtime_end']) for o in obs if o['value'] not in ('.', '')]
            open(os.path.join(OUT, 'PPIACO_vintages.csv'), 'w').write('date,value,realtime_start,realtime_end\n' + '\n'.join(','.join(r) for r in rows) + '\n')
            log.append(f'PPIACO vintages: {len(rows)} rows'); break
        except Exception as e:
            if attempt == 2: log.append(f'PPIACO vintages: failed {type(e).__name__} {e}')
            time.sleep(10)
open(os.path.join(OUT, 'fetch_log.txt'), 'w').write('\n'.join(log) + '\n'); print('\n'.join(log))
