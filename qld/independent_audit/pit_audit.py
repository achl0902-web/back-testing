"""Independent reconstruction and point-in-time sensitivity, not full vintage certification."""
import argparse, datetime as dt, json, math, hashlib, urllib.request, time
from pathlib import Path
import numpy as np
import pandas as pd
from independent import load,features,simulate

LAG=dict(baa=1,baa3m=1,dflt=1,curve=1,cut=1,stl=6,nfcir=5,ted=1,vterm=1,claims=5,sahm=36,dxy=1,small=1,cugold=1)
MARKET={"dxy","small","cugold"}
def read(p):
    x=pd.read_csv(p); s=pd.Series(pd.to_numeric(x.iloc[:,1],errors="coerce").values,index=pd.to_datetime(x.iloc[:,0])).dropna().sort_index()
    assert not s.index.has_duplicates,str(p)
    return s
def align(s,idx,lag=0,stale=90):
    if not len(s):return pd.Series(np.nan,index=idx)
    s=s.copy();s.index=s.index+pd.Timedelta(days=lag)
    s=s[~s.index.duplicated(keep="last")].sort_index()
    a=s.reindex(idx.union(s.index)).ffill().reindex(idx)
    a[idx>s.index.max()+pd.Timedelta(days=stale)]=np.nan
    return a
def z(a):
    r=a.rolling(756,min_periods=252)
    return ((a-r.mean())/r.std()).clip(-4,4)
def pct(a,k):return a/a.shift(k)-1
def raw_votes(folder):
    f=lambda n:read(folder/(n+".csv"))
    baa,aaa,curve,dff=f("BAA10Y"),f("AAA10Y"),f("T10Y3M"),f("DFF")
    ic=f("ICSA").rolling(4).mean();vix,vxv=f("VIXCLS"),f("VXVCLS")
    rs=(f("Y_RUT")/f("Y_SPX")).dropna();cg=(f("Y_COPPER")/f("Y_GOLD")).dropna()
    return dict(baa=baa,baa3m=baa-baa.shift(63),dflt=(baa-aaa).dropna(),curve=curve-curve.shift(63),cut=-(dff-dff.shift(126)),stl=f("STLFSI4"),nfcir=f("NFCIRISK"),ted=f("TEDRATE"),vterm=(vix/vxv.reindex(vix.index)).dropna(),claims=pct(ic,52),sahm=f("SAHMREALTIME"),dxy=pct(f("Y_DXY"),126),small=-pct(rs,126),cugold=-pct(cg,126))
def share(Z):
    n=Z.notna().sum(axis=1)
    return ((Z>1).sum(axis=1)/n).where(n>=5).round(3)
def clean(a):return [None if pd.isna(x) else float(x) for x in a]
def countdiff(a,b):
    a=pd.Series(a);b=pd.Series(b)
    m=(a.notna()!=b.notna())|((a-b).abs()>1e-8)
    return int(m.sum())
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
    latest=read(folder.parent.parent.parent/"data"/"macro"/(n+".csv")) if False else None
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
def cross_fred(out,dates,raw):
    results={}
    for name,k in [("NASDAQ100","px"),("DEXKOUS","fx"),("DGS3MO","tb")]:
        try:
            url=f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={name}&cosd={dates[0]}&coed={dates[-1]}"
            request=urllib.request.Request(url,headers={"User-Agent":"QLD-research-audit/1.0"})
            with urllib.request.urlopen(request,timeout=25) as response: b=response.read()
            p=out/(name+"_external.csv");p.write_bytes(b)
            x=read(p); idx=pd.DatetimeIndex(dates); orig=pd.Series(raw[k],index=idx); matched=orig.index.intersection(x.index)
            a=orig.loc[matched];q=x.loc[matched]/(100 if k=="tb" else 1)
            diff=(a-q).abs(); rel=(diff/q.abs().replace(0,np.nan)); ret=(a.pct_change()-q.pct_change()).abs().dropna()
            results[name]=dict(n=len(matched),missing=len(orig)-len(matched),extra=len(x.index.difference(idx)),start=str(matched.min().date()),end=str(matched.max().date()),max_abs=float(diff.max()),median_abs=float(diff.median()),p95_abs=float(diff.quantile(.95)),median_relative=float(rel.median()),p95_relative=float(rel.quantile(.95)),return_diff_over_10bp=int((ret>.001).sum()),over_0_02_points=int((diff>.020001).sum()) if k=="px" else None,hash=hashlib.sha256(b).hexdigest(),source=url)
        except Exception as e:results[name]={"error":str(e),"status":"not verified"}
    return results

