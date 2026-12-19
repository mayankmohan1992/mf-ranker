"""Rolling consistency metrics over the weekly Friday NAV grid.

Definitions follow docs/METHODOLOGY-consistency.md:
  * rolling windows 1Y..5Y on the existing Friday grid, CAGR on actual days;
  * only windows whose fund and benchmark resolve within 7 days and whose fund
    path has no missing weekly observation are valid;
  * no mean of rolling returns: quantiles and min/max only;
  * scores are 0..100 win rates with wins/n published, never a single rating.

The compact `rt` block uses positional tenure arrays to stay inside the
category-file payload budget:
  c  [1Y,2Y,3Y,4Y,5Y]  -> [score,wins,n] or null   (all valid windows)
  u  [1Y,3Y,5Y]        -> [score,wins,n] or null   (benchmark up windows)
  d  [1Y,3Y,5Y]        -> [score,wins,n] or null   (benchmark down windows)
  x  [1Y,2Y,3Y,4Y,5Y]  -> [excess_return_pp, excess_vol_pp] or null
  ul [1Y,3Y,5Y]        -> [score,n,median_fund,median_bench] or null
  p  [3Y,5Y]           -> [p10,p50,p90,min,max] or null
"""
from __future__ import annotations

import bisect
import datetime as dt
import statistics

EPOCH = dt.date(1970, 1, 1)


def from_day(n):
    return EPOCH + dt.timedelta(days=int(n))

MIN_RC_WINDOWS = 104
MIN_UP_DOWN = 30
MIN_ULCER_WEEKS = 52
TENURES = (1, 2, 3, 4, 5)
TRIM = (1, 3, 5)
P_TENURES = (3, 5)

REASON_NO_BENCH = "no_bench"
REASON_UNMAPPED = "unmapped_category"
REASON_DEBT = "not_rated_debt"
REASON_ETF = "no_price_series"
REASON_SHORT = "insufficient_windows"


def _cagr(now, then, days):
    if now is None or then is None or then <= 0 or days <= 0:
        return None
    return ((now / then) ** (365.25 / days) - 1.0) * 100.0


def _quantile(vals, q):
    """Linear-interpolated quantile (no external dependency)."""
    if not vals:
        return None
    s = sorted(vals)
    if len(s) == 1:
        return s[0]
    pos = (len(s) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(s) - 1)
    frac = pos - lo
    return s[lo] * (1 - frac) + s[hi] * frac


def _month_map(levels, grid):
    """Last weekly-grid observation in each calendar month."""
    out = {}
    for day, value in zip(grid, levels):
        if value is None:
            continue
        d = from_day(day)
        out[(d.year, d.month)] = (day, float(value))
    return out


def _monthly_returns(levels, grid):
    """[(month-end grid day, monthly return %)] for consecutive months."""
    mm = _month_map(levels, grid)
    keys = sorted(mm)
    out = []
    for a, b in zip(keys, keys[1:]):
        if (b[0] * 12 + b[1]) - (a[0] * 12 + a[1]) != 1:
            continue
        va, vb = mm[a][1], mm[b][1]
        if va > 0:
            out.append((mm[b][0], (vb / va - 1.0) * 100.0))
    return out


def _monthly_pair_stats(fund_levels, bench_levels, grid, end_day, years):
    """TE/TD and excess return/risk inputs over trailing `years`."""
    fm = _monthly_returns(fund_levels, grid)
    bm = _monthly_returns(bench_levels, grid)
    bmap = {d: v for d, v in bm}
    cutoff = end_day - 365.25 * years
    diffs, fr, br = [], [], []
    for d, rv in fm:
        if d <= cutoff or d > end_day or d not in bmap:
            continue
        diffs.append(rv - bmap[d])
        fr.append(rv)
        br.append(bmap[d])
    if len(diffs) < 12:
        return None
    te = statistics.stdev(diffs) * (12 ** 0.5)
    fv = statistics.stdev(fr) * (12 ** 0.5) if len(fr) >= 2 else None
    bv = statistics.stdev(br) * (12 ** 0.5) if len(br) >= 2 else None
    return {
        "te": te,
        "td": None,  # filled by caller using trailing CAGR
        "fvol": fv,
        "bvol": bv,
        "months": len(diffs),
    }


