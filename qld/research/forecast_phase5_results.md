# Phase 5 results — 2026-12-05
Run: https://github.com/achl0902-web/back-testing/actions/runs/47452262370
Pinned research commit 080589e8e0b7e1c08058483168c1cdf6053f0522, production baseline c53ccdcd8d0e0cf92a0039c29f1ff7b868a769c0. Protocol in forecast_phase5_protocol.md. No tuning or model promotion.
## Gate forecasts (exploratory, out regime and gate currently false)
| Gate | n / exit spells | base RPS skill vs B1 | M3 skill | base median MAE (sessions) | B1 MAE |
|---|---:|---:|---:|---:|---:|
| votes | 161 / 13 | 30.64% | 29.55% | 11.22 | 19.60 |
| ma20 | 224 / 18 | 7.56% | 8.46% | 5.04 | 5.51 |
| calm | 234 / 17 | 24.23% | 15.03% | 5.24 | 7.07 |
Inflation: 34 excluded before minimum 30 matured historical cases, zero eligible scores. No claim of predictive value. Base pooled results beat B1 in both nominal bootstrap intervals for three gates; later subperiod only calm has both lower bounds positive, votes/MA20 inconclusive. Earlier votes has one episode, degenerate CI is not inferential evidence. CIs nominal, multiple comparisons not adjusted, overlapping episodes not independent, historical strategy selected on same history. 20-day votes predicted 74.7% versus observed 56.5%, indicating overconfidence. M3 does not systematically improve gates, no separate paired superiority claim. Keep gate dates labeled historical exploratory / no prospective validation. The date is first fulfillment, not sustained fulfillment or joint reentry.
## PPI
Strict vintage-only snapshot sensitivity 2002-01-02–2026-12-04: 6268 fully covered dates, 4 uncovered, 12 first releases later than fixed lag, 1 vintage interval gap. 44 PPI-threshold days, 19 final inflation-block days differ; no simulated trade-date differences in this sensitivity. Prior approx-120d study had a trade-date shift; methods/coverage differ, no conclusion of universal robustness. Other macro inputs remain revised; no full vintage backtest/forecast or full performance robustness certification.
## M3
Locked confirm P1 diff +0.3 pp CI -1.97 to +1.86 pp; P2 +3.01 pp CI +0.26 to +7.04 pp. Live 1 paired issue and no matured horizon at baseline; readiness 1/5. Do not change existing promotion requirements. M3 overall historical noninferiority is not evidence of superior reentry timing.
## Operational defect found
Phase 4's Python public projection omitted p/tradeDate/reentryGates. Fix separate PR #21, test producer projection and verify real published status after build. Pages admin configuration for dashboard remains separate.
