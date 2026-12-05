"""Backtest-only source quality. No mutation of production signal, forecast or research vectors."""
import datetime as dt, hashlib, math
from pathlib import Path
import numpy as np
import pandas as pd

def read(p):
    x=pd.read_csv(p); s=pd.Series(pd.to_numeric(x.iloc[:,1],errors="coerce").values,index=pd.to_datetime(x.iloc[:,0])).dropna().sort_index()
    if s.index.has_duplicates: raise ValueError("duplicate observations "+str(p))
    return s
def align(s,idx,lag=0,stale=90):
    if not len(s): return pd.Series(np.nan,index=idx)
    s=s.copy();s.index=s.index+pd.Timedelta(days=lag);s=s[~s.index.duplicated(keep="last")].sort_index()
    grid=idx.union(s.index)
    a=s.reindex(grid).ffill().reindex(idx)
    seen=pd.Series(s.index,index=s.index).reindex(grid).ffill().reindex(idx)
    a[(idx-seen)>pd.Timedelta(days=stale)]=np.nan
    return a
def z(a):
    r=a.rolling(756,min_periods=252)
    return ((a-r.mean())/r.std()).clip(-4,4)
def pct(a,k): return a/a.shift(k)-1
def clean(a): return [None if pd.isna(x) else float(x) for x in a]
def first(folder,n,idx,lag,transform=None):
    p=folder/(n+"_first.csv"); x=pd.read_csv(p,parse_dates=["date","realtime_start"]).sort_values("date").drop_duplicates("date",keep="first")
    x["value"]=pd.to_numeric(x["value"],errors="coerce")
    x=x.dropna(subset=["value","realtime_start"])
    x["available"]=x[["realtime_start"]].join((x.date+pd.Timedelta(days=lag)).rename("fixed")).max(axis=1)
    values=pd.Series(x.value.values,index=x.date)
    if transform=="claims":
        # Four current and 52-week-earlier four-week observations all must have been published.
        v=values.rolling(4).mean();values=pct(v,52)
        avail=x.available.reset_index(drop=True)
        # Use integer nanoseconds max across required windows; no future availability.
        from collections import deque
        av=[]
        for i in range(len(x)):
            if i<55:av.append(pd.NaT);continue
            required=list(range(i-3,i+1))+list(range(i-55,i-51))
            # Gaps invalidate the exact weekly transform.
            if (x.date.iloc[i]-x.date.iloc[i-52]).days!=364 or (x.date.iloc[i]-x.date.iloc[i-3]).days!=21 or (x.date.iloc[i-52]-x.date.iloc[i-55]).days!=21:av.append(pd.NaT);continue
            av.append(max(avail.iloc[j] for j in required))
        available=pd.Series(av,index=values.index)
    else:available=pd.Series(x.available.values,index=values.index)
    frame=pd.DataFrame({"v":values,"a":available}).dropna()
    frame["obs"]=frame.index
    # At a release date, use latest observation, never roll back to late old observation.
    frame=frame.sort_values(["a","obs"]);frame=frame[frame.obs==frame.obs.cummax()]
    s=pd.Series(frame.v.values,index=pd.DatetimeIndex(frame.a))
    aligned=align(s,idx,0)
    meta=dict(rows=len(x),obs_first=str(x.date.min().date()),obs_last=str(x.date.max().date()),release_first=str(x.realtime_start.min().date()),release_last=str(x.realtime_start.max().date()),late=int((x.realtime_start>x.date+pd.Timedelta(days=lag)).sum()),valid_days=int(aligned.notna().sum()),hash=hashlib.sha256(p.read_bytes()).hexdigest())
    return aligned,meta
def ppi_vintage(folder,idx):
    p=folder/"PPIACO_vintages.csv";x=pd.read_csv(p)
    rows={}
    for r in x.itertuples(index=False):
        obs=dt.date.fromisoformat(r.date);start=dt.date.fromisoformat(r.realtime_start);end=dt.date.fromisoformat(r.realtime_end)
        rows.setdefault(obs,[]).append((max(start,obs+dt.timedelta(days=50)),end,float(r.value)))
    obslist=sorted(rows); daily=[]
    for t in idx.date:
        # Select latest observation whose fixed floor is reached and an interval is valid.
        cand=[]
        for obs in reversed(obslist):
            if obs+dt.timedelta(days=50)>t:continue
            valid=[(a,v) for a,b,v in rows[obs] if a<=t<=b]
            if valid:
                cand.append((obs,max(valid)[1]));break
        daily.append(cand[0][1] if cand and (t-cand[0][0]).days<=140 else np.nan)
    a=pd.Series(daily,index=idx)
    return a,dict(rows=len(x),observations=len(rows),valid_days=int(a.notna().sum()),hash=hashlib.sha256(p.read_bytes()).hexdigest())

def prepare(root,idx,px,mz,ib):
    root=Path(root); folder=root/"data"/"macro"; vintage=root/"research"/"data"/"vintage"
    old=pd.Series(px,index=idx); out={}; meta={"scope":"historical-only","macro":"partial PIT, not certified"}
    p=folder/"NASDAQ100.csv"
    if p.exists():
        ext=read(p); common=idx.intersection(ext.index)
        if (ext.loc[common]<=0).any() or not len(common): raise ValueError("invalid NDX source")
        hybrid=old.copy();hybrid.loc[common]=ext.loc[common]
        delta=(old.loc[common]-ext.loc[common]).abs()
        out["px"]=hybrid.tolist();meta["ndx"]={"matched":len(common),"retained":len(idx)-len(common),"changed":int((delta>.020001).sum()),"source":"FRED NASDAQ100 (Nasdaq)","first":str(common[0].date()),"last":str(common[-1].date()),"sha256":hashlib.sha256(p.read_bytes()).hexdigest()}
    # Missing vintage data stays unknown; no revised fallback for these votes.
    release=mz.copy(); coverage={}
    for key,name,lag in [("claims","ICSA",5),("nfcir","NFCIRISK",5),("stl","STLFSI4",6)]:
        a,m=first(vintage,name,idx,lag,"claims" if key=="claims" else None);release[key]=z(a);coverage[name]=m
    release.loc[idx<pd.Timestamp("2019-10-02"),"sahm"]=np.nan
    n=release.notna().sum(axis=1);ms=((release>1).sum(axis=1)/n).where(n>=5).round(3)
    pp_raw,pm=ppi_vintage(vintage,idx)
    pit=z(pct(pp_raw,252));dx=z(pct(align(read(folder/"Y_DXY.csv"),idx,0),126));oil=z(pct(align(read(folder/"DCOILWTICO.csv"),idx,1),126))
    block=((pd.concat([dx,pit,oil],axis=1)>1.5).sum(axis=1)>=2).astype(int)
    # Unknown is not confirmed safe. Expose coverage, and use explicit diagnostic semantics (unavailable vote omitted).
    out["ms"]=clean(ms);out["ib"]=block.tolist()
    meta["vintage"]={"coverage":coverage,"ppi":pm,"ppi_z_unknown":int(pit.isna().sum()),"macro_unknown":int(ms.isna().sum()),"asof":str(idx[-1].date())}
    out["meta"]=meta
    return out
