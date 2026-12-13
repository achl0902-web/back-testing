"""A2 source sensitivity and H local selection-bias diagnostics."""
import argparse, datetime as dt, hashlib, itertools, json, math, bisect
from pathlib import Path
import numpy as np
import pandas as pd
from independent import load,features,simulate
from pit_audit import read,clean

def eventdiff(a,b):
    a=set(map(tuple,a));b=set(map(tuple,b))
    return dict(removed=sorted(a-b),added=sorted(b-a),n=len(a^b))
def metrics(r,dca):
    return dict(irr=r["irr"],mdd=r["mddTwr"],final=r["finalAfter"],edge_pp=(r["irr"]-dca["irr"])*100,events=len(r["events"]))
def source_audit(raw,dates,ext,combined,out):
    idx=pd.DatetimeIndex(dates);old=pd.Series(raw["px"],index=idx);new=read(ext)
    common=idx.intersection(new.index);missing=idx.difference(new.index);extra=new.index.difference(idx)
    a=old.loc[common];b=new.loc[common];diff=(a-b).abs();rr=(a.pct_change()-b.pct_change()).abs()
    consecutive=np.diff(idx.get_indexer(common))==1
    # Extra external dates between paired sessions also invalidate one-session comparison.
    consecutive &= np.diff(new.index.get_indexer(common))==1
    strict=rr.iloc[1:][consecutive]
    hybrid=old.copy();hybrid.loc[common]=b
    audit=pd.DataFrame(dict(frozen=old,fred=new,hybrid=hybrid));audit["absolute_diff"]=(audit.frozen-audit.fred).abs()
    audit.to_csv(out/"ndx_reconciliation.csv",index_label="date")
    yearly=[]
    for y,g in diff.groupby(diff.index.year):
        r=rr.loc[g.index];yearly.append(dict(year=int(y),n=len(g),close_diff_gt_002=int((g>.020001).sum()),paired_return_gt_10bp=int((r>.001).sum()),max_abs=float(g.max())))
    report=dict(hash=hashlib.sha256(ext.read_bytes()).hexdigest(),matched=len(common),missing=[str(d.date()) for d in missing],extra=[str(d.date()) for d in extra],max_abs=float(diff.max()),gt_002=int((diff>.020001).sum()),paired_return_gt_10bp=int((rr>.001).sum()),strict_consecutive_return_gt_10bp=int((strict>.001).sum()),strict_pairs=len(strict),top10=[dict(date=str(d.date()),original=float(a[d]),fred=float(b[d]),abs=float(v)) for d,v in diff.nlargest(10).items()],yearly=yearly,modes={})
    variants={"ORIGINAL":raw,"COMBINED":combined}
    windows=[("1999-03-01",dates[-1]),("2006-06-21",dates[-1]),("2020-06-01",dates[-1]),("2021-01-04",dates[-1]),("2024-01-02",dates[-1]),("2021-01-04",dt.date(2023,12,29)),("2006-06-21",dt.date(2010,12,31))]
    for mode,r in variants.items():
        repl=dict(r,px=hybrid.tolist());price,sig=features(r,dates);p2,s2=features(repl,dates)
        assert price==p2
        item=dict(votes_diff=sum(x[0]!=y[0] for x,y in zip(sig,s2)),reentry_diff=sum(x[2]!=y[2] for x,y in zip(sig,s2)),windows=[])
        for start,end in windows:
            start=dt.date.fromisoformat(start)
            kw=dict(corrected=True,weekly=500000)
            dca=simulate(r,dates,price,sig,start,end,strategy=False,**kw)
            v=simulate(r,dates,price,sig,start,end,**kw);w=simulate(repl,dates,p2,s2,start,end,**kw)
            item["windows"].append(dict(start=str(start),end=str(end),original=metrics(v,dca),hybrid=metrics(w,dca),difference=eventdiff(v["events"],w["events"])))
        report["modes"][mode]=item
    return report,dict(combined,px=hybrid.tolist())

