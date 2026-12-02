"""SIP backtest and basket search over the local AMFI NAV store.

This is analysis code, not part of the published pipeline. It reads the same
SQLite store the site is built from, simulates a twice-monthly SIP (default:
the 1st and 15th, buying the first NAV published on/after each date), and scores
every Direct Growth scheme on return and risk.

Run after `python -m pipeline.cli backfill --years 10`:

    python3 analysis/sip_backtest.py --db pipeline/cache/nav.sqlite --out analysis/out

Outputs:
  analysis/out/fund_metrics_<window>.csv   every eligible fund, per window
  analysis/out/basket.json                 recommended basket + weights
  analysis/out/report.md                   human-readable report

Standard library only, matching the pipeline's no-dependency rule.
"""
from __future__ import annotations

import argparse
import bisect
import csv
import datetime as dt
import json
import math
import os
import random
import sqlite3
import statistics
import sys
from dataclasses import dataclass, field
from typing import Iterable

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pipeline.sip import xirr  # noqa: E402

EPOCH = dt.date(1970, 1, 1)
RISK_FREE = 6.5          # India 10Y G-Sec, long-run planning rate (%)
UNCLAIMED = ("unclaimed", "i.e.f", "brokerage", "unit linked insurance")
GROWTH_CATEGORIES = {
    "Large Cap Fund", "Large & Mid Cap Fund", "Mid Cap Fund", "Small Cap Fund",
    "Multi Cap Fund", "Flexi Cap Fund", "Focused Fund", "ELSS", "Value Fund",
    "Contra Fund", "Dividend Yield Fund", "Aggressive Hybrid Fund",
    "Dynamic Asset Allocation / Balanced Advantage", "Multi Asset Allocation Fund",
    "Index Fund",
}
EXCLUDE_CATEGORIES = {
    "Other / Unclassified", "Fixed Term Plan", "Fund of Funds",
    "Children's Fund", "Retirement Fund", "Life Cycle Fund",
}
EXCLUDE_NAME = ("unclaimed", "brokerage", "unit linked", "i.e.f", "etf", "segregated")


def d(n: int) -> dt.date:
    return EPOCH + dt.timedelta(days=int(n))


def day(date: dt.date) -> int:
    return (date - EPOCH).days


def last_day_of_month(y: int, m: int) -> int:
    return (dt.date(y + (m == 12), 1 if m == 12 else m + 1, 1) - dt.timedelta(days=1)).day


def months(start: dt.date, end: dt.date):
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


@dataclass
class Fund:
    code: str
    name: str
    disp: str
    amc: str
    category: str
    plan: str
    asset: str
    first: int
    last: int
    days: list[int] = field(default_factory=list)
    navs: list[float] = field(default_factory=list)

    @property
    def is_equity(self):
        return self.category not in {
            "Overnight Fund", "Liquid Fund", "Ultra Short Duration Fund",
            "Low Duration Fund", "Money Market Fund", "Short Duration Fund",
            "Medium Duration Fund", "Medium to Long Duration Fund",
            "Long Duration Fund", "Dynamic Bond Fund", "Corporate Bond Fund",
            "Credit Risk Fund", "Banking & PSU Fund", "Gilt Fund",
            "Floater Fund", "Constant Maturity Gilt Fund", "Debt Sectoral Fund",
        }


def load_funds(db: str, end: int) -> tuple[dict[str, Fund], int]:
    con = sqlite3.connect(db)
    con.row_factory = sqlite3.Row
    max_day = con.execute("SELECT max(day) FROM nav").fetchone()[0]
    rows = con.execute(
        "SELECT code,name,amc,category,asset,plan,first_day,last_day FROM schemes "
        "WHERE plan='Direct' AND last_day >= ? AND category NOT IN (%s)"
        % ",".join("?" * len(EXCLUDE_CATEGORIES)),
        [max_day - 45, *sorted(EXCLUDE_CATEGORIES)],
    ).fetchall()
    funds = {}
    for r in rows:
        nm = (r["name"] or "").lower()
        if any(x in nm for x in EXCLUDE_NAME):
            continue
        if r["first_day"] is None or r["last_day"] is None:
            continue
        funds[r["code"]] = Fund(
            code=r["code"], name=r["name"], disp=r["name"], amc=r["amc"] or "",
            category=r["category"], plan=r["plan"], asset=r["asset"] or "",
            first=int(r["first_day"]), last=int(r["last_day"]),
        )
    con.close()
    return funds, max_day