def _trailing_cagr(levels, grid, end_i, years):
    if end_i < 0 or end_i >= len(grid) or levels[end_i] is None:
        return None
    target = grid[end_i] - round(365.25 * years)
    j = bisect.bisect_right(grid, target) - 1
    if j < 0 or levels[j] is None:
        return None
    days = grid[end_i] - grid[j]
    return _cagr(levels[end_i], levels[j], days)


def _missing_prefix(levels):
    pref = [0] * (len(levels) + 1)
    for i, v in enumerate(levels):
        pref[i + 1] = pref[i] + (1 if v is None else 0)
    return pref


def rolling_windows(fund, bench, grid, years, suspect=False):
    """Return (valid [(rf, rb)], skipped {reason: count}) for one tenure."""
    skipped = {"short_history": 0, "gap": 0, "discontinuity": 0}
    if suspect:
        skipped["discontinuity"] = len(grid)
        return [], skipped
    if fund is None or bench is None:
        skipped["gap"] = len(grid)
        return [], skipped
    pref = _missing_prefix(fund)
    first_i = next((k for k, v in enumerate(fund) if v is not None), len(fund))
    target_days = round(365.25 * years)
    out = []
    for i in range(len(grid)):
        j = bisect.bisect_right(grid, grid[i] - target_days) - 1
        if j < 0 or i < first_i or j < first_i:
            skipped["short_history"] += 1
            continue
        if fund[i] is None or fund[j] is None or bench[i] is None or bench[j] is None:
            skipped["gap"] += 1
            continue
        if pref[i + 1] - pref[j] != 0:
            skipped["gap"] += 1
            continue
        days = grid[i] - grid[j]
        rf = _cagr(fund[i], fund[j], days)
        rb = _cagr(bench[i], bench[j], days)
        if rf is None or rb is None:
            skipped["gap"] += 1
            continue
        out.append((rf, rb))
    return out, skipped


def _ulcer_series(levels):
    """13-week rolling Ulcer Index: 100*sqrt(mean(dd^2)), dd=V/running_max-1."""
    out = [None] * len(levels)
    for t in range(12, len(levels)):
        window = levels[t - 12:t + 1]
        if any(v is None for v in window):
            continue
        peak = -1e100
        dd2 = []
        for v in window:
            if v > peak:
                peak = v
            dd2.append((v / peak - 1.0) ** 2)
        out[t] = 100.0 * (sum(dd2) / len(dd2)) ** 0.5
    return out


def _integer_round(v, nd=1):
    return None if v is None else round(v, nd)


def active_metrics(fund, bench, grid, suspect=False):
    """Compute compact arrays for one mapped fund. Returns (metrics, audit)."""
    audit = {"windows": {}, "valid": 0, "skipped": {"short_history": 0, "gap": 0, "discontinuity": 0}}
    c, u, d = [None] * 5, [None] * 3, [None] * 3
    xs = [None] * 5
    p = [None, None]
    ul = [None, None, None]
    ul_f = _ulcer_series(fund)
    ul_b = _ulcer_series(bench)

    for idx, w in enumerate(TENURES):
        wins, skipped = rolling_windows(fund, bench, grid, w, suspect)
        valid = len(wins)
        audit["windows"][w] = {"valid": valid, **skipped}
        audit["valid"] += valid
        for k in skipped:
            audit["skipped"][k] += skipped[k]

        wc = sum(1 for rf, rb in wins if rf > rb)
        c[idx] = [round(100.0 * wc / valid, 1) if valid >= MIN_RC_WINDOWS else None, wc, valid]

        if w in TRIM:
            up = [(rf, rb) for rf, rb in wins if rb > 0]
            dn = [(rf, rb) for rf, rb in wins if rb < 0]
            wu = sum(1 for rf, rb in up if rf > rb)
            wd = sum(1 for rf, rb in dn if rf > rb)
            ui = TRIM.index(w)
            u[ui] = [round(100.0 * wu / len(up), 1) if len(up) >= MIN_UP_DOWN else None, wu, len(up)]
            d[ui] = [round(100.0 * wd / len(dn), 1) if len(dn) >= MIN_UP_DOWN else None, wd, len(dn)]
            # Ulcer: dates t in the last W years with both 13-week UI values
            cutoff = grid[-1] - round(365.25 * w)
            dates = [t for t in range(len(grid)) if grid[t] >= cutoff
                     and ul_f[t] is not None and ul_b[t] is not None]
            tn = len(dates)
            fvals = [ul_f[t] for t in dates]
            bvals = [ul_b[t] for t in dates]
            if tn >= MIN_ULCER_WEEKS:
                uw = sum(1 for f, b in zip(fvals, bvals) if f < b)
                uscore = round(100.0 * uw / tn, 1)
                ul[ui] = [uscore, tn, round(statistics.median(fvals), 2),
                          round(statistics.median(bvals), 2)]
            else:
                ul[ui] = [None, tn, round(statistics.median(fvals), 2) if fvals else None,
                          round(statistics.median(bvals), 2) if bvals else None]

        if w in P_TENURES:
            if valid >= MIN_RC_WINDOWS:
                vals = sorted(rf for rf, _ in wins)
                p[P_TENURES.index(w)] = [
                    round(_quantile(vals, 0.10), 2), round(_quantile(vals, 0.50), 2),
                    round(_quantile(vals, 0.90), 2), round(vals[0], 2), round(vals[-1], 2),
                ]

        # trailing excess return / excess risk
        fi = len(grid) - 1
        rfr = _trailing_cagr(fund, grid, fi, w)
        rbr = _trailing_cagr(bench, grid, fi, w)
        if rfr is not None and rbr is not None:
            st = _monthly_pair_stats(fund, bench, grid, grid[-1], w)
            if st and st["fvol"] is not None and st["bvol"] is not None:
                xs[idx] = [round(rfr - rbr, 2), round(st["fvol"] - st["bvol"], 2)]

    q = None
    if all(x is None or x[0] is None for x in c):
        q = REASON_SHORT
    rt = {"c": c, "u": u, "d": d, "x": xs, "ul": ul, "p": p, "q": q}
    return rt, audit


