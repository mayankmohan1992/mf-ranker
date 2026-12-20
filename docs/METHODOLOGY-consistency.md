# Rolling consistency — methodology

Independent implementation of the **screens** freefincal/Pattu publishes in its monthly
screeners (not its handpicked PlumbLine list, not a rating). **Not affiliated with
freefincal.** Educational analytics only; not investment advice.

The repository ships one additive `rt` block per published scheme, a small `ix`
block for index funds/ETFs, rolling-SIP summary `rs` in each scheme series, and
`data/bench/<key>.json` benchmark levels aligned to the weekly grid. Nothing in
the existing returns/ranks/SIP payloads changes for the same store.

## Grid and windows

- **Grid:** the existing weekly Friday grid (`NAV_SERIES_WEEKS = 522` dates),
  including the final as-of date. The compacted state keeps every Friday row,
  every SIP-day row, month ends and year ends, so the build never needs the
  daily rows the state drops.
- **Windows:** 1Y–5Y. For each weekly end date `i`, the start is the last grid
  date at or before `grid[i] − 365.25 × W` days. Window return is CAGR on the
  **actual calendar days** between the two grid dates:
  `(V_end / V_start) ^ (365.25 / days) − 1`.
- **Validity (counted every week, every window):**
  - fund and benchmark resolve at both endpoints within **7 calendar days**
    (not the 30-day display staleness rule);
  - the fund has no missing weekly observation inside the window;
  - no discontinuity flag on the scheme (existing `suspect` rule);
  - benchmark exists. Skipped counts are `short_history`, `gap`,
    `discontinuity`; a missing benchmark is `no_bench`.

## Active-fund metrics (`rt`)

- `c` — **rolling outperformance consistency**: `wins = #(rf > rb)`, `n = valid
  windows`, `score = 100 × wins / n`. Published only when `n ≥ 104`; otherwise
  `[null, wins, n]`.
- `u` — **upside consistency**: denominator windows with `rb > 0`; wins are
  those with `rf > rb`. Published only with `n ≥ 30`. Tenures 1Y, 3Y, 5Y.
- `d` — **downside consistency**: denominator windows with `rb < 0`; wins are
  those with `rf > rb` (fell less). Published only with `n ≥ 30`. Tenures
  1Y, 3Y, 5Y.
- **Invariant:** `up.n + down.n + flat.n = rc.n`, where flat is `rb == 0`.
  Flat windows never enter `u`/`d`.
- `x` — **excess return / excess risk** trailing 1Y–5Y:
  - `xr` = fund CAGR − benchmark CAGR (pp), same weekly endpoints;
  - `xv` = annualised stdev(fund monthly returns) − benchmark (sample stdev
    ddof=1 × √12), monthly returns = last weekly-grid observation in each
    calendar month, only consecutive months, trailing W, at least 12 pairs.
  - A positive `xv` means the fund is **more** volatile than the benchmark.
- `p` — distribution of the fund's **own** rolling returns for 3Y and 5Y:
  `[p10, p50, p90, min, max]`. Never a mean/average. Published only with
  `n ≥ 104`.
- `ul` — **Ulcer comparison**, 1Y/3Y/5Y:
  - for each week `t`, a 13-week rolling Ulcer
    `UI(t) = 100 × sqrt(mean(dd²))`, `dd = V / running_max − 1` inside that
    13-week window;
  - score = share of weekly dates in the last W years with both UIs resolved
    where `UI_fund < UI_bench`; also publish `n`, median fund UI and median
    benchmark UI;
  - requires `n ≥ 52`, score 1 decimal, medians 2 decimals.
- **No mean of rolling returns** is published anywhere.

### Compact encoding in the category file

To meet the hard category payload budget, `data/cat/<slug>.json` carries only
the fields the consistency view/presets sort and filter on:

```
rt.c  [1Y,2Y,3Y,4Y,5Y] -> [score,wins,n] or null
rt.d  [1Y,3Y,5Y]        -> [score,wins,n] or null
rt.x  [1Y,2Y,3Y,4Y,5Y] -> [excess_return,excess_vol] or null
rt.ul 5Y                -> [score,n,median_fund,median_bench] or null
rt.bk benchmark key · rt.bs "off"|"prx" · rt.fb 1 for fallback
rt.q  null or reason code
```

The **full** block (`u`, all three `ul` tenures, `p`) is in
`data/s/<code>.json`; detail/compare use that. The compact subset is an encoding
choice, not a change of definition.

Reason codes: `no_bench`, `unmapped_category`, `not_rated_debt`,
`no_price_series`, `insufficient_windows`.

## Index funds and ETFs (`ix`)

