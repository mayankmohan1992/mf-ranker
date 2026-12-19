"""Benchmark map, official TRI ingestion and proxy resolution.

Official sources only:
  * NiftyIndices' own historical Total Returns Index endpoint (`/Backpage`)
    supplies Nifty 100 / LargeMidcap 250 / Midcap 150 and the common tracked
    Nifty indices.
  * When an official TRI series is unavailable, a category benchmark can fall
    back to the longest-history Direct-Growth index fund tracking that index.
    The proxy source is recorded per benchmark and per metric, never hidden.

The benchmark table is part of the compacted NAV store so builds work offline
from the state branch. `update_official()` is idempotent and incremental.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

API = "https://www.niftyindices.com/Backpage/getHistoricaldataDBtoString"
CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache", "bench")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

# key -> label, NiftyIndices index name, and (for active-category benchmarks)
# the existing rgroup label(s) of Direct-Growth index funds that can proxy it.
BENCHMARK_DEFS = {
    "nifty100": {"label": "Nifty 100 TRI", "nifty": "NIFTY 100", "proxy": ("Nifty 100",)},
    "nifty100_lowvol30": {"label": "Nifty 100 Low Volatility 30 TRI", "nifty": "NIFTY 100 LOW VOLATILITY 30", "proxy": ()},
    "nifty_largemidcap250": {"label": "Nifty LargeMidcap 250 TRI", "nifty": "NIFTY LARGEMIDCAP 250", "proxy": ("Nifty Largemidcap 250", "Nifty LargeMidcap 250")},
    "nifty500_multicap": {"label": "Nifty 500 Multicap 50:25:25 TRI", "nifty": "NIFTY 500 MULTICAP 50:25:25", "proxy": ()},
    "nifty200": {"label": "Nifty 200 TRI", "nifty": "NIFTY 200", "proxy": ("Nifty 200",)},
    "nifty_midcap150": {"label": "Nifty Midcap 150 TRI", "nifty": "NIFTY MIDCAP 150", "proxy": ("Nifty Midcap 150",)},
    "nifty_midcap150_quality30": {"label": "Nifty Midcap 150 Quality 30 TRI", "nifty": "NIFTY MIDCAP 150 QUALITY 30", "proxy": ()},
    "nifty_smallcap250_quality50": {"label": "Nifty Smallcap 250 Quality 50 TRI", "nifty": "NIFTY SMALLCAP 250 QUALITY 50", "proxy": ()},
    "crisil_hybrid_65_35_aggressive": {"label": "CRISIL Hybrid 65:35 Aggressive Index", "nifty": None, "proxy": ()},
    # tracked-index series for index funds / ETFs
    "nifty50": {"label": "Nifty 50 TRI", "nifty": "NIFTY 50", "proxy": ()},
    "nifty_next50": {"label": "Nifty Next 50 TRI", "nifty": "NIFTY NEXT 50", "proxy": ()},
    "nifty500": {"label": "Nifty 500 TRI", "nifty": "NIFTY 500", "proxy": ()},
    "nifty_midcap100": {"label": "Nifty Midcap 100 TRI", "nifty": "NIFTY MIDCAP 100", "proxy": ()},
    "nifty_smallcap250": {"label": "Nifty Smallcap 250 TRI", "nifty": "NIFTY SMALLCAP 250", "proxy": ()},
    "nifty_smallcap50": {"label": "Nifty Smallcap 50 TRI", "nifty": "NIFTY SMALLCAP 50", "proxy": ()},
    "nifty_smallcap100": {"label": "Nifty Smallcap 100 TRI", "nifty": "NIFTY SMALLCAP 100", "proxy": ()},
    "nifty_bank": {"label": "Nifty Bank TRI", "nifty": "NIFTY BANK", "proxy": ()},
    "nifty_psu_bank": {"label": "Nifty PSU Bank TRI", "nifty": "NIFTY PSU BANK", "proxy": ()},
    "nifty_private_bank": {"label": "Nifty Private Bank TRI", "nifty": "NIFTY PRIVATE BANK", "proxy": ()},
    "nifty_it": {"label": "Nifty IT TRI", "nifty": "NIFTY IT", "proxy": ()},
    "nifty_pharma": {"label": "Nifty Pharma TRI", "nifty": "NIFTY PHARMA", "proxy": ()},
    "nifty_healthcare": {"label": "Nifty Healthcare TRI", "nifty": "NIFTY HEALTHCARE", "proxy": ()},
    "nifty_auto": {"label": "Nifty Auto TRI", "nifty": "NIFTY AUTO", "proxy": ()},
    "nifty_fmcg": {"label": "Nifty FMCG TRI", "nifty": "NIFTY FMCG", "proxy": ()},
    "nifty_metal": {"label": "Nifty Metal TRI", "nifty": "NIFTY METAL", "proxy": ()},
    "nifty_energy": {"label": "Nifty Energy TRI", "nifty": "NIFTY ENERGY", "proxy": ()},
    "nifty_infrastructure": {"label": "Nifty Infrastructure TRI", "nifty": "NIFTY INFRASTRUCTURE", "proxy": ()},
    "nifty_total_market": {"label": "Nifty Total Market TRI", "nifty": "NIFTY TOTAL MARKET", "proxy": ()},
    "nifty_cpse": {"label": "Nifty CPSE TRI", "nifty": "NIFTY CPSE", "proxy": ()},
    "nifty_pse": {"label": "Nifty PSE TRI", "nifty": "NIFTY PSE", "proxy": ()},
    "nifty_india_defence": {"label": "Nifty India Defence TRI", "nifty": "NIFTY INDIA DEFENCE", "proxy": ()},
    "nifty_india_manufacturing": {"label": "Nifty India Manufacturing TRI", "nifty": "NIFTY INDIA MANUFACTURING", "proxy": ()},
    "nifty_india_consumption": {"label": "Nifty India Consumption TRI", "nifty": "NIFTY INDIA CONSUMPTION", "proxy": ()},
    "nifty200_quality30": {"label": "Nifty 200 Quality 30 TRI", "nifty": "NIFTY200 QUALITY 30", "proxy": ()},
    "nifty200_momentum30": {"label": "Nifty 200 Momentum 30 TRI", "nifty": "NIFTY200 MOMENTUM 30", "proxy": ()},
    "nifty_midsmall_healthcare": {"label": "Nifty Midsmall Healthcare TRI", "nifty": "NIFTY MIDSMALL HEALTHCARE", "proxy": ()},
    "nifty_realty": {"label": "Nifty Realty TRI", "nifty": "NIFTY REALTY", "proxy": ()},
}

CATEGORY_BENCH = {
    "Large Cap Fund": {"primary": "nifty100", "alternates": ["nifty100_lowvol30"]},
    "Contra Fund": {"primary": "nifty100", "alternates": ["nifty100_lowvol30"]},
    "Dividend Yield Fund": {"primary": "nifty100", "alternates": ["nifty100_lowvol30"]},
    "ELSS": {"primary": "nifty100", "alternates": ["nifty100_lowvol30"]},
    "Flexi Cap Fund": {"primary": "nifty_largemidcap250", "alternates": ["nifty500_multicap", "nifty200"]},
    "Multi Cap Fund": {"primary": "nifty_largemidcap250", "alternates": ["nifty500_multicap", "nifty200"]},
    "Focused Fund": {"primary": "nifty_largemidcap250", "alternates": ["nifty500_multicap", "nifty200"]},
    "Large & Mid Cap Fund": {"primary": "nifty_largemidcap250", "alternates": ["nifty500_multicap", "nifty200"]},
    "Value Fund": {"primary": "nifty_largemidcap250", "alternates": ["nifty500_multicap", "nifty200"]},
    "Mid Cap Fund": {"primary": "nifty_midcap150", "alternates": ["nifty_midcap150_quality30"]},
    # deliberate: freefincal judges small caps against the mid-cap index
    "Small Cap Fund": {"primary": "nifty_midcap150", "alternates": ["nifty_midcap150_quality30", "nifty_smallcap250_quality50"]},
    "Aggressive Hybrid Fund": {
        "primary": "crisil_hybrid_65_35_aggressive",
        "fallback": "nifty100",
        "alternates": ["nifty100"],
        "fallback_flag": True,
    },
    "Sectoral / Thematic Fund": {"primary": "nifty_largemidcap250", "alternates": ["nifty100_lowvol30"]},
}

# existing benchmark_group() labels -> benchmark key. No fallback for index funds:
# an unknown tracked index gets no benchmark (reason no_bench).
INDEX_GROUP_BENCH = {
    "nifty 50": "nifty50",
    "nifty next 50": "nifty_next50",
    "nifty 100": "nifty100",
    "nifty 200": "nifty200",
    "nifty 500": "nifty500",
    "nifty midcap 150": "nifty_midcap150",
    "nifty smallcap 250": "nifty_smallcap250",
    "nifty bank": "nifty_bank",
    "nifty psu bank": "nifty_psu_bank",
    "nifty private bank": "nifty_private_bank",
    "nifty it": "nifty_it",
    "nifty pharma": "nifty_pharma",
    "nifty healthcare": "nifty_healthcare",
    "nifty auto": "nifty_auto",
    "nifty fmcg": "nifty_fmcg",
    "nifty metal": "nifty_metal",
    "nifty energy": "nifty_energy",
    "nifty infrastructure": "nifty_infrastructure",
    "nifty midcap 100": "nifty_midcap100",
    "nifty smallcap 50": "nifty_smallcap50",
    "nifty smallcap 100": "nifty_smallcap100",
    "nifty total market": "nifty_total_market",
    "nifty cpse": "nifty_cpse",
    "nifty pse": "nifty_pse",
    "nifty india defence": "nifty_india_defence",
    "nifty india manufacturing": "nifty_india_manufacturing",
    "nifty india consumption": "nifty_india_consumption",
    "nifty 200 quality 30": "nifty200_quality30",
    "nifty 200 momentum 30": "nifty200_momentum30",
    "nifty midsmall healthcare": "nifty_midsmall_healthcare",
    "nifty largemidcap 250": "nifty_largemidcap250",
    "nifty realty": "nifty_realty",
}

DEBT_REASON = "not_rated_debt"
UNMAPPED_REASON = "unmapped_category"


def index_key_for_group(group: str | None):
    return INDEX_GROUP_BENCH.get((group or "").strip().lower())


def normalize_index_name(name: str | None):
    """Normalise an AMFI/NSE benchmark label to our benchmark key (or None).

    For the later AMFI benchmark-name ingestion path: strips the common
    "TRI", "Total Return Index", "Index" words and punctuation before the
    exact group lookup. Never guesses a different index.
    """
    import re
    n = (name or "").strip().lower()
    n = re.sub(r"\b(total\s+returns?\s+index|tri|index\s+fund|index|returns?)\b", " ", n)
    n = re.sub(r"[^a-z0-9]+", " ", n).strip()
    return INDEX_GROUP_BENCH.get(n)


def resolve_scheme(meta: dict):
    """Return (benchmark_key, fallback_flag) for a scheme.

    Index funds/ETFs use only the tracked index (no category fallback).
    Active categories use the category map; Aggressive Hybrid falls back to
    Nifty 100 and is flagged. Everything else returns (None, reason).
    """
    cat = meta.get("category") or ""
    if cat in ("Index Fund", "ETF"):
        key = index_key_for_group(meta.get("rgroup"))
        return (key, False) if key else (None, "no_bench")
    if cat in CATEGORY_BENCH:
        entry = CATEGORY_BENCH[cat]
        primary = entry.get("primary")
        pdef = BENCHMARK_DEFS.get(primary)
        if pdef and (pdef.get("nifty") or pdef.get("proxy")):
            return primary, False
        fb = entry.get("fallback")
        if fb in BENCHMARK_DEFS:
            return fb, bool(entry.get("fallback_flag"))
        return None, "no_bench"
    if meta.get("asset") == "Debt":
        return None, DEBT_REASON
    return None, UNMAPPED_REASON


def required_keys(schemes):
    keys = set()
    for s in schemes:
        if s.get("last_day") is None:
            continue
        key, _ = resolve_scheme(s)
        if key:
            keys.add(key)
        # Aggressive Hybrid's planned fallback must be fetched too.
        if s.get("category") == "Aggressive Hybrid Fund":
            keys.add("nifty100")
    return sorted(k for k in keys if k in BENCHMARK_DEFS)


def parse_tri_payload(data):
    """NiftyIndices TR JSON -> [(day, Total Returns Index)]."""
    rows = []
    for r in data.get("data") or []:
        try:
            d = dt.datetime.strptime(r.get("TRIDate", ""), "%d %b %Y").date()
            level = float(str(r.get("Total Returns Index", "")).replace(",", ""))
        except (ValueError, TypeError):
            continue
        rows.append(((d - dt.date(1970, 1, 1)).days, level))
    rows.sort()
    return rows


def _fetch_one(key: str, name: str, start: dt.date, end: dt.date):
    payload = {
        "cinfo": "{'name':'%s','startDate':'%s','endDate':'%s','historicaltype':'0','DataType':'TR'}"
                 % (name, start.strftime("%m-%d-%Y"), end.strftime("%m-%d-%Y"))
    }
    body = json.dumps(payload).encode()
    req = urllib.request.Request(API, data=body, headers={
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": UA,
        "Referer": "https://www.niftyindices.com/",
    })
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                raw = resp.read()
            data = json.loads(raw)
            rows = parse_tri_payload(data)
            if not rows:
                raise ValueError("empty TRI series")
            rows.sort()
            os.makedirs(CACHE_DIR, exist_ok=True)
            with open(os.path.join(CACHE_DIR, key + ".json"), "w") as fh:
                json.dump({"key": key, "name": name, "fetched_at": dt.datetime.utcnow().isoformat(timespec="seconds") + "Z",
                           "rows": rows}, fh, separators=(",", ":"))
            return rows
        except Exception as exc:  # noqa: BLE001 - network failure is reported, then retried
            last = exc
            time.sleep(1 + 2 * attempt)
    raise RuntimeError(f"TRI fetch failed for {key} ({name}): {last}")


def update_official(store, keys=None, workers: int = 4) -> dict:
    """Fetch missing/current official TRI rows into `benchmark`.

    Returns {'updated': {key: n_rows}, 'failed': {key: error}}. Never raises
    for a single benchmark: category benchmarks can still use a proxy and
    index funds without a series fall back to no_bench.
    """
    max_day = store.max_day()
    min_day = store.min_day()
    if max_day is None:
        return {"updated": {}, "failed": {}}
    end = dt.date(1970, 1, 1) + dt.timedelta(days=max_day)
    floor = dt.date(1970, 1, 1) + dt.timedelta(days=min_day)
    keys = keys or required_keys(list(store.schemes()))
    jobs = []
    for key in keys:
        d = BENCHMARK_DEFS.get(key)
        if not d or not d.get("nifty"):
            continue
        bounds = store.benchmark_bounds(key)
        if bounds and bounds[1] >= max_day - 1:
            # already current to the latest NAV date (weekends/holidays keep this honest)
            continue
        start = floor
        if bounds:
            start = max(floor, (dt.date(1970, 1, 1) + dt.timedelta(days=bounds[1])) - dt.timedelta(days=7))
        jobs.append((key, d["nifty"], start, end))

    updated, failed = {}, {}
    if not jobs:
        return {"updated": updated, "failed": failed}
    retrieved = dt.datetime.utcnow().isoformat(timespec="seconds") + "Z"

    def work(job):
        key, name, start, finish = job
        try:
            rows = _fetch_one(key, name, start, finish)
            return key, rows, None
        except Exception as exc:  # noqa: BLE001
            return key, None, str(exc)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for key, rows, err in pool.map(work, jobs):
            if err:
                failed[key] = err
                continue
            store.upsert_benchmark(
                [(key, day, level, "official_tri", retrieved) for day, level in rows]
            )
            updated[key] = len(rows)
    return {"updated": updated, "failed": failed}


def _sample_levels(points, grid, max_stale=7):
    """Last level on/before each grid day, if it is within max_stale days."""
    out = [None] * len(grid)
    j = 0
    last = None
    last_day = None
    for i, g in enumerate(grid):
        while j < len(points) and points[j][0] <= g:
            last_day, last = points[j]
            j += 1
        if last is not None and last_day is not None and g - last_day <= max_stale:
            out[i] = last
    return out


def _official_grid(store, key, grid, end_day):
    bounds = store.benchmark_bounds(key)
    if not bounds or bounds[1] < end_day - 7:
        return None
    return _sample_levels(store.benchmark_points(key), grid, 7), bounds


def _proxy_grid(store, key, schemes, suspect, grid):
    """Longest-history Direct-Growth index fund tracking this index."""
    groups = BENCHMARK_DEFS[key].get("proxy") or ()
    if not groups:
        return None
    want = {g.strip().lower() for g in groups}
    cands = [
        s for s in schemes
        if s.get("plan") == "Direct" and s.get("category") == "Index Fund"
        and (s.get("rgroup") or "").strip().lower() in want
        and s.get("code") not in suspect
        and s.get("first_day") is not None and s.get("last_day") is not None
    ]
    if not cands:
        return None
    # prefer live schemes, then the longest recorded history
    live_cut = max(s["last_day"] for s in cands) - 45
    cands.sort(key=lambda s: (1 if s["last_day"] >= live_cut else 0,
                              (s["last_day"] - s["first_day"]), s["code"]), reverse=True)
    for s in cands:
        pts = store.series_of(s["code"])
        if pts:
            levels = _sample_levels(pts, grid, 7)
            if any(v is not None for v in levels):
                return levels, s["code"]
    return None


def build_bench_data(store, grid, keys, schemes, suspect, end_day):
    """Resolve benchmark levels and provenance, official TRI first, proxy second."""
    out = {}
    for key in keys:
        d = BENCHMARK_DEFS.get(key)
        if not d:
            continue
        official = _official_grid(store, key, grid, end_day)
        if official is not None:
            levels, bounds = official
            out[key] = {
                "key": key, "label": d["label"], "levels": levels,
                "source": "official_tri", "bs": "off", "proxy_code": None,
                "retrieved_at": bounds[3], "rows": bounds[2],
                "n": sum(1 for v in levels if v is not None),
            }
            continue
        proxy = _proxy_grid(store, key, schemes, suspect, grid)
        if proxy is not None:
            levels, code = proxy
            out[key] = {
                "key": key, "label": d["label"], "levels": levels,
                "source": "index_fund_nav_proxy", "bs": "prx", "proxy_code": code,
                "retrieved_at": None, "rows": None,
                "n": sum(1 for v in levels if v is not None),
            }
    return out
