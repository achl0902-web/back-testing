"""Independent accounting and rule calculation; no production imports."""
import argparse, bisect, csv, datetime as dt, hashlib, json, math, statistics
from pathlib import Path
NAN=float("nan")
def week(d): return d+dt.timedelta(days=(4-d.weekday())%7)
def load(path):
    raw=json.loads(Path(path).read_text())
    day=dt.date(1970,1,1)+dt.timedelta(days=raw["d0"])
    dates=[day]
    for delta in raw["dd"]: dates.append(dates[-1]+dt.timedelta(days=delta))
    n=len(dates)
    assert all(a<b for a,b in zip(dates,dates[1:])), "nonmonotonic dates"
    for k in ("px","rq","tb","fx","ms","ib"):
        assert len(raw[k])==n,k
    assert all(math.isfinite(x) and x>0 for k in ("px","fx") for x in raw[k])
    assert all(math.isfinite(x) for k in ("rq","tb") for x in raw[k])
    return raw,dates

def features(raw,dates):
    p=raw["px"]; n=len(p); ret=[0]+[b/a-1 for a,b in zip(p,p[1:])]
    price=[1.0]; rsi=NAN; prior=None; up=down=0.; count=0
    rows=[]
    for i,d in enumerate(dates):
        if i:
            step=1+2*raw["rq"][i]-(raw["tb"][i]+.005+.0095)/252
            if step<=0: raise ValueError("synthetic ETF insolvency")
            price.append(price[-1]*step)
        complete=(i+1<n and week(d)!=week(dates[i+1])) or (i+1==n and raw.get("weekDone",True))
        if complete:
            if prior is not None:
                change=p[i]-prior; a=max(change,0); b=max(-change,0)
                if count==0: up,down=a,b
                else: up=(13*up+a)/14; down=(13*down+b)/14
                count+=1
                if count>=14: rsi=100 if down==0 else 100-100/(1+up/down)
            prior=p[i]
        axes=[False]*4; ok=False
        if i>=61:
            win=ret[i-19:i+1]
            v10=statistics.stdev(ret[i-9:i+1])*math.sqrt(252)
            v60=statistics.stdev(ret[i-59:i+1])*math.sqrt(252)
            downside=math.sqrt(sum(x*x for x in win if x<0)*252/20)*math.sqrt(2)
            upside=math.sqrt(sum(x*x for x in win if x>0)*252/20)*math.sqrt(2)
            axes=[downside>.30 or upside>.35,p[i]/p[i-10]-1<-.08,rsi<45,v60>0 and v10/v60>1.6]
            ok=sum(axes)<=1 and p[i]>statistics.mean(p[i-19:i+1]) and v10<v60 and not raw["ib"][i]
        macro=raw["ms"][i]; prev=raw["ms"][i-1] if i else None
        onset=i>0 and macro is not None and macro>=.5 and (prev is None or prev<.5)
        rows.append((sum(axes),onset,ok))
    return price,rows

def xirr(flows):
    if not flows or not any(v<0 for _,v in flows) or not any(v>0 for _,v in flows): return None
    days=[(d-flows[0][0]).days/365.25 for d,_ in flows]
    def npv(rate): return sum(v/(1+rate)**t for t,(_,v) in zip(days,flows))
    lo,hi=-.99,3.
    while npv(hi)>0 and hi<1e6: hi=hi*2+1
    if npv(lo)<0 or npv(hi)>0: return None
    for _ in range(100):
        mid=(lo+hi)/2
        if npv(mid)>0: lo=mid
        else: hi=mid
    return (lo+hi)/2

