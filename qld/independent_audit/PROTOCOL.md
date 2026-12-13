# QLD independent reproduction audit (2026-12-05)

Baseline: 9f0608fbaa6c0b0498694e5c3ddb95f520848b14. Scope: production v2 and pure QLD DCA; no changes to the production engine, signals, UI, or model promotion. Independent audit code lives here; a separate branch and draft PR isolate the work. No parameter optimization.

## Predeclared tests
A. Freeze input SHA-256, date range, completeness and units. Shared input is a control, not independent data validation. Compare independently sourced daily QLD/SGOV/FX/index data, dividends, splits, missing sessions and macro vintages before certification.
B. Python standard-library calculation of the four axes (sample realized vol, semivol, return, weekly RSI), state machine, FIFO lots, USD cash, KRW flows, tax and metrics. Do not import production JS in Python. A JS adapter only extracts frozen inputs and comparator outputs. Macro alarm and inflation veto are shared opaque inputs for this phase; independent construction remains open.
C. Hand-verifiable cases: 10% loss then 100 KRW close contribution, fee-funded tax liquidation, exact threshold, 40-session hold. Excel independent casebook not yet produced.
D. Actual QLD/SGOV: compare common overlap, using raw closes and cash dividends with explicit withholding and split handling; adjusted total-return series alone is diagnostic, not full tax-lot proof. Never stitch missing data silently.
E/F. Same-assumption parity versus baseline: zero action-date differences; daily NAV tolerance max(1 KRW, 1e-8 relative); contribution/tax tolerance 1 KRW; final XIRR/TWR/MDD tolerance 0.001 percentage point. Publish divergences, do not tune to match. Corrected accounting scenario is separate and not expected to match.
G. All macro inputs point-in-time; PPI-only audit does not certify all series.
H. Freeze rules; assess prior selection, PBO/DSR scope, sealed holdout and prospective logs. No tuning on holdout. 
I. Read-only CI; artifacts include input hash, daily ledger and machine-readable differences. No deployment or automatic merge.

## Frozen rule and accounting assumptions
At signal close: downside semivol 20 >30% OR upside >35%; NDX 10-session return strictly below -8% (README says <=, flag); weekly RSI <45; 10/60 sample vol ratio >1.6. At least two axes or new macro share crossing >=0.5 triggers exit, except within 40 trading sessions of reentry, when 3 axes required (macro alone does not bypass lock). Reenter with <=1 axis, price above 20-SMA, vol10 < vol60, inflation block off. Execute on next session close. v2 has no month-turn gate. 
Baseline first selected day uses same-day signal in JS (documented parity exception); independent economic case uses prior session where available. Start in QLD regime, no inherited state. 
Synthetic QLD = cumulative daily 2*QQQ total return - (T-bill+0.005)/252 - 0.0095/252. SGOV proxy earns max(T-bill-.001,0)*(1-.154)/252. Weekly first session contribution (including first selected session) at close, KRW->USD spread 0.1%; buy/sell fee 0.1%. FIFO KRW basis including buy fee, fractional shares, 2.5M deduction, 22% tax, year-end gain harvest; tax next June for baseline parity only. Current statutory settlement-date/legal treatment not certified. Mark gross NAV until payment; terminal net liquidation subtracts pending tax. DCA comparator same assumptions. 
Parity reproduces known negative-cash and beginning-of-day TWR convention separately; corrected scenario grosses up forced liquidation, fails on insolvent tax, uses end-of-day flow TWR and prior-close first signal. Corrected tax payment month is not changed in this first pass.
Run default windows 1999-03-01, 2006-06-20, 2020-06-01, 2021-01-04, 2024-01-02 to last frozen session, 1M KRW/week, plus 2021–23 stress window. These are already-viewed diagnostic periods, not OOS. No certification until independent data and all macro vintages, Excel, full ledger reconciliation and prospective evidence are complete.
