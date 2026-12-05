"""Verify actual fixed JavaScript matches independent corrected Python (same frozen inputs)."""
import datetime as dt,json,sys
from pathlib import Path
rawpath,baseline,fixed,independent=sys.argv[1:]
sys.path.insert(0,independent)
from independent import load,features,simulate
raw,dates=load(rawpath);price,signals=features(raw,dates)
orig=json.loads(Path(baseline).read_text());out=json.loads(Path(fixed).read_text())
assert len(orig)==len(out)==12
for b,j in zip(orig,out):
    s,e=map(dt.date.fromisoformat,[b['start'],b['end']])
    p=simulate(raw,dates,price,signals,s,e,strategy=b['strategy'],corrected=True,weekly=b['weekly'],initial=b['initial'])
    assert p['events']==j['events'],(s,e,'events')
    for k in ['irr','mddTwr','twrCagr','finalAfter','taxesPaid','liqTax']:
        tolerance=1e-5 if k in ['irr','mddTwr','twrCagr'] else 1.
        assert abs(p[k]-j[k])<=tolerance,(s,e,k,p[k],j[k])
    assert j['unpaidTax']<=1e-7
    print(s,e,b['strategy'],'PASS',j['irr'],j['mddTwr'],j['finalAfter'])
print('REMEDIATION_PARITY=12/12')