def simulate(raw,dates,price,signals,start,end, strategy=True,corrected=False,weekly=1e6,initial=0):
    a=bisect.bisect_left(dates,start); b=bisect.bisect_right(dates,end)-1
    assert 0<=a<b<len(dates)
    fee=.001; deduction=2500000.; rate=.22
    lots=[]; cash=realized=pending=paid=contributed=0.; invested=True; last_entry=None
    prev_nav=0.; twr=1.; peak=1.; mdd=0.; flows=[]; ledger=[]; events=[]
    for i in range(a,b+1):
        d=dates[i]; fx=raw["fx"][i]; px=price[i]
        def qty(): return sum(q for q,_ in lots)
        def buy(amount):
            nonlocal cash
            spend=min(amount,cash)
            if spend>0:
                shares=spend*(1-fee)/px
                lots.append([shares,spend*fx/shares]); cash-=spend
        def sell(shares):
            nonlocal cash,realized
            remaining=min(shares,qty())
            while lots and remaining>1e-12:
                q,cost=lots[0]; take=min(q,remaining)
                proceeds=take*px*(1-fee); cash+=proceeds
                realized+=proceeds*fx-take*cost
                lots[0][0]-=take; remaining-=take
                if lots[0][0]<=1e-12: lots.pop(0)
        if i>a: cash*=1+max(raw["tb"][i]-.001,0)*(1-.154)/252
        if pending>0 and d.month>=6 and (i==a or dates[i-1].month<6 or dates[i-1].year!=d.year):
            due=pending/fx
            if cash<due:
                gross=(due-cash)/(1-fee) if corrected else due-cash+1e-9
                sell(gross/px)
            cash-=due; paid+=pending; pending=0.
            if corrected and cash < -1e-7: raise ValueError("insolvent tax payment")
        j=max(0,i-1) if corrected else (i-1 if i>a else a)
        votes,onset,reentry=signals[j]; action=""
        if strategy:
            if invested and (votes>=2 or onset) and (last_entry is None or i-last_entry>=40 or votes>=3):
                sell(qty()); invested=False; action="exit"
            elif not invested and reentry:
                buy(cash); invested=True; last_entry=i; action="reentry"
        if action: events.append([d.isoformat(),action])
        flow=(initial if i==a else 0)+(weekly if i==a or week(d)!=week(dates[i-1]) else 0)
        if flow:
            usd=flow/(fx*1.001); cash+=usd; contributed+=flow; flows.append((d,-flow))
            if invested: buy(usd)
        if i<b and dates[i+1].year!=d.year:
            room=deduction-realized
            if room>0:
                # Search piecewise-linear cumulative FIFO gain for first deduction crossing,
                # otherwise choose the maximum positive attainable cumulative gain.
                cumulative=shares=best_gain=best_shares=0.
                for q,cost in lots:
                    per=px*fx*(1-fee)-cost
                    if per>0 and cumulative+q*per>=room:
                        best_shares=shares+(room-cumulative)/per; break
                    cumulative+=q*per; shares+=q
                    if cumulative>best_gain: best_gain,best_shares=cumulative,shares
                if best_shares>0:
                    before=cash; sell(best_shares); buy(cash-before)
            pending+=max(realized-deduction,0)*rate; realized=0.
        nav=(qty()*px+cash)*fx
        if i>a and prev_nav>0:
            factor=(nav-flow)/prev_nav if corrected else nav/(prev_nav+flow)
            twr*=factor; peak=max(peak,twr); mdd=min(mdd,twr/peak-1)
        prev_nav=nav
        ledger.append(dict(date=d.isoformat(),action=action,regime="in" if invested else "out",shares=qty(),cashUSD=cash,nav=nav,contributed=contributed,twr=twr,paid=paid,pending=pending))
    liq_tax=max(realized+sum(q*(px*fx*(1-fee)-basis) for q,basis in lots)-deduction,0)*rate+pending
    final=(qty()*px*(1-fee)+cash)*fx-liq_tax
    flows.append((dates[b],final))
    years=(dates[b]-dates[a]).days/365.25
    return dict(finalAfter=final,finalPre=nav,irr=xirr(flows),twrCagr=twr**(1/years)-1,mddTwr=mdd,taxesPaid=paid,liqTax=liq_tax,contributed=contributed,events=events,ledger=ledger)

def main():
    ap=argparse.ArgumentParser(); ap.add_argument("raw"); ap.add_argument("baseline"); ap.add_argument("output"); args=ap.parse_args()
    raw,dates=load(args.raw); price,signals=features(raw,dates)
    base=json.loads(Path(args.baseline).read_text()); out=Path(args.output); out.mkdir(parents=True,exist_ok=True)
    report={"input_sha256":hashlib.sha256(Path(args.raw).read_bytes()).hexdigest(),"range":[str(dates[0]),str(dates[-1])],"n":len(dates),"macro_inputs":"shared; not PIT certified","windows":[]}
    for k,case in enumerate(base):
        start,end=map(dt.date.fromisoformat,[case["start"],case["end"]])
        kw=dict(strategy=case["strategy"],weekly=case["weekly"],initial=case["initial"])
        parity=simulate(raw,dates,price,signals,start,end,**kw)
        try: corrected=simulate(raw,dates,price,signals,start,end,corrected=True,**kw)
        except ValueError as exc: corrected={"error":str(exc)}
        metrics={}
        for key in ("finalAfter","finalPre","irr","twrCagr","mddTwr","taxesPaid","liqTax","contributed"):
            v=parity[key]; ref=case[key]; delta=None if v is None or ref is None else v-ref
            tol=.00001 if key in ("irr","twrCagr","mddTwr") else 1.
            metrics[key]={"python":v,"js":ref,"delta":delta,"pass":delta is not None and abs(delta)<=tol}
        navdiff=[abs(r["nav"]-v) for r,v in zip(parity["ledger"],case["vals"])]
        twrdiff=[abs(r["twr"]-v) for r,v in zip(parity["ledger"],case["twr"])]
        navfail=[r["date"] for r,v in zip(parity["ledger"],case["vals"]) if abs(r["nav"]-v)>max(1,abs(v)*1e-8)]
        row=dict(start=str(start),end=str(end),strategy=kw["strategy"],metrics=metrics,events_match=parity["events"]==case["events"],event_count=len(parity["events"]),max_nav_diff=max(navdiff),max_twr_index_diff=max(twrdiff),nav_fail_count=len(navfail),first_nav_fail=navfail[:5],negative_cash_days=sum(r["cashUSD"]<-.000001 for r in parity["ledger"]),corrected={x:y for x,y in corrected.items() if x not in ("ledger","events")})
        row["pass"]=all(v["pass"] for v in metrics.values()) and row["events_match"] and not navfail and len(parity["ledger"])==len(case["vals"])
        report["windows"].append(row)
        with (out/f"ledger_{k}.csv").open("w",newline="") as f:
            w=csv.DictWriter(f,fieldnames=list(parity["ledger"][0])+["js_nav","js_twr"]);w.writeheader()
            for r,v,t in zip(parity["ledger"],case["vals"],case["twr"]):w.writerow(dict(r,js_nav=v,js_twr=t))
    report["all_parity_pass"]=all(r["pass"] for r in report["windows"])
    (out/"report.json").write_text(json.dumps(report,indent=2,allow_nan=False))
    print(json.dumps(report,indent=2,allow_nan=False))
    if not report["all_parity_pass"]: raise SystemExit(1)
if __name__=="__main__": main()
