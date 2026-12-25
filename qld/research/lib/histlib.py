"""build_hist.py와 build_era1928.py가 함께 쓰는 CSV 읽기와 자료 저장."""
import json
import numpy as np, pandas as pd

def ser(path, col=1):
    x = pd.read_csv(path); return pd.Series(pd.to_numeric(x.iloc[:, col], errors='coerce').values, index=pd.to_datetime(x.iloc[:, 0])).dropna()

def save(path, idx, px, r, tb, share):
    day = ((idx - pd.Timestamp('1970-01-01')).days).astype(int)
    d = dict(d0=int(day[0]), dd=[int(x) for x in np.diff(day)], px=[round(float(v), 4) for v in px.values], rq=[float('%.7g' % v) for v in r],
             tb=[round(float(v), 5) for v in tb], fx=[1000.0] * len(idx), ms=[None if np.isnan(v) else round(float(v), 3) for v in share.values])
    json.dump(d, open(path, 'w'), separators=(',', ':'))