def index_metrics(fund, bench, grid, suspect=False):
    """TE/TD/rank inputs for an index fund (tenures 1Y..5Y)."""
    te, td = [None] * 5, [None] * 5
    if suspect or fund is None or bench is None:
        return {"te": te, "td": td}
    for idx, w in enumerate(TENURES):
        st = _monthly_pair_stats(fund, bench, grid, grid[-1], w)
        if st is None:
            continue
        fi = len(grid) - 1
        rfr = _trailing_cagr(fund, grid, fi, w)
        rbr = _trailing_cagr(bench, grid, fi, w)
        te[idx] = round(st["te"], 2)
        if rfr is not None and rbr is not None:
            td[idx] = round(rfr - rbr, 2)
    return {"te": te, "td": td}


def attach_index_ranks(ix_by_code, schemes, rgroups):
    """Fill g/rk/rkd/top10 for every index block in place.

    Ranks are within (rgroup, plan), among published index funds with a
    benchmark. TE and TD are ranked separately, both ascending (lower is
    better). top10 is true only when the group has >= 10 members and the fund
    is top-10 on both metrics in every tenure 1Y..5Y.
    """
    by_group = {}
    for code, ix in ix_by_code.items():
        if ix is None:
            continue
        key = (rgroups.get(code) or "", schemes[code]["plan"])
        by_group.setdefault(key, []).append(code)
    for key, codes in by_group.items():
        g = len(codes)
        for code in codes:
            ix_by_code[code]["g"] = g
        for idx in range(5):
            for field, out_field in (("te", "rk"), ("td", "rkd")):
                vals = []
                for code in codes:
                    if ix_by_code[code].get("q"):
                        continue
                    v = ix_by_code[code].get(field, [None] * 5)[idx]
                    if v is not None:
                        vals.append((v, code))
                vals.sort(key=lambda p: (p[0], p[1]))
                for rank, (_, code) in enumerate(vals, start=1):
                    ix_by_code[code].setdefault(out_field, [None] * 5)[idx] = rank
    for code, ix in ix_by_code.items():
        if ix is None or ix.get("q"):
            continue
        te, td = ix.get("te", [None] * 5), ix.get("td", [None] * 5)
        rk, rkd = ix.get("rk", [None] * 5), ix.get("rkd", [None] * 5)
        g = ix.get("g", 0)
        ok = g >= 10 and all(te[i] is not None and td[i] is not None
                             and rk[i] is not None and rkd[i] is not None
                             and rk[i] <= 10 and rkd[i] <= 10 for i in range(5))
        ix["top10"] = bool(ok)
    return ix_by_code


