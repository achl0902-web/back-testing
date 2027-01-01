#!/usr/bin/env python3
"""T08: build pre-1986 research datasets (data/hist_spx.json, data/hist_ixic0.json, data/hist_ixicd.json) from data/hist/.
T27: data/hist_spx1950.json, the sealed 1950~59 era (PROTOCOL A11); 1945~49 is indicator warm-up only, as 1955~60 is for hist_spx.json.

Total return = daily close change + Shiller monthly D/P / 252 (S&P). T-bill = TB3MS (monthly). FX fixed (1000).
Macro alarm share: scripts/macro.py on a directory of reconstructed series (only indicators that existed then).
Monthly yields (BAA, AAA, GS10, TB3MS) are used from the first day of the following month, then forward-filled on
business days so the daily shifts in macro.py (63, 126 observations) keep their meaning.
Run from qld/research: python3 lib/build_hist.py
"""
import os, sys, tempfile, shutil
import numpy as np, pandas as pd
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); Q = os.path.dirname(R)
H, M = os.path.join(R, 'data', 'hist'), os.path.join(Q, 'data', 'macro')
sys.path.insert(0, os.path.join(Q, 'scripts')); import macro

from histlib import ser, save
END = pd.Timestamp('1985-12-31')
gs10, tb3, baa, aaa = ser(os.path.join(M, 'GS10.csv')), ser(os.path.join(M, 'TB3MS.csv')), ser(os.path.join(H, 'BAA.csv')), ser(os.path.join(H, 'AAA.csv'))
bdays = pd.bdate_range('1950-01-01', '1990-12-31')
def monthly_to_daily(s):  # value of month M usable from the first day of M+1
    s = s.copy(); s.index = s.index + pd.offsets.MonthBegin(1)
    return s.reindex(bdays.union(s.index)).ffill().reindex(bdays).dropna()
mdir = tempfile.mkdtemp(prefix='histmacro-')
def put(name, s): s.rename('value').to_csv(os.path.join(mdir, f'{name}.csv'), index_label='date')
put('BAA10Y', monthly_to_daily(baa - gs10.reindex(baa.index)).dropna())
put('AAA10Y', monthly_to_daily(aaa - gs10.reindex(aaa.index)).dropna())
put('T10Y3M', monthly_to_daily(gs10 - tb3.reindex(gs10.index)).dropna())
for f in ['DFF', 'ICSA', 'NFCIRISK', 'SAHMREALTIME']: shutil.copy(os.path.join(M, f'{f}.csv'), os.path.join(mdir, f'{f}.csv'))

sh = pd.read_csv(os.path.join(H, 'shiller_monthly.csv'), parse_dates=['Date']).set_index('Date')
dp = (sh['Dividend'] / sh['SP500']).dropna()            # annual dividend yield by month
tbm = (tb3 / 100)

def build(close, div, out, start, end=END):
    c = close[(close.index >= start) & (close.index <= end)]
    idx = c.index
    mkey = idx.to_period('M').to_timestamp()
    y = dp.reindex(mkey).ffill().values if div == 'spx' else np.zeros(len(idx))
    r = c.pct_change().fillna(0).values + y / 252
    tb = tbm.reindex(mkey).ffill().values
    raw_m, z, share = macro.compute(mdir, idx)
    nav = z.notna().sum(axis=1)
    save(os.path.join(R, 'data', out), idx, c, r, tb, share)
    ok = share.notna()
    print(f'{out}: {idx[0].date()}..{idx[-1].date()} {len(idx)}일 · 배당 {"쉴러 D/P" if div == "spx" else "0%"} · 매크로 지표 수(중앙) {int(nav.median())} · 경보 비율 있는 날 {ok.mean()*100:.0f}% (첫날 {share.dropna().index[0].date() if ok.any() else "-"}) · 50% 이상 날 {(share >= 0.5).mean()*100:.1f}%')

gspc, ixic = ser(os.path.join(H, 'GSPC.csv')), ser(os.path.join(H, 'IXIC.csv'))
build(gspc, 'spx', 'hist_spx.json', pd.Timestamp('1955-01-03'))
build(ixic, 'none', 'hist_ixic0.json', pd.Timestamp('1971-02-05'))
build(ixic, 'spx', 'hist_ixicd.json', pd.Timestamp('1971-02-05'))
g27 = ser(os.path.join(H, 'GSPC_1927.csv'))
build(pd.concat([g27[g27.index < gspc.index[0]], gspc]), 'spx', 'hist_spx1950.json', pd.Timestamp('1945-01-02'), pd.Timestamp('1959-12-31'))
shutil.rmtree(mdir)
