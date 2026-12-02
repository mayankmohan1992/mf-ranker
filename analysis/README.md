# SIP backtest and basket search

Reproducible, standard-library analysis over the same AMFI NAV store the site is
built from. It answers one question: **which basket of Direct Growth funds gave
the best risk-adjusted return to a SIP that invested twice a month?**

```bash
python3 -m pipeline.cli backfill --years 10 --workers 10   # once (full daily history)
python3 analysis/sip_backtest.py \
  --db pipeline/cache/nav.sqlite \
  --out analysis/out \
  --days 1 15 \
  --random 40000
```

## What it does

- Universe: every **Direct Growth** scheme with a live NAV in the last 45 days.
  IDCW, Regular plans, closed/FMP/FOF/unclaimed schemes are excluded because
  their NAVs are not comparable for a long-term SIP.
- SIP: two instalments a month (default the **1st and 15th**). Each instalment
  buys the **first NAV published on or after** the target date, and a month with
  no NAV is skipped rather than back-dated. This is the same rule as
  `pipeline/sip.py`.
- Windows: trailing 10, 7, 5 and 3 years, plus rolling 3-year consistency for the
  reported shortlist.
- Per-fund output: SIP XIRR, absolute SIP gain, annualised volatility, max
  drawdown and recovery, Sortino, XIRR/volatility and XIRR/max-drawdown.
- Basket search: top funds by 10-year Sharpe-like score, at most two per SEBI
  category, 5–6 funds, 5–30% each. The objective maximises SIP XIRR per unit of
  monthly volatility with a drawdown penalty and a 12% return floor. The same
  weights are then replayed on 7Y/5Y/3Y windows as an out-of-sample sanity check.

## Outputs

| File | Contents |
|---|---|
| `analysis/out/fund_metrics_10Y.csv` (and 7Y/5Y/3Y) | every eligible fund |
| `analysis/out/basket.json` | recommended weights, metrics, top alternatives |
| `analysis/out/report.md` | human-readable tables |

## Caveats

- Past NAV performance only; no exit load, stamp duty or tax.
- Direct plans only, Growth option only.
- Funds that did not exist for the whole window are excluded from that window's
  ranking rather than compared on a shorter, easier period.
- The basket is an optimisation over history, not a prediction. Prefer funds that
  stay near the top across 10Y/7Y/5Y/3Y and across neighbouring weight choices,
  not the single highest in-sample score.
