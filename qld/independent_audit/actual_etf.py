"""Phase D: actual ETF market closes and distributions, independent accounting."""
import argparse, bisect, csv, datetime as dt, hashlib, json, math, sys
from pathlib import Path
from independent import load,features,simulate,xirr,week

def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def download(symbol,start,end,out):
    import yfinance as yf
    f=yf.Ticker(symbol).history(start=start.isoformat(),end=(end+dt.timedelta(days=1)).isoformat(),auto_adjust=False,actions=True,raise_errors=True)
    if f.empty: raise ValueError(symbol+" empty")
    result={}
    for idx,row in f.iterrows():
        d=idx.date()
        if d in result: raise ValueError(symbol+" duplicate "+str(d))
        close=float(row["Close"]); adj=float(row["Adj Close"])
        div=float(row.get("Dividends",0))+float(row.get("Capital Gains",0))
        split=float(row.get("Stock Splits",0))
        if not all(math.isfinite(x) for x in (close,adj,div,split)) or min(close,adj)<=0 or min(div,split)<0: raise ValueError(symbol+" bad row "+str(d))
        result[d]=(close,adj,div,split)
    path=out/(symbol+".csv")
    with path.open("w",newline="") as h:
        w=csv.writer(h);w.writerow(["date","close_split_normalized","adj_close","distribution","split"])
        for d,r in sorted(result.items()):w.writerow([d,*r])
    return result,dict(hash=sha(path),n=len(result),start=str(min(result)),end=str(max(result)),distributions=sum(r[2]>0 for r in result.values()),splits=sum(r[3]>0 for r in result.values()),yf_version=yf.__version__)

def check(rows,dates,lo,hi):
    selected=[d for d in dates if lo<=d<=hi]
    missing=[str(d) for d in selected if d not in rows]
    extra=sorted(str(d) for d in rows if lo<=d<=hi and d not in set(selected))
    if missing or extra: raise ValueError(f"calendar mismatch: missing {missing[:10]} extra {extra[:10]}")
    diffs=[];splits=[]
    for prev,d in zip(selected,selected[1:]):
        p,ap,_,_=rows[prev];c,ac,div,split=rows[d]
        # Yahoo dividend adjustment is based on prior close; compare adjusted ratio.
        expected=c/(p-div) if p>div else math.nan
        delta=abs(expected-ac/ap)
        diffs.append((delta,str(d)))
        if split:splits.append([str(d),split,c/p-1])
    diffs.sort(reverse=True)
    return dict(sessions=len(selected),max_adj_ratio_diff=diffs[0][0],top5=diffs[:5],over_10bp=sum(x>.001 for x,_ in diffs),split_days=splits)

def frozen_cross(q,folder,dates):
    def read(name):
        with (folder/name).open() as f:return {dt.date.fromisoformat(r["date"]):float(r["value"]) for r in csv.DictReader(f)}
    result={}
    for name,idx in [("Y_QLD_C.csv",0),("Y_QLD.csv",1)]:
        old=read(name); common=[d for d in dates if d in q and d in old]
        diff=[]
        for a,b in zip(common,common[1:]):
            diff.append((abs(q[b][idx]/q[a][idx]-old[b]/old[a]),str(b)))
        diff.sort(reverse=True)
        result[name]=dict(n=len(common),start=str(common[0]),end=str(common[-1]),max_return_diff=diff[0][0],over_10bp=sum(x>.001 for x,_ in diff),top5=diff[:5])
    return result