def components(raw,dates):
    p=np.asarray(raw["px"],float);ret=np.r_[0,p[1:]/p[:-1]-1];series=pd.Series(ret)
    dn=np.sqrt(pd.Series(np.minimum(ret,0)**2).rolling(20).mean().to_numpy()*504)
    up=np.sqrt(pd.Series(np.maximum(ret,0)**2).rolling(20).mean().to_numpy()*504)
    v10=series.rolling(10).std().to_numpy()*np.sqrt(252);v60=series.rolling(60).std().to_numpy()*np.sqrt(252)
    crash=pd.Series(p).pct_change(10).to_numpy();ma=pd.Series(p).rolling(20).mean().to_numpy()
    rsi=np.full(len(p),np.nan);prior=None;u=d=0.;count=0;current=np.nan
    from independent import week
    for i,date in enumerate(dates):
        if (i+1<len(p) and week(date)!=week(dates[i+1])) or (i==len(p)-1 and raw.get("weekDone",True)):
            if prior is not None:
                delta=p[i]-prior;gain=max(delta,0);loss=max(-delta,0)
                if count==0:u,d=gain,loss
                else:u=(13*u+gain)/14;d=(13*d+loss)/14
                count+=1
                if count>=14:current=100 if d==0 else 100-100/(1+u/d)
            prior=p[i]
        rsi[i]=current
    macro=np.array([np.nan if x is None else x for x in raw["ms"]]);onset=(macro>=.5)&np.r_[False,~(macro[:-1]>=.5)]
    return p,dn,up,v10,v60,crash,ma,rsi,onset,np.array(raw["ib"],bool)

def config_signal(c,config,technical=False):
    p,dn,up,v10,v60,crash,ma,rsi,onset,ib=c
    a,b,d,e=config
    votes=((dn>a)|(up>.35)).astype(int)+(crash<b)+(rsi<d)+(v10>e*v60)
    votes[:61]=0
    ok=(votes<=1)&(p>ma)&(v10<v60)&(~ib if not technical else True);ok[:61]=False
    return votes,onset if not technical else np.zeros(len(p),bool),ok

def regime(sig,dates,start,ma200=None):
    votes,onset,ok=sig;held=True;last=-10**9;path=[];events=[]
    for i in range(start,len(dates)):
        j=i-1
        old=held
        if ma200 is not None:held=bool(ma200[j])
        elif held and (votes[j]>=2 or onset[j]) and (i-last>=40 or votes[j]>=3):held=False
        elif not held and ok[j]:held=True;last=i
        if old!=held:events.append([str(dates[i]),"reentry" if held else "exit"])
        path.append(held)
    return np.array(path,bool),events
def gross(path,qr,cr):
    # First day's initial state chosen at close; return begins on next day.
    factors=np.ones(len(path));factors[1:]=np.where(path[:-1],qr[1:],cr[1:])
    factors[1:]*=np.where(path[1:]!=path[:-1],.999**2,1.)
    return np.log(factors)
def draw(log):
    nav=np.exp(np.cumsum(log));return float(np.min(nav/np.maximum.accumulate(nav)-1))