def load_series(db: str, funds: dict[str, Fund]) -> None:
    """Attach daily series to each fund. One ordered scan keeps it cheap."""
    con = sqlite3.connect(db)
    cur = con.execute("SELECT code, day, nav FROM nav ORDER BY code, day")
    code = None
    cdays: list[int] = []
    cnavs: list[float] = []
    for c, day_i, nav in cur:
        if c != code:
            if code in funds:
                funds[code].days, funds[code].navs = cdays, cnavs
            code = c
            cdays, cnavs = [], []
        cdays.append(day_i)
        cnavs.append(nav)
    if code in funds:
        funds[code].days, funds[code].navs = cdays, cnavs
    con.close()


def sip_cashflows(f: Fund, start: int, end: int, doms: Iterable[int], amount: float = 1000.0):
    """Return (cashflows, invested, units, n_inst, first_buy).

    An instalment buys at the first NAV published on/after the chosen day in the
    same month; a month with no NAV is skipped, never back-dated.
    """
    days, navs = f.days, f.navs
    if not days:
        return [], 0.0, 0.0, 0, None
    cfs = []
    invested = units = 0.0
    n = 0
    first_buy = None
    for y, m in months(d(start), d(end)):
        for dom in doms:
            target = day(dt.date(y, m, min(dom, last_day_of_month(y, m))))
            i = bisect.bisect_left(days, target)
            if i >= len(days):
                continue
            buy_day = days[i]
            buy_date = d(buy_day)
            if (buy_date.year, buy_date.month) != (y, m) or buy_day < start or buy_day > end:
                continue
            price = navs[i]
            if not price or price <= 0:
                continue
            invested += amount
            units += amount / price
            n += 1
            if first_buy is None:
                first_buy = buy_day
            cfs.append((buy_day, -amount))
    return cfs, invested, units, n, first_buy


def fund_metrics(f: Fund, start: int, end: int, doms: list[int], amount: float = 1000.0) -> dict | None:
    days, navs = f.days, f.navs
    if not days:
        return None
    # last NAV on/before end
    k = bisect.bisect_right(days, end) - 1
    if k < 0 or days[k] < start or (end - days[k]) > 45:
        return None
    final = navs[k]
    if not final or final <= 0:
        return None
    cfs, invested, units, n, first_buy = sip_cashflows(f, start, end, doms, amount)
    if n < 2 or first_buy is None:
        return None
    terminal = units * final
    r = xirr(cfs + [(end, terminal)])
    if r is None:
        xirr_pct = None
    else:
        xirr_pct = r * 100.0

    # daily returns in the window, for volatility and drawdown
    lo = bisect.bisect_left(days, start)
    hi = k + 1
    wd, wn = days[lo:hi], navs[lo:hi]
    if len(wn) < 30:
        return None
    rets = [wn[i] / wn[i - 1] - 1.0 for i in range(1, len(wn)) if wn[i - 1] > 0]
    max_jump = max((abs(x) for x in rets), default=0.0)
    vol_d = statistics.pstdev(rets) * math.sqrt(252) * 100.0 if len(rets) > 2 else 0.0
    # monthly returns from month-end NAVs
    mret = []
    last_by_month = {}
    for di, nv in zip(wd, wn):
        last_by_month[(d(di).year, d(di).month)] = nv
    keys = sorted(last_by_month)
    for a, b in zip(keys, keys[1:]):
        if last_by_month[a] > 0:
            mret.append(last_by_month[b] / last_by_month[a] - 1.0)
    vol_m = statistics.pstdev(mret) * math.sqrt(12) * 100.0 if len(mret) > 2 else 0.0
    # max drawdown
    peak = -1e18
    mdd = 0.0
    trough_i = peak_i = 0
    for i, nv in enumerate(wn):
        if nv > peak:
            peak = nv
            peak_i = i
        dd = (nv / peak - 1.0) * 100.0 if peak > 0 else 0.0
        if dd < mdd:
            mdd = dd
            trough_i = i
    # max drawdown duration (peak -> recovery)
    rec = None
    peak_val = wn[peak_i]
    for i in range(trough_i, len(wn)):
        if wn[i] >= peak_val:
            rec = i
            break
    mdd_days = (wd[rec] - wd[peak_i]) if rec is not None else (wd[-1] - wd[peak_i])
    # downside deviation (monthly, vs risk-free)
    rf_m = RISK_FREE / 100.0 / 12.0
    downs = [min(0.0, x - rf_m) for x in mret]
    dd_dev = math.sqrt(sum(x * x for x in downs) / len(downs)) * math.sqrt(12) * 100.0 if downs else 0.0
    sortino = (statistics.mean(mret) * 12 * 100.0 - RISK_FREE) / dd_dev if dd_dev > 0 else None

    years = max(0.1, (end - start) / 365.25)
    abs_pct = (terminal / invested - 1.0) * 100.0 if invested else None
    cagr = ((terminal / invested) ** (1 / years) - 1) * 100.0 if invested and terminal > 0 else None
    return {
        "code": f.code, "name": f.name, "amc": f.amc, "category": f.category,
        "first": d(f.first).isoformat(), "last": d(f.last).isoformat(),
        "n_inst": n, "invested": round(invested, 2), "value": round(terminal, 2),
        "abs_pct": None if abs_pct is None else round(abs_pct, 2),
        "xirr": None if xirr_pct is None else round(xirr_pct, 2),
        "cagr": None if cagr is None else round(cagr, 2),
        "max_jump": round(max_jump * 100.0, 2),
        "vol_daily": round(vol_d, 2), "vol_monthly": round(vol_m, 2),
        "mdd": round(mdd, 2), "mdd_days": int(mdd_days),
        "sortino": None if sortino is None else round(sortino, 2),
        "years": round(years, 2),
    }