def actual(raw,dates,signals,q,sg,start,end,strategy,weekly=1e6,sg_wht=.154):
    a=bisect.bisect_left(dates,start); b=bisect.bisect_right(dates,end)-1
    assert 0<a<b<len(dates)
    fee=.001; deduction=2500000.; taxrate=.22
    book={"QLD":[],"SGOV":[]}; cash=realized=pending=paid=fees=contrib=0.
    distributions={"QLD":0.,"SGOV":0.}; withheld={"QLD":0.,"SGOV":0.}
    held="QLD"; last_entry=None; flows=[]; events=[]; ledger=[]; prev=0.; twr=peak=1.; mdd=0.
    for i in range(a,b+1):
        d=dates[i]; fx=raw["fx"][i]
        market={"QLD":q[d]}
        if sg is not None: market["SGOV"]=sg[d]
        def qty(asset):return sum(x[0] for x in book[asset])
        def price(asset):return market[asset][0]
        def buy(asset,amount):
            nonlocal cash,fees
            if asset not in market:return
            spend=min(cash,amount)
            if spend<=1e-10:return
            shares=spend*(1-fee)/price(asset)
            book[asset].append([shares,spend*fx/shares]);cash-=spend;fees+=spend*fee*fx
        def sell(asset,shares):
            nonlocal cash,realized,fees
            remaining=min(qty(asset),shares)
            while book[asset] and remaining>1e-12:
                lot=book[asset][0]; take=min(lot[0],remaining)
                gross=take*price(asset);net=gross*(1-fee)
                cash+=net;fees+=gross*fee*fx;realized+=net*fx-take*lot[1]
                lot[0]-=take;remaining-=take
                if lot[0]<=1e-12:book[asset].pop(0)
        if i>a and sg is None: cash*=1+max(raw["tb"][i]-.001,0)*(1-.154)/252
        # entitlement belongs to previous close holdings; ex-date credit is an explicit approximation.
        for asset,r in market.items():
            gross=qty(asset)*r[2];wht=.15 if asset=="QLD" else sg_wht
            cash+=gross*(1-wht);distributions[asset]+=gross*fx;withheld[asset]+=gross*wht*fx
        if pending>0 and d.month>=6 and (dates[i-1].month<6 or dates[i-1].year!=d.year):
            due=pending/fx
            for asset in (held,"SGOV" if held=="QLD" else "QLD"):
                if cash<due-1e-10 and asset in market:sell(asset,(due-cash)/(1-fee)/price(asset))
            cash-=due;paid+=pending;pending=0.
        votes,onset,reentry=signals[i-1];action=""
        if strategy:
            if held=="QLD" and (votes>=2 or onset) and (last_entry is None or i-last_entry>=40 or votes>=3):
                sell("QLD",qty("QLD"));held="SGOV";action="exit"
            elif held=="SGOV" and reentry:
                if sg is not None:sell("SGOV",qty("SGOV"))
                held="QLD";last_entry=i;action="reentry"
        if action:events.append([str(d),action])
        flow=weekly if i==a or week(d)!=week(dates[i-1]) else 0
        if flow:
            cash+=flow/(fx*1.001);contrib+=flow;flows.append((d,-flow))
        if held in market:buy(held,cash)
        if i<b and dates[i+1].year!=d.year:
            for asset in market:
                room=deduction-realized
                if room<=0:break
                cumulative=shares=best_gain=best_shares=0.
                for q0,basis in book[asset]:
                    g=price(asset)*fx*(1-fee)-basis
                    if g>0 and cumulative+q0*g>=room:
                        best_shares=shares+(room-cumulative)/g;break
                    cumulative+=q0*g;shares+=q0
                    if cumulative>best_gain:best_gain,best_shares=cumulative,shares
                if best_shares>0:
                    before=cash;sell(asset,best_shares);buy(asset,cash-before)
            pending+=max(realized-deduction,0)*taxrate;realized=0.
        if cash < -1e-7:raise ValueError("negative cash "+str(d))
        nav=(cash+sum(qty(k)*price(k) for k in market))*fx
        if i>a and prev>0:
            twr*=(nav-flow)/prev;peak=max(peak,twr);mdd=min(mdd,twr/peak-1)
        prev=nav
        ledger.append(dict(date=str(d),action=action,held=held,cashUSD=cash,qld_shares=qty("QLD"),sgov_shares=qty("SGOV"),nav=nav,contributed=contrib,paid=paid,pending=pending,twr=twr,realized=realized))
    liq_gain=realized+sum(sh*(price(asset)*fx*(1-fee)-basis) for asset in market for sh,basis in book[asset])
    liq_tax=max(liq_gain-deduction,0)*taxrate+pending
    final=(cash+sum(qty(k)*price(k)*(1-fee) for k in market))*fx-liq_tax
    flows.append((dates[b],final))
    return dict(finalAfter=final,irr=xirr(flows),mddTwr=mdd,twrCagr=twr**(365.25/(dates[b]-dates[a]).days)-1,taxesPaid=paid,liqTax=liq_tax,contributed=contrib,dividends=distributions,withholding=withheld,fees=fees,events=events,ledger=ledger)