def main():
    ap=argparse.ArgumentParser();ap.add_argument("raw");ap.add_argument("frozen");ap.add_argument("out");args=ap.parse_args()
    raw,dates=load(args.raw);idx=pd.DatetimeIndex(dates);root=Path(args.frozen)/"qld";folder=root/"data"/"macro";vintage=root/"research"/"data"/"vintage";out=Path(args.out);out.mkdir(parents=True,exist_ok=True)
    rv=raw_votes(folder)
    Z=pd.DataFrame({k:z(align(s.dropna(),idx,LAG[k])) for k,s in rv.items()})
    base=share(Z)
    release=Z.copy();meta={}
    for key,name in [("claims","ICSA"),("nfcir","NFCIRISK"),("stl","STLFSI4")]:
        a,m=first(vintage,name,idx,LAG[key],"claims" if key=="claims" else None);release[key]=z(a);meta[name]=m
    release.loc[idx<pd.Timestamp("2019-10-02"),"sahm"]=np.nan
    # Mask Sahm before publication and add a conservative 24-day lag after it in a separate lag test.
    late=share(pd.DataFrame({k:z(align(s.dropna(),idx,LAG[k]+(0 if k in MARKET else 5))) for k,s in rv.items()}))
    inflation=lambda a,b,c:((pd.concat([a,b,c],axis=1)>1.5).sum(axis=1)>=2).astype(int)
    dx=z(pct(align(read(folder/"Y_DXY.csv"),idx,0),126))
    oil0=align(read(folder/"DCOILWTICO.csv"),idx,1);oil=z(pct(oil0,126))
    pp=z(pct(align(read(folder/"PPIACO.csv"),idx,50),252))
    pp_raw,ppm=ppi_vintage(vintage,idx);pit=z(pct(pp_raw,252))
    ib=inflation(dx,pp,oil);ibpit=inflation(dx,pit,oil);iblag=inflation(dx,pp,z(pct(align(read(folder/"DCOILWTICO.csv"),idx,6),126)))
    # Missing PPI cannot be counted as a confirmed negative. Report unknown days explicitly.
    unknown=pit.isna() & pp.notna()
    series={"ORIGINAL":(raw["ms"],raw["ib"]),"REBUILT":(clean(base),ib.tolist()),"RELEASE":(clean(share(release)),ib.tolist()),"PPI":(raw["ms"],ibpit.tolist()),"COMBINED":(clean(share(release)),ibpit.tolist()),"LAG":(clean(late),iblag.tolist()),"NO_MACRO":([None]*len(idx),raw["ib"])}
    report=dict(n=len(idx),input_hash=hashlib.sha256(Path(args.raw).read_bytes()).hexdigest(),coverage=meta,ppi=ppm,ppi_z_valid=int(pit.notna().sum()),ppi_unknown_vs_revised=int(unknown.sum()),baseline_rebuild_ms_diff=countdiff(base,raw["ms"]),baseline_rebuild_ib_diff=countdiff(ib,raw["ib"]),retro_before_launch={k:int((Z[k].notna() & (idx<pd.Timestamp(day))).sum()) for k,day in [("stl","2022-11-10"),("nfcir","2011-04-13"),("sahm","2019-10-02")]},variants={},windows=[])
    for mode,(ms,iv) in series.items():
        orig=pd.Series(raw["ms"],dtype=float);m=pd.Series(ms,dtype=float);iv0=np.array(raw["ib"]);v=np.array(iv)
        diff=(orig>=.5)!=(m>=.5);di=iv0!=v
        report["variants"][mode]=dict(share_days_diff=countdiff(orig,m),macro_threshold_days_diff=int(diff.sum()),inflation_days_diff=int(di.sum()),macro_unknown_days=int(m.isna().sum()),first_macro_diff=str(idx[np.flatnonzero(diff)[0]].date()) if diff.any() else None,first_inflation_diff=str(idx[np.flatnonzero(di)[0]].date()) if di.any() else None)
    table=pd.DataFrame(index=idx)
    for mode,(ms,iv) in series.items():table[mode+"_ms"]=ms;table[mode+"_ib"]=iv
    table.to_csv(out/"daily_signal_comparison.csv",index_label="date")
    windows=[("1999-03-01",dates[-1]),("2006-06-21",dates[-1]),("2020-06-01",dates[-1]),("2021-01-04",dates[-1]),("2024-01-02",dates[-1]),("2021-01-04",dt.date(2023,12,29)),("2006-06-21",dt.date(2010,12,31))]
    sigs={}
    for mode,(ms,iv) in series.items():
        changed=dict(raw,ms=ms,ib=iv);price,sig=features(changed,dates);sigs[mode]=(changed,price,sig)
    for start,end in windows:
        start=dt.date.fromisoformat(start);cases={}
        _,p,s=sigs["ORIGINAL"];dca=simulate(raw,dates,p,s,start,end,strategy=False,corrected=True,weekly=500000)
        original_events=None
        for mode,(rr,p,s) in sigs.items():
            r=simulate(rr,dates,p,s,start,end,corrected=True,weekly=500000)
            ev=set(map(tuple,r["events"]))
            if original_events is None:original_events=ev
            cases[mode]=dict(irr=r["irr"],mdd=r["mddTwr"],final=r["finalAfter"],edge_pp=(r["irr"]-dca["irr"])*100,event_count=len(ev),removed=sorted(original_events-ev),added=sorted(ev-original_events))
        report["windows"].append(dict(start=str(start),end=str(end),dca_irr=dca["irr"],cases=cases))
    report["external"]=cross_fred(out,dates,raw)
    report["limitations"]=["first release is not complete historical revision timeline","pre-launch masking and incomplete coverage change denominator","missing PPI not affirmative non-overheat","other inputs revised or lag proxies","external FRED delivery not independent underlying Nasdaq source; FX fixing differs","not OOS"]
    (out/"pit_report.json").write_text(json.dumps(report,indent=2,allow_nan=False));print("PIT_REPORT="+json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
