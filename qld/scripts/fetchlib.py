"""fetch_extra.py와 fetch_scout.py가 함께 쓰는 내려받기와 CSV 저장."""
import os, time, urllib.request
OUT = os.path.join('qld', 'data', 'macro')
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': '*/*', 'Accept-Language': 'en-US,en;q=0.9'}
KEY = os.environ.get('FRED_API_KEY'); log = []
def get(u, extra=None, tries=3):
    for k in range(tries):
        try: return urllib.request.urlopen(urllib.request.Request(u, headers=dict(UA, **(extra or {}))), timeout=90).read()
        except Exception:
            if k == tries - 1: raise
            time.sleep(5)
def save(name, rows, src, header='date,value'):
    rows = sorted({r[0]: r for r in rows}.values())
    with open(os.path.join(OUT, name), 'w') as f: f.write(header + '\n' + ''.join(','.join(str(x) for x in r) + '\n' for r in rows))
    log.append(f'{name} ({src}): {len(rows)} rows {rows[0][0]}..{rows[-1][0]}' if rows else f'{name} ({src}): 0 rows')
