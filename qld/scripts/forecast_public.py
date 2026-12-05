"""Public forecast projection: preserve documented display and shadow fields."""
ITEM_KEYS = ('k','label','now','date','p','q1','q3','cdf','skill','cand','candLabel','fallback','selN','skillN','mae',
             'cnt','mcse','start','reliability','next','confirmed','scope','verify','tradeDate')

def public_forecast(f):
    result = dict(v=2, date=f['date'], H=f['H'], ck=f['ck'], nmc=f.get('nmc'),
                  bottleneck=f.get('bottleneck'), reentryGates=f.get('reentryGates'),
                  vxn=f['vxn'], trend=f['trend'], events=f['events'][:6],
                  nmcGrid=f.get('nmcGrid'), model=f.get('model'), rev=f.get('rev'),
                  issuedAt=f.get('issuedAt'), quantile=f.get('quantile'),
                  items=[{k:x[k] for k in ITEM_KEYS if k in x} for x in f['items']])
    if f.get('shadowFailure'): result['shadowFailure'] = True
    sh=f.get('shadow')
    if sh:
        result['shadow']=dict(model=sh['model'],method=sh['method'],display=False,prereg=sh.get('prereg'),
                              grid=sh['grid'],bottleneck=sh.get('bottleneck'),reentryGates=sh.get('reentryGates'),
                              live=sh.get('live'),timing=sh.get('timing'),operational=sh.get('operational'),
                              items=[{k:x[k] for k in ITEM_KEYS+('mix',) if k in x} for x in sh['items']])
    return result