def h_audit(raw,dates,mode):
    start=bisect.bisect_left(dates,dt.date(1999,3,1));dd=np.array(dates[start:],dtype="datetime64[D]")
    qr=1+2*np.array(raw["rq"][start:])-(np.array(raw["tb"][start:])+.0145)/252
    cr=1+np.maximum(np.array(raw["tb"][start:])-.001,0)*(1-.154)/252
    base=np.log(qr);base[0]=0.
    cfgs=list(itertools.product([.25,.30,.35],[-.06,-.08,-.10],[40,45,50],[1.4,1.6,1.8]));champ=(.30,-.08,45,1.6);ci=cfgs.index(champ)
    c=components(raw,dates); logs=[];events=[]
    for cfg in cfgs:
        path,ev=regime(config_signal(c,cfg),dates,start);logs.append(gross(path,qr,cr));events.append(ev)
    L=np.array(logs);X=L-base
    price,signals=features(raw,dates)
    ref=simulate(raw,dates,price,signals,dates[start],dates[-1],corrected=True,weekly=500000)
    if ref["events"]!=events[ci]:raise ValueError(mode+" independent gross/economic events differ")
    blocks=np.array_split(np.arange(1,len(dd)),8)
    scores=np.array([X[:,b].mean(axis=1)*252 for b in blocks]).T
    rank=[];test=[];train=[];chosen=[]
    for tr in itertools.combinations(range(8),4):
        te=[i for i in range(8) if i not in tr]
        ai=np.concatenate([blocks[i] for i in tr]);bi=np.concatenate([blocks[i] for i in te])
        a=X[:,ai].mean(axis=1)*252;b=X[:,bi].mean(axis=1)*252
        winner=int(np.argmax(a));r=(np.sum(b<b[winner]-1e-12)+.5*np.sum(np.abs(b-b[winner])<=1e-12))/len(cfgs)
        rank.append(float(r));train.append(float(a[winner]));test.append(float(b[winner]));chosen.append(winner)
    overall=X[:,1:].mean(axis=1)*252;champedge=float(overall[ci]);total=float(X[ci].sum())
    neighbors=[]
    for i,cfg in enumerate(cfgs):
        if sum(a!=b for a,b in zip(cfg,champ))==1:neighbors.append(dict(config=cfg,edge=float(overall[i]),delta=float(overall[i]-champedge),mdd=draw(L[i])))
    periods=[("1999-03-01","2003-12-31"),("2006-06-01","2010-12-31"),("2020-01-01","2023-12-31")]
    omit=[]
    for a,b in periods:
        mask=(dd>=np.datetime64(a))&(dd<=np.datetime64(b));left=~mask;left[0]=False
        omit.append(dict(period=[a,b],log_contribution=float(X[ci,mask].sum()),share_of_net=float(X[ci,mask].sum()/total) if total else None,remaining_ann_log_edge=float(X[ci,left].mean()*252)))
    years=[]
    for y in range(1999,2027):
        mask=(dd>=np.datetime64(f"{y}-01-01"))&(dd<np.datetime64(f"{y+1}-01-01"))
        years.append(dict(year=y,log_edge=float(X[ci,mask].sum())))
    walk=[]
    for tr_end,te_end in [("2010-12-31","2019-12-31"),("2019-12-31","2026-12-04")]:
        tr=dd<=np.datetime64(tr_end);tr[0]=False;te=(dd>np.datetime64(tr_end))&(dd<=np.datetime64(te_end))
        a=X[:,tr].mean(axis=1)*252;b=X[:,te].mean(axis=1)*252;win=int(np.argmax(a))
        walk.append(dict(train_end=tr_end,test_end=te_end,selected=cfgs[win],train_edge=float(a[win]),test_edge=float(b[win]),champ_test_edge=float(b[ci])))
    ma=pd.Series(c[0]).rolling(200).mean().to_numpy();p,ev=regime(config_signal(c,champ),dates,start,ma200=c[0]>ma)
    simple=gross(p,qr,cr);p,ev=regime(config_signal(c,champ,True),dates,start);tech=gross(p,qr,cr)
    return dict(n=len(dd),family=len(cfgs),champion=champ,champion_edge=champedge,champion_mdd=draw(L[ci]),dca_mdd=draw(base),champion_rank_percentile=float((np.sum(overall<champedge-1e-12)+.5*np.sum(np.abs(overall-champedge)<=1e-12))/len(cfgs)),fraction_positive=float(np.mean(overall>0)),median_edge=float(np.median(overall)),min_edge=float(overall.min()),max_edge=float(overall.max()),neighbors=neighbors,pbo=float(np.mean(np.array(rank)<.5)),folds=len(rank),median_train=float(np.median(train)),median_test=float(np.median(test)),distinct_winners=len(set(chosen)),blocks=[dict(start=str(dd[b[0]]),end=str(dd[b[-1]]),champion_edge=float(scores[ci,i])) for i,b in enumerate(blocks)],omit=omit,years=years,walk=walk,simple200=dict(edge=float((simple-base)[1:].mean()*252),mdd=draw(simple)),technical_only=dict(edge=float((tech-base)[1:].mean()*252),mdd=draw(tech)),champion_events=len(events[ci]))

def main():
    ap=argparse.ArgumentParser();ap.add_argument("raw");ap.add_argument("pit");ap.add_argument("out");args=ap.parse_args()
    raw,dates=load(args.raw);pit=Path(args.pit);out=Path(args.out);out.mkdir(parents=True,exist_ok=True)
    table=pd.read_csv(pit/"daily_signal_comparison.csv",parse_dates=["date"]);assert list(table.date.dt.date)==dates
    combined=dict(raw,ms=clean(table.COMBINED_ms),ib=table.COMBINED_ib.astype(int).tolist())
    source,hybrid=source_audit(raw,dates,pit/"NASDAQ100_external.csv",combined,out)
    report=dict(source=source,overfit={"original":h_audit(raw,dates,"original"),"combined_hybrid":h_audit(hybrid,dates,"combined_hybrid")},limitations=["all periods previously viewed; sealed 1950-59 untouched","PBO local 81-family not global historical search","gross USD log excess before capital gains tax, not XIRR","COMBINED partial PIT, hybrid retains unmatched NDX dates","no strategy changes"])
    (out/"phase_ah_report.json").write_text(json.dumps(report,indent=2,allow_nan=False));print("AH_REPORT="+json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
