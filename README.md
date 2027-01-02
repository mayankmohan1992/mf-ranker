# MF Ranker

**Mutual-fund analytics for India, computed exclusively from AMFI's own published NAV files.**

No broker feed, no aggregator, no scraping of third-party sites, no paid data. Every figure on
the site traces back to a file AMFI published, and every transformation is in this repository.

▸ **Live:** https://mayankmohan1992.github.io/mf-ranker/
▸ **Scope:** 3,626 published schemes · 42 SEBI categories · 7.6 M NAV rows since October 2016
▸ **Refresh:** automated daily — see [Schedule](#-schedule-and-why-it-runs-then)

---

## ◆ What this is

A static data product answering three questions from official data alone:

```
▸  Which funds are actually good, judged inside their own SEBI category?
▸  What would a monthly SIP have returned, in honest money-weighted terms?
▸  How do up to 20 funds compare over a common window, on risk as well as return?
```

It is a ranking and analytics instrument: every number carries its as-of date, its denominator
and its assumptions. It is **not** investment advice, not a rating agency, and not a screener
built on someone else's derived numbers.

---

## ◆ Data sources — official only

| Source | Provides | Cadence |
|---|---|---|
| `portal.amfiindia.com/spages/NAVAll.txt` | every scheme's latest NAV, plan, option, ISIN (~1.5 MB) | daily |
| `portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx` | full NAV history, requested in month chunks (~24 MB each) | backfill |
| SEBI category taxonomy | the section headers AMFI embeds in its own files | static |

Nothing else is consulted. If a figure cannot be derived from these files, it is not shown.

---

## ◆ Architecture

```
    AMFI files
        │
        ▼
 ┌────────────┐     ┌────────────┐     ┌──────────────┐     ┌───────────────┐
 │   ingest   │────▸│   SQLite   │────▸│    derive    │────▸│  static JSON  │
 │ amfi.py    │     │   store    │     │ compute.py   │     │  + vanilla JS │
 │            │     │ store.py   │     │ sip.py       │     │  (no library) │
 └────────────┘     └────────────┘     │ names.py     │     └───────────────┘
                           │            └──────────────┘             │
                           ▼                                         ▼
                    orphan `state`                          GitHub Pages
                    branch (single                          artifact deploy,
                    commit, force-                          never a data
                    pushed)                                 branch
```

▸ **Store** — one row per scheme per day, `PRIMARY KEY (code, day) WITHOUT ROWID`, dates as
integer days since epoch.
▸ **Derive** — Python writes every byte the browser reads; the front end never recomputes a
return from a separately fetched series, and never needs a server.
▸ **Publish** — a Pages *artifact*. A nightly job that committed data would grow the repository
without bound; the repo stays code-only.
▸ **State** — an orphan branch, force-pushed as one commit per run: durable across runs, no
history to bloat, and immune to Actions-cache eviction.

---

## ◆ What the site does

**Rankings** — trailing returns for `1W · 1M · 3M · 6M · 1Y · 3Y · 5Y · 10Y` (absolute below a
year, CAGR from a year up, actual elapsed days), ranked inside `(category, plan, benchmark
group)`. User-settable top-N and a bottom-N view.

**Ranking basis** — weekly · monthly · quarterly · half-yearly · annual. Each resolves to the
last *completed* bucket, so the five views are genuinely different numbers rather than one
number relabelled, and the header states the as-of date in use.

**SIP simulator** — XIRR for 4 tenures × 5 SIP days with category peer medians, instalment
count, invested-versus-value, and an explicit note when a fund's history begins inside the
window. The amount is free-form because XIRR is money-weighted.

**Comparison** — up to 20 schemes: growth of ₹10,000 over the *common* window, summary across
all windows, calendar-year grid, and weekly return correlation — labelled as correlation, never
as holdings overlap. CSV export and shareable URLs that restore the exact view.

**Detail view** — NAV history, rank history at the selected basis, and the SIP grid.

### Scope decisions

▸ **Growth options only.** IDCW NAVs drop on every payout, so a NAV-based return is wrong for
them and their ranking would be meaningless.
▸ **Direct and Regular ranked separately** — different expense loads; mixing them would flatter
regular plans' peers.
▸ **Index funds and ETFs ranked inside their benchmark group**, sectoral/thematic funds inside
their theme. A pharma fund against a defence fund is arithmetic, not information.
▸ Only schemes with **≥ 2 peers** receive a rank; a unique mandate shows `—` rather than a
fake number.

---

## ◆ Correctness guarantees

Each is enforced in code and covered by a test. The failure mode of financial data is not a
crash — it is a plausible-looking wrong number.

| Invariant | What it prevents |
|---|---|
| **File layout detected by ISIN shape, never by prefix** | `field.startswith("IN")` matched the fund name *"Invesco…"* and silently dropped all 247 Invesco codes from ten years of history |
| **No scheme sampled past a 45-day staleness cutoff** | dead or merged schemes otherwise rank as flat 0% lines and inflate every peer's denominator |
| **Single-day NAV discontinuities are excluded** | a new fund's 10 → 1000 pre-launch NAV, a split, or a segregated-portfolio revaluation otherwise becomes impossible alpha and corrupts every peer's rank |
| **Rank denominators published per observation, not as one scalar** | `3/38` was true only for the latest week; every earlier date lied |
| **Compaction keeps exactly the rows both samplers select** | coarser rules drop the Thursday before a market-holiday Friday (shifting returns) or the NAV a SIP would buy on the 1st/15th (shifting XIRR) |
| **Integer-day weekday math verified against a known date** | 1970-01-01 was a Thursday, so Friday is `day % 7 == 1`, not `4` |
| **ISIN is the identity** | two codes sharing an ISIN within one plan are the same fund; one ISIN may never span two plans |
| **Non-retail schemes excluded** | AMFI's "Unclaimed Redemption Plan", "Brokerage I.E.F." and one ULIP carry no ISIN and incomparable NAVs |
| **Display names are derived, never destructive** | the official AMFI name stays in `n`; search, tooltips and CSV keep it |
| **NAV is already net of expenses** | TER is reported as a separate fact, never subtracted from a NAV return |

**Release gates:** compact-vs-full build diff, row counts asserted against the source, a
headless-browser audit comparing *every* rendered row to the published JSON (not a spot check),
and every control exercised to confirm it changes what it claims to.

---

## ◆ Verified numbers (this repository, at build time)

| | |
|---|---|
| NAV rows ingested | 5.38 M Growth rows (10 years, Direct + Regular) |
| Schemes discovered | 4,074 · published (NAV within 45 days) **3,632** · 49 discontinuity flags |
| Categories | 42 canonical |
| Backfill | 121 monthly AMFI requests, ~5 min with 10 workers |
| Daily incremental job | ~23 s ingest + benchmarks; build 47 s |
| State snapshot | 18.2 MB packed (Fridays + SIP dates + month/year ends + benchmark TRI) |
| Site payload | category JSON 54–862 KB; one scheme's series ~7 KB; consistency adds **+2.0 MB** total |
| Consistency payload | max category +148 KB (cap 150 KB), max scheme 395 B (cap 800 B) |

**Compaction is proven lossless, not assumed:** building from the packed state and from the full
daily store produces byte-identical output across all 42 category files, all 3,632 series
files and all 25 benchmark files — 0 differences in returns, ranks, SIP, `rt`, `ix` or `rs`.
`tests/test_state.py` re-packs a synthetic daily store and requires the SIP grid, calendar years,
weekly samples and benchmark table to match exactly; the full-vs-packed comparison was run on
the real store before shipping (3,701 JSON files, 0 mismatches).

---

## ◆ Repository layout

```
pipeline/
  amfi.py        parser for both AMFI layouts; layout chosen by scoring, not guessing
  store.py       SQLite store, compaction, state pack/unpack
  compute.py     returns, ranks, trailing values, consistency integration, publish step
  benchmarks.py  category/index benchmark map, official TRI fetch, proxy resolution
  consistency.py rolling 1Y–5Y scores, Ulcer, TE/TD, rolling-SIP distribution
  sip.py         SIP grid + XIRR (Newton with a bisection fallback)
  names.py       "Fund - Direct Plan - Growth Option"  →  "Fund D-G"
  categories.py  AMFI section label → SEBI category, benchmark/theme grouping
  cli.py         backfill · daily · build · state-pack · state-unpack
web/
  index.html     single page — no framework, no CDN, no build step
  style.css      measured sticky header (--bar-h), dense tabular layout
  app.js         ranking table, detail modal, hand-rolled canvas charts
  sip-engine.js  advanced SIP engine (custom dates, frequency, step-up, lumpsum, goal)
  sip.js         exact SIP grid + advanced panel rendering
  compare.js     20-scheme comparison view
tests/
  test_parser.py file-layout fixtures, including the Invesco regression
  test_sip.py    SIP engine vs an independent brute-force implementation
  test_names.py  display-name fixtures + store-wide audit
  test_isin.py   check digits, no shared ISIN, one ISIN never spans two plans
  test_state.py  packed state must reproduce SIP, calendar-year, weekly and benchmark data
  test_rolling.py  synthetic rolling windows, min-n nulls, Ulcer, real brute-force check
  test_benchmarks.py  map coverage, fallback precedence, TRI parser, proxy pick
  test_build_consistency.py  built payload size/invariant gates
  test_sip_engine.js  advanced SIP engine: schedule, step-up, lumpsum, goal seek, XIRR
docs/
  ROADMAP.md     feature plan with measured payload costs
.github/workflows/daily.yml
```

---

## ◆ Running it locally

```bash
python3 -m pipeline.cli backfill --years 10 --workers 8   # first run, ~10 min
python3 -m pipeline.cli daily                             # one day's update
python3 -m pipeline.cli build                             # writes dist/
python3 -m http.server -d dist 8000                       # http://localhost:8000
```

Python 3.12, standard library only — there is no `pip install` step, by design. The backfill
caches each month's raw AMFI file under `pipeline/cache/raw/`, so re-parsing is offline and free.

```bash
python3 tests/test_parser.py     # file layouts
python3 tests/test_sip.py        # XIRR engine
python3 tests/test_names.py      # display names
python3 tests/test_isin.py       # identity + plan/category consistency
python3 tests/test_state.py      # packed state == full store for SIP/ranks/years/benchmarks
python3 tests/test_rolling.py    # rolling windows, min-n nulls, real brute-force check
python3 tests/test_benchmarks.py # map, fallback, TRI parser, proxy pick
node tests/test_sip_engine.js    # advanced browser SIP engine
python3 tests/test_build_consistency.py  # after build: payload/invariant gates
node tests/audit_consistency_ui.js       # optional: Playwright DOM-vs-JSON audit
```

---

## ◆ Schedule, and why it runs then

AMFI's evening refresh was **measured, not assumed**:

```
NAVAll.txt  Last-Modified  : 21:15 IST
that day's NAVs present    : yes, by 22:18 IST   (712 rows)
SEBI deadline for AMCs     : 21:00 IST
```

The file is rewritten through the evening as NAVs arrive and can settle as late as ~23:00–23:30
IST, so the job runs **at least an hour after that window closes**:

| Run | IST | Purpose |
|---|---|---|
| `0 19 * * *` | **00:30** | primary — 3 h 15 m after the observed refresh, ≥ 1 h after a 23:30 worst case |
| `30 22 * * *` | **04:00** | retry — late file or failed run; the pipeline is idempotent |

Every run logs `run started`, `AMFI file Last-Modified` and `build as_of`, so the schedule
proves itself: if `as_of` lags the file date for several days, the cron is running too early.

**Self-healing:** if the `state` branch is missing or the database is empty, the same run
performs the full 10-year backfill before building. Every run also re-fetches the last 35 days
from AMFI's history endpoint, so one missed day cannot leave a permanent hole. A push to `main`
that changes `pipeline/`, `web/`, `tests/` or the workflow runs the same job, which means the
live site updates automatically from the latest NAVAll.txt with no manual deploy.

---

## ◆ Known limitations

▸ **Growth options only** — IDCW NAVs drop on payout and would rank as false losses.
▸ **No exit load, stamp duty or tax** in any simulation; NAV returns are already post-expense.
▸ **SIP uses a precomputed grid** (4 tenures × 5 days). Arbitrary dates would require shipping
daily series, measured at 89 MB project-wide and rejected in favour of speed.
▸ **Holdings-level overlap is unavailable** from official sources; return correlation is
labelled as the proxy it is.
▸ **Scheme-level AUM, fund managers, exit loads and star ratings** are not published by AMFI or
SEBI, so they are absent rather than approximated.
▸ A handful of legacy AMFI codes carry **no ISIN** (FMP series, brand-new funds) and are
therefore unverifiable; they are reported, never silently trusted.
▸ Where AMFI keeps a legacy section header (`Income`), schemes are grouped as
*Other / Unclassified* rather than guessed into a category.

---

## ◆ SIP simulator

The detail modal has two layers:

▸ **Exact grid** — 4 tenures × 5 standard SIP days, precomputed from daily NAVs by
`pipeline/sip.py`. This is the authoritative number and is the one peer medians use.
▸ **Advanced SIP** — custom start date, SIP day 1–28, monthly/twice-monthly/quarterly/half-yearly/yearly
frequency, annual step-up, initial lumpsum, goal seek, invested-vs-value chart, yearly table,
share link and CSV export. It runs in the browser from the weekly NAV series already shipped for
the chart, so it buys at the first weekly close on/after the chosen date and says so.

No tax, exit load or stamp duty is modelled in either layer.

---

## ◆ Rolling consistency screens

Independent implementation of freefincal-style rolling consistency screens (not affiliated; not
a rating, star or recommendation). Every mapped equity/hybrid scheme gets a `rt` block; index
funds get tracking metrics (`ix`); benchmark series live in `data/bench/<key>.json` aligned to the
weekly Friday grid. Definitions, sources, minimum-sample rules, compact encoding and divergences
are in [`docs/METHODOLOGY-consistency.md`](docs/METHODOLOGY-consistency.md).

- Weekly windows 1Y–5Y, CAGR on actual days, 7-day resolution, no mean of rolling returns.
- Consistency, upside, downside (wins/n with denominators), excess return/risk, 13-week Ulcer and
  3Y/5Y rolling-return quantiles.
- Index funds: TE/TD and within-group ranks; ETFs wait for an official price series.
- Benchmark sources: official NiftyIndices TRI in the state `benchmark` table; longest-history
  Direct index-fund NAV proxy only where an active-category benchmark has no TRI (disclosed).
- Debt categories are `not_rated_debt` with volatility/drawdown risk facts only.
- UI: Consistency view with screens, detail section + browser rolling chart, compare table,
  methodology modal, CSV export and share URLs.

---

## ◆ SIP basket analysis

`analysis/sip_backtest.py` replays a **twice-monthly SIP** (1st and 15th) over every eligible
Direct Growth scheme, scores return against volatility/drawdown, and searches for a diversified
5–6 fund basket. It is standard-library only and reads the same NAV store as the site.

```bash
python3 analysis/sip_backtest.py --days 1 15 --basket-asset growth --objective ratio
```

Outputs land in `analysis/out/` (`report.md`, `basket.json`, per-window CSVs). This is analysis,
not investment advice; the report states its window, assumptions and out-of-sample checks.

---

## ◆ Roadmap

Rolling returns and risk metrics, expense ratios from AMFI's own TER endpoint, benchmark and
alpha work on officially sourced index levels, and rank persistence. Effort, ordering and the
measured payload cost behind each: [`docs/ROADMAP.md`](docs/ROADMAP.md).

---

## ◆ Design

The interface follows the **ArtCraft** design language (the Craft app suite) in both of its
themes. **Light is the default** — white page, `#f8f8f8` panels, `#eeeeef` controls, `#111827`
ink — and the header's **Light / Dark** switch stores the dark theme (near-black `#121316` page,
`#101014` panel, warm off-white ink) in localStorage. Both use hairline borders, square surfaces
with 3px pressable controls, Archivo display type, Geist Mono HUD labels and one electric-blue
accent. No glass, blur or gradients — depth comes from stepped surfaces and hairlines. Fonts ship
locally under the SIL Open Font License; see [`NOTICE.md`](NOTICE.md).

---

## ◆ Attribution

NAV, plan, option and ISIN data are published by the Association of Mutual Funds in India.
Category structure follows SEBI's mutual-fund classification. This project is an independent
analytics layer over those public files and is not affiliated with AMFI or SEBI.