def main():
    ap=argparse.ArgumentParser();ap.add_argument("raw");ap.add_argument("frozen");ap.add_argument("out");args=ap.parse_args()
    raw,dates=load(args.raw);synthetic,signals=features(raw,dates)
    out=Path(args.out);out.mkdir(parents=True,exist_ok=True)
    q,qmeta=download("QLD",dt.date(2006,6,21),dates[-1],out)
    s,smeta=download("SGOV",dt.date(2020,5,26),dates[-1],out)
    qend=min(dates[-1],max(q));send=min(qend,max(s))
    report=dict(source="Yahoo Finance fresh download; same-vendor comparison only",input_sha256=sha(Path(args.raw)),qld=qmeta,sgov=smeta,requested_end=str(dates[-1]),qld_end=str(qend),joint_end=str(send),qld_integrity=check(q,dates,max(min(q),dt.date(2006,6,21)),qend),sgov_integrity=check(s,dates,max(min(s),dt.date(2020,5,26)),send),frozen_cross=frozen_cross(q,Path(args.frozen)/"qld/data/macro",dates),windows=[])
    windows=[("2006-06-21",qend,False,1000000),("2020-06-01",send,True,1000000),("2021-01-04",send,True,1000000),("2024-01-02",send,True,1000000),("2021-01-04",min(send,dt.date(2023,12,29)),True,1000000),("2020-06-01",send,True,500000)]
    for k,(start,end,joint,w) in enumerate(windows):
        start=dt.date.fromisoformat(start); row=dict(start=str(start),end=str(end),weekly=w,cases={})
        for mode in (["S","Q","QS","QS0"] if joint else ["S","Q"]):
            results={}
            for strat in (True,False):
                label="v2" if strat else "dca"
                r=simulate(raw,dates,synthetic,signals,start,end,strategy=strat,corrected=True,weekly=w) if mode=="S" else actual(raw,dates,signals,q,s if mode.startswith("QS") else None,start,end,strat,w,0 if mode=="QS0" else .154)
                results[label]={x:y for x,y in r.items() if x not in ("ledger","events")}
                results[label]["event_count"]=len(r["events"])
                if mode=="S":expected=r["events"] if strat else []
                elif strat:
                    ref=simulate(raw,dates,synthetic,signals,start,end,strategy=True,corrected=True,weekly=w)
                    if r["events"]!=ref["events"]:raise ValueError("signal divergence "+mode)
                with (out/f"ledger_{k}_{mode}_{label}.csv").open("w",newline="") as f:
                    cw=csv.DictWriter(f,fieldnames=list(r["ledger"][0]));cw.writeheader();cw.writerows(r["ledger"])
            results["edge_pp"]=(results["v2"]["irr"]-results["dca"]["irr"])*100
            row["cases"][mode]=results
        row["sign_reversal"]=[m for m,r in row["cases"].items() if r["edge_pp"]*row["cases"]["S"]["edge_pp"]<0]
        report["windows"].append(row)
    (out/"actual_report.json").write_text(json.dumps(report,indent=2,allow_nan=False))
    print("ACTUAL_REPORT="+json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