def rolling_consistency(f: Fund, end: int, doms: list[int], years: float = 3.0) -> dict:
    """Rolling SIP XIRR over `years`-long windows ending each quarter."""
    out = []
    step = 91
    win = int(round(years * 365.25))
    t = end - win
    while t <= end:
        m = fund_metrics(f, t, end, doms)
        if m and m["xirr"] is not None:
            out.append(m["xirr"])
        t += step
    if not out:
        return {"n": 0}
    out.sort()
    return {
        "n": len(out),
        "median": round(statistics.median(out), 2),
        "worst": round(out[0], 2),
        "best": round(out[-1], 2),
        "positive_pct": round(100.0 * sum(1 for x in out if x > 0) / len(out), 2),
    }


def metrics_for_window(funds: dict[str, Fund], start: int, end: int, doms: list[int],
                       label: str, min_years: float = 0.0, rolling: bool = False) -> list[dict]:
    rows = []
    for f in funds.values():
        if (end - start) / 365.25 + 0.01 < min_years:
            continue
        if f.first > start + 45 or f.last < end - 45:
            continue
        m = fund_metrics(f, start, end, doms)
        if not m:
            continue
        limit = 0.10 if f.asset == "Debt" else 0.50
        if m["max_jump"] > limit * 100.0:
            continue
        m["window"] = label
        m["full_window"] = f.first <= start + 45
        if rolling and label in ("10Y", "7Y"):
            m["roll3"] = rolling_consistency(f, end, doms, 3.0)
        rows.append(m)
    return rows


def monthly_navs(f: Fund, start: int, end: int) -> dict[tuple[int, int], float]:
    lo = bisect.bisect_left(f.days, start)
    hi = bisect.bisect_right(f.days, end)
    out = {}
    for di, nv in zip(f.days[lo:hi], f.navs[lo:hi]):
        out[(d(di).year, d(di).month)] = nv
    return out