- Index funds are scored on tracking, not returns; ETFs must be judged on
  **price**. We do not have an official price series in the store, so ETFs get
  `q: "no_price_series"` and no TE/TD — never NAV-based TE.
- For Index Funds, benchmark = tracked index from the existing `rgroup`
  (`benchmark_group`); an unrecognised tracked index gets `no_bench`, no
  category fallback.
- `te`: stdev of monthly `(fund return − index return)` × √12, sample stdev,
  ≥12 monthly pairs, for tenures 1Y–5Y.
- `td`: fund CAGR − index CAGR over the same tenure and weekly endpoints.
- Ranks are within `(rgroup, plan)` among published index funds with a
  benchmark, ascending on TE and on TD separately (`rk`, `rkd`). `top10` is true
  only if the group has ≥10 members and the fund is top-10 on **both** in every
  tenure 1Y–5Y.
- `src`: `"tri"` when the benchmark is official TRI, `"nav"` when a proxy was
  used. `q`: same reason codes as above.

## Benchmark map

| SEBI category | Primary | Alternates / fallback |
|---|---|---|
| Large Cap, Contra, Dividend Yield, ELSS | Nifty 100 TRI | Nifty 100 Low Volatility 30 TRI |
| Flexi Cap, Multi Cap, Focused, Large & Mid Cap, Value | Nifty LargeMidcap 250 TRI | Nifty 500 Multicap 50:25:25 TRI; Nifty 200 TRI |
| Mid Cap | Nifty Midcap 150 TRI | Nifty Midcap 150 Quality 30 TRI |
| Small Cap | **Nifty Midcap 150 TRI** (deliberate) | Nifty Midcap 150 Quality 30 TRI; Nifty Smallcap 250 Quality 50 TRI |
| Aggressive Hybrid | CRISIL Hybrid 65:35 Aggressive Index | **Nifty 100 TRI (fallback, flagged `fb=1`)** |
| Sectoral / Thematic | Nifty LargeMidcap 250 TRI | Nifty 100 Low Volatility 30 TRI |
| Index Fund / ETF | tracked index from `rgroup` | none |

**Ship-now source:** official NiftyIndices **Total Returns Index** (`official_tri`,
`bs="off"`) is fetched into the `benchmark` table and packed in the state. Where
an official series is unavailable for an active-category benchmark, the longest
history Direct-Growth index fund tracking that index is used as a
**total-return proxy** (`bs="prx"`, source `index_fund_nav_proxy`), and the proxy
scheme code is published in `meta.benchmark_sources` and the bench file. The
CRISIL Hybrid 65:35 series is not available from the same official endpoint;
Aggressive Hybrid therefore uses its planned **Nifty 100 TRI fallback** and sets
`fb: 1`. The code is source-agnostic: replacing a proxy with TRI for one
benchmark only changes that benchmark's provenance and levels.

Alternate indices that are unavailable from the endpoint are not silently
substituted; the primary is used.

## Rolling SIP summary (`rs`, series only)

Monthly SIP of ₹1,000 on **day 5** (the SIP-day rows are retained by the state),
start months at a **quarterly** cadence (Jan/Apr/Jul/Oct), tenures 3Y, 5Y and 7Y
when history allows. Each window runs from the quarter-start month through the
day before the anniversary. Publish only `n`, `p10`, `p50`, `p90`, `min`, `max`,
`pos_pct`, and `q: "short_sample"` when `n < 36`. No mean. The rolling windows
overlap heavily; they describe history, not a forecast.

## Deliberate divergences from freefincal

1. **Weekly Friday grid** instead of daily NAVs; `365.25 × W` calendar targets
   resolved to the last Friday grid date.
2. **Ulcer** is 13-week rolling on weekly values, not the source's daily/90-day
   basis.
3. **Monthly returns** for TE/excess risk are the last weekly-grid observation
   in each calendar month, because the compacted state no longer carries daily
   rows.
4. **Rolling SIP** starts quarterly on day 5, not a daily or monthly grid.
5. **No debt credit-quality / maturity screens**: AMFI does not publish AMC
   factsheets; debt categories carry `not_rated_debt` and show no return score.
6. **No manager/AUM/holdings** data; no third-party feeds.
7. **Aggressive Hybrid** uses Nifty 100 TRI because CRISIL Hybrid 65:35 is not
   available from the official NiftyIndices TRI endpoint.
8. Index funds are ranked only when the tracked index has an official TRI or an
   existing benchmark series; ETFs wait for an official price series.
9. History starts December 2016; 7Y metrics arrive only when the grid allows.

## Thresholds (display only)

`rc_good = 70%`, `rc_min = 60%`, `dn_good = 70%`. These are guidance labels, not
a rating. No composite score, star, grade or "best fund" is produced.