# ---- rolling SIP summary ---------------------------------------------------

def _sip_rolling_window(points, pdays, start_day, end_day, amount=1000.0):
    """One monthly SIP (day 5) from the quarter-start month through end_day."""
    import bisect as _bisect
    from .sip import xirr
    end_d = from_day(end_day)
    start_d = from_day(start_day)
    y, m = start_d.year, start_d.month
    cfs = []
    invested = 0.0
    units = 0.0
    while (y, m) <= (end_d.year, end_d.month):
        mlen = (dt.date(y + (m == 12), 1 if m == 12 else m + 1, 1) - dt.timedelta(days=1)).day
        target = (dt.date(y, m, min(5, mlen)) - EPOCH).days
        i = _bisect.bisect_left(pdays, target)
        if i >= len(pdays):
            break
        bd = pdays[i]
        bdate = from_day(bd)
        if (bdate.year, bdate.month) == (y, m) and bd <= end_day:
            nav = points[i][1]
            if nav and nav > 0:
                units += amount / nav
                invested += amount
                cfs.append((bd, -amount))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    if invested <= 0:
        return None
    k = _bisect.bisect_right(pdays, end_day) - 1
    if k < 0 or points[k][1] <= 0 or end_day - pdays[k] > 45:
        return None
    value = units * points[k][1]
    rate = xirr(cfs + [(pdays[k], value)])
    return None if rate is None else rate * 100.0


def rolling_sip(points, end_day):
    """Quarterly-start rolling SIP XIRR distribution for 3Y, 5Y and 7Y.

    Start months are Jan/Apr/Jul/Oct. Instalments are monthly on day 5, using
    the SIP-day rows the compacted state already keeps. The summary is the
    distribution only (no mean); n<36 is marked short_sample.
    """
    if not points:
        return {}
    pdays = [d for d, _ in points]
    first_day, last_day = pdays[0], pdays[-1]
    out = {}
    for years in (3, 5, 7):
        vals = []
        for y in range(2016, 2030):
            for m in (1, 4, 7, 10):
                start_d = dt.date(y, m, 1)
                start_day = (start_d - EPOCH).days
                end_d = dt.date(y + years, m, 1) - dt.timedelta(days=1)
                end_w = (end_d - EPOCH).days
                if end_w > end_day:
                    continue
                if first_day > start_day or last_day < end_w - 45:
                    continue
                r = _sip_rolling_window(points, pdays, start_day, end_w)
                if r is not None:
                    vals.append(r)
        if not vals and years == 7:
            continue
        if not vals:
            out[f"{years}Y"] = {"n": 0, "q": "short_sample"}
            continue
        vals.sort()
        rec = {
            "n": len(vals),
            "p10": round(_quantile(vals, 0.10), 2),
            "p50": round(_quantile(vals, 0.50), 2),
            "p90": round(_quantile(vals, 0.90), 2),
            "min": round(vals[0], 2),
            "max": round(vals[-1], 2),
            "pos_pct": round(100.0 * sum(1 for v in vals if v > 0) / len(vals), 1),
        }
        if len(vals) < 36:
            rec["q"] = "short_sample"
        out[f"{years}Y"] = rec
    return out


def risk_facts(levels, grid):
    """Volatility and max-drawdown facts for categories that are not rated.

    These are facts, not a score: annualised monthly volatility for 1Y/3Y/5Y
    and peak-to-trough max drawdown for 3Y/5Y on the weekly grid.
    """
    mr = _monthly_returns(levels, grid)
    vols = [None, None, None]
    for j, w in enumerate((1, 3, 5)):
        cutoff = grid[-1] - 365.25 * w
        vals = [r for d, r in mr if d > cutoff and d <= grid[-1]]
        if len(vals) >= 12:
            vols[j] = round(statistics.stdev(vals) * (12 ** 0.5), 2)
    mdds = [None, None]
    for j, w in enumerate((3, 5)):
        target = grid[-1] - round(365.25 * w)
        start = bisect.bisect_right(grid, target) - 1
        if start < 0:
            continue
        window = [v for v in levels[start:] if v is not None]
        if len(window) < 12:
            continue
        peak = -1e100
        mdd = 0.0
        for v in window:
            peak = max(peak, v)
            mdd = min(mdd, v / peak - 1.0)
        mdds[j] = round(mdd * 100.0, 2)
    return {"v": vols, "d": mdds}