def portfolio_metrics(weights: dict[str, float], funds: dict[str, Fund], start: int, end: int,
                      doms: list[int], amount: float = 1000.0) -> dict | None:
    """Twice-monthly SIP across funds at fixed weights, plus a monthly-return risk proxy."""
    common = None
    series = {}
    for c, w in weights.items():
        if w <= 0:
            continue
        f = funds[c]
        mn = monthly_navs(f, start, end)
        if len(mn) < 12 or f.first > start + 45:
            return None
        series[c] = mn
        keys = set(mn)
        common = keys if common is None else (common & keys)
    if not common or len(common) < 12:
        return None
    months_sorted = sorted(common)
    # monthly weighted return proxy (constant-weight, monthly rebalanced index)
    mret = []
    for a, b in zip(months_sorted, months_sorted[1:]):
        r = 0.0
        for c, w in weights.items():
            if w > 0:
                r += w * (series[c][b] / series[c][a] - 1.0)
        mret.append(r)
    vol = statistics.pstdev(mret) * math.sqrt(12) * 100.0 if len(mret) > 2 else 0.0
    idx = [100.0]
    for r in mret:
        idx.append(idx[-1] * (1 + r))
    peak = -1e18
    mdd = 0.0
    for v in idx:
        peak = max(peak, v)
        mdd = min(mdd, v / peak - 1.0)
    mdd *= 100.0

    # actual cashflows: every fund purchase is booked on the NAV date it used.
    # Aggregate by date so XIRR still sees a few hundred flows, not 1,200.
    units = {c: 0.0 for c in weights}
    invested = 0.0
    by_day = {}
    n_inst = 0
    for y, m in months(d(start), d(end)):
        for dom in doms:
            target = day(dt.date(y, m, min(dom, last_day_of_month(y, m))))
            total = 0.0
            for c, w in weights.items():
                if w <= 0:
                    continue
                f = funds[c]
                i = bisect.bisect_left(f.days, target)
                if i >= len(f.days):
                    continue
                bd = f.days[i]
                bdate = d(bd)
                if (bdate.year, bdate.month) != (y, m) or bd < start or bd > end:
                    continue
                price = f.navs[i]
                if price <= 0:
                    continue
                amt = amount * w
                units[c] += amt / price
                total += amt
                by_day[bd] = by_day.get(bd, 0.0) - amt
            if total:
                invested += total
                n_inst += 1
    cfs = sorted(by_day.items())
    terminal = 0.0
    for c, w in weights.items():
        if w <= 0:
            continue
        f = funds[c]
        i = bisect.bisect_right(f.days, end) - 1
        if i < 0:
            return None
        terminal += units[c] * f.navs[i]
    r = xirr(cfs + [(end, terminal)]) if n_inst >= 2 else None
    return {
        "xirr": None if r is None else round(r * 100, 2),
        "vol": round(vol, 2),
        "mdd": round(mdd, 2),
        "n_inst": n_inst,
        "invested": round(invested, 2),
        "value": round(terminal, 2),
        "abs_pct": round((terminal / invested - 1) * 100, 2) if invested else None,
        "ratio": round((r * 100) / vol, 3) if r is not None and vol > 0 else None,
        "mdd_ratio": round((r * 100) / abs(mdd), 3) if r is not None and mdd < 0 else None,
    }

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="pipeline/cache/nav.sqlite")
    ap.add_argument("--out", default="analysis/out")
    ap.add_argument("--days", nargs="+", type=int, default=[1, 15])
    ap.add_argument("--amount", type=float, default=1000.0)
    ap.add_argument("--end", help="YYYY-MM-DD; default latest NAV in store")
    ap.add_argument("--min-years", type=float, default=7.0)
    ap.add_argument("--top", type=int, default=25)
    ap.add_argument("--random", type=int, default=120000)
    ap.add_argument("--objective", choices=("ratio", "score"), default="ratio",
                    help="ratio = highest SIP XIRR / volatility; score = XIRR-vol with drawdown/category adjustments")
    ap.add_argument("--basket-asset", choices=("growth", "equity", "all"), default="growth",
                    help="equity: Equity/Hybrid/Index only; all: include debt and credit risk")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    funds, max_day = load_funds(args.db, 0)
    end = day(dt.date.fromisoformat(args.end)) if args.end else max_day
    print(f"universe: {len(funds)} Direct Growth schemes with a NAV in the last 45 days")
    print(f"as of: {d(end)}  | SIP days: {args.days}")
    load_series(args.db, funds)
    print("daily series loaded")

    windows = []
    for yrs, label in ((10, "10Y"), (7, "7Y"), (5, "5Y"), (3, "3Y")):
        start = end - int(round(yrs * 365.25))
        windows.append((label, start))

    all_rows = {}
    for label, start in windows:
        rows = metrics_for_window(funds, start, end, args.days, label, min_years=0.0)
        # score fields
        for r in rows:
            if r["xirr"] is not None and r["vol_monthly"] > 0:
                r["rr_vol"] = round(r["xirr"] / r["vol_monthly"], 3)
                r["sharpe"] = round((r["xirr"] - RISK_FREE) / r["vol_monthly"], 3)
            else:
                r["rr_vol"] = r["sharpe"] = None
            r["rr_mdd"] = round(r["xirr"] / abs(r["mdd"]), 3) if r["xirr"] is not None and r["mdd"] < 0 else None
        all_rows[label] = rows
        rows.sort(key=lambda r: (r["sharpe"] is not None, r["sharpe"] or -999), reverse=True)
        # rolling consistency is expensive; only the report's shortlist needs it
        for r in rows[: max(args.top * 3, 60)]:
            r["roll3"] = rolling_consistency(funds[r["code"]], end, args.days, 3.0)
        with open(os.path.join(args.out, f"fund_metrics_{label}.csv"), "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else [])
            w.writeheader()
            w.writerows(rows)
        print(f"{label}: {len(rows)} funds with a full window")
        for r in rows[: args.top]:
            print(f"  {r['sharpe']:>6.2f}  {r['xirr']:>6.2f}%  vol {r['vol_monthly']:>5.1f}%  "
                  f"mdd {r['mdd']:>6.1f}%  {r['category'][:26]:26} {r['name'][:60]}")

    # ---- candidate pool for the basket -----------------------------------
    # Top 2 per category on the 10Y risk-adjusted score, restricted to a sensible
    # long-term set: equity, hybrid and index funds; no sectoral/thematic.
    primary = all_rows["10Y"]
    by_cat = {}
    for r in primary:
        if r["category"] in ("Sectoral / Thematic Fund",):
            continue
        if not (r["category"].endswith("Fund") or r["category"] in ("ELSS", "Index Fund", "ETF")):
            continue
        if r["sharpe"] is None:
            continue
        f = funds[r["code"]]
        if args.basket_asset == "growth":
            # a real growth sleeve: no arbitrage/equity-savings funds, which win
            # a low-volatility contest but are not what a 10-year SIP is for
            if f.category not in GROWTH_CATEGORIES:
                continue
        elif args.basket_asset == "equity":
            # broader equity + hybrid set, including low-volatility hybrids
            if f.asset not in ("Equity", "Hybrid") and f.category != "Index Fund":
                continue
        by_cat.setdefault(r["category"], []).append(r)
    candidates = []
    for cat, rows in by_cat.items():
        rows.sort(key=lambda r: r["sharpe"], reverse=True)
        candidates.extend(rows[:2])
    print(f"basket candidates ({args.basket_asset}): {len(candidates)} funds across {len(by_cat)} categories")

    # ---- optimize weights ------------------------------------------------
    # 5-6 funds, each 5-30%, max 2 per category. Objective rewards SIP XIRR per
    # unit of monthly volatility, with a drawdown penalty and a small preference
    # for diversified category exposure.
    best = []
    rng = random.Random(42)
    cand_codes = [r["code"] for r in candidates]
    for _ in range(args.random):
        k = rng.choice((5, 6))
        picked = rng.sample(cand_codes, min(k, len(cand_codes)))
        # cap 2 per category
        cc = {}
        ok = True
        max_per_cat = 1 if args.basket_asset == "growth" else 2
        for c in picked:
            cat = funds[c].category
            cc[cat] = cc.get(cat, 0) + 1
            if cc[cat] > max_per_cat:
                ok = False
                break
        if not ok:
            continue
        # random weights via exponential draws, projected to bounds
        raw = [rng.expovariate(1.0) for _ in picked]
        s = sum(raw)
        w = {c: x / s for c, x in zip(picked, raw)}
        if max(w.values()) > 0.30 or min(w.values()) < 0.05:
            continue
        m = portfolio_metrics(w, funds, windows[0][1], end, args.days, args.amount)
        if not m or m["xirr"] is None or m["vol"] <= 0:
            continue
        # return floor: a growth basket must still clear a real equity hurdle
        floor = 14.0 if args.basket_asset == "growth" else 12.0
        if m["xirr"] < floor:
            continue
        mdd_pen = max(0.0, (abs(m["mdd"]) - 35.0) * 0.03)
        cats = len({funds[c].category for c in w})
        if args.basket_asset == "growth" and cats < 3:
            continue
        score = (m["xirr"] - RISK_FREE) / m["vol"] - mdd_pen + 0.01 * cats
        best.append((score, w, m))
    best.sort(key=lambda x: x[0], reverse=True)
    if args.objective == "ratio":
        ranked = sorted(best, key=lambda x: (x[2]["ratio"] or 0), reverse=True)
    else:
        ranked = best
    print(f"evaluated {len(best)} valid portfolios; best score {best[0][0]:.3f}" if best else "no valid portfolio")

    report = ["# SIP basket backtest", ""]
    report.append(f"- As of: **{d(end)}**")
    report.append(f"- SIP schedule: **twice a month on the {', '.join(map(str, args.days))}** "
                  f"(first NAV on/after each date)")
    report.append(f"- Risk-free hurdle: **{RISK_FREE}%**")
    report.append(f"- Universe: {len(funds)} active Direct Growth schemes")
    report.append("")
    for label, _ in windows:
        rows = all_rows[label]
        report.append(f"## {label} window ({len(rows)} funds)")
        report.append("")
        report.append("| Rank | Fund | Category | SIP XIRR | Vol | Max DD | Sharpe | XIRR/Vol |")
        report.append("|---:|---|---|---:|---:|---:|---:|---:|")
        for i, r in enumerate(rows[: args.top], 1):
            report.append(
                f"| {i} | {r['name']} | {r['category']} | {r['xirr']:.2f}% | "
                f"{r['vol_monthly']:.1f}% | {r['mdd']:.1f}% | {r['sharpe']:.2f} | {r['rr_vol']:.2f} |"
            )
        report.append("")
    if best:
        score, w, m = ranked[0]
        report.append(f"## Recommended basket (10Y, twice-monthly SIP, objective={args.objective})")
        report.append("")
        report.append("| Fund | Category | Weight |")
        report.append("|---|---|---:|")
        for c, wt in sorted(w.items(), key=lambda x: -x[1]):
            f = funds[c]
            report.append(f"| {f.name} | {f.category} | {wt*100:.1f}% |")
        report.append("")
        report.append(f"- Portfolio SIP XIRR: **{m['xirr']:.2f}%**")
        report.append(f"- Monthly volatility: **{m['vol']:.2f}%**")
        report.append(f"- Max drawdown: **{m['mdd']:.2f}%**")
        report.append(f"- XIRR / volatility: **{(m['xirr'])/m['vol']:.2f}**")
        report.append(f"- Instalments: {m['n_inst']}")
        report.append("")
        # validate on shorter windows
        report.append("### Same basket, shorter windows")
        report.append("")
        report.append("| Window | SIP XIRR | Vol | Max DD | XIRR/Vol |")
        report.append("|---|---:|---:|---:|---:|")
        for label, start in windows[1:]:
            mm = portfolio_metrics(w, funds, start, end, args.days, args.amount)
            if mm:
                report.append(f"| {label} | {mm['xirr']:.2f}% | {mm['vol']:.2f}% | "
                              f"{mm['mdd']:.2f}% | {mm['ratio']:.2f} |")
        report.append("")
        with open(os.path.join(args.out, "basket.json"), "w") as fh:
            json.dump({
                "as_of": d(end).isoformat(),
                "sip_days": args.days,
                "risk_free": RISK_FREE,
                "basket_asset": args.basket_asset,
                "weights": {funds[c].name: round(wt, 4) for c, wt in w.items()},
                "codes": w,
                "portfolio": m,
                "top_alternatives": [
                    {"score": round(s, 4),
                     "weights": {funds[c].name: round(wt, 4) for c, wt in ww.items()},
                     "metrics": mm}
                    for s, ww, mm in ranked[1:6]
                ],
            }, fh, indent=2)
    with open(os.path.join(args.out, "report.md"), "w") as fh:
        fh.write("\n".join(report))
    print(f"wrote {args.out}/report.md, basket.json and per-window CSVs")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
