"""Rolling-consistency metric tests — synthetic weekly series plus a real check.

Run: python3 tests/test_rolling.py

Guards:
  * wins/n exact and up + down + flat == all valid windows
  * flat-window exclusion from up/down
  * null (never 0%) below minimum window counts
  * gaps/discontinuity counted and skipped
  * no average of rolling returns anywhere
  * independent brute-force 3Y rc on one real fund when the store is present
"""
import bisect
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pipeline import consistency as C  # noqa: E402


def make_grid(weeks, start=17348):
    return [start + 7 * i for i in range(weeks)]


def level_series(grid, annual, start=100.0):
    """Deterministic geometric weekly series at an annual CAGR %."""
    return [start * (1.0 + annual / 100.0) ** ((d - grid[0]) / 365.25) for d in grid]


def test_exact_wins_and_invariant():
    grid = make_grid(420)
    fund = level_series(grid, 15)
    bench = level_series(grid, 10)
    valid, sk = C.rolling_windows(fund, bench, grid, 1)
    assert len(valid) >= 104
    assert sk["short_history"] > 0 and sk["gap"] == 0
    assert all(rf > rb for rf, rb in valid), "constant 15% fund must beat constant 10% index"

    rt, audit = C.active_metrics(fund, bench, grid)
    score, wins, n = rt["c"][0]
    assert score == 100.0 and wins == n == len(valid)
    # up + down + flat == valid windows
    up = sum(1 for _, rb in valid if rb > 0)
    dn = sum(1 for _, rb in valid if rb < 0)
    flat = sum(1 for _, rb in valid if rb == 0)
    assert up + dn + flat == len(valid)
    assert rt["u"][0][2] == up and rt["d"][0][2] == dn
    assert rt["u"][0][1] == up and rt["d"][0][1] == dn
    assert rt["c"][0][2] == up + dn + flat
    assert rt["p"][0] is not None and len(rt["p"][0]) == 5
    assert "mean" not in rt and "avg" not in rt
    print("PASS exact wins/n, flat exclusion, up+down+flat == valid")


def test_flat_and_down_benchmarks():
    grid = make_grid(420)
    fund = level_series(grid, 8)
    flat = [100.0] * len(grid)
    rt, audit = C.active_metrics(fund, flat, grid)
    valid, _ = C.rolling_windows(fund, flat, grid, 1)
    assert all(rb == 0 for _, rb in valid)
    assert rt["u"][0][2] == 0 and rt["d"][0][2] == 0, "zero-return windows are neither up nor down"
    assert rt["u"][0][0] is None and rt["d"][0][0] is None
    assert rt["c"][0][2] == len(valid)

    down = level_series(grid, -10)
    fdown = level_series(grid, -3)
    rt2, _ = C.active_metrics(fdown, down, grid)
    assert rt2["u"][0][2] == 0 and rt2["d"][0][2] > 0
    assert rt2["d"][0][1] == rt2["d"][0][2], "fund fell less than a falling benchmark every time"
    print("PASS flat windows excluded; down-capture denominator works")


def test_minimum_window_nulls():
    grid = make_grid(150)  # < 104 valid 1Y windows
    fund = level_series(grid, 12)
    bench = level_series(grid, 10)
    rt, audit = C.active_metrics(fund, bench, grid)
    assert rt["c"][0][0] is None, "score must be null under 104 windows, not 0%"
    assert rt["c"][0][1] <= rt["c"][0][2]
    assert rt["p"][0] is None
    assert rt["q"] == "insufficient_windows"
    short = [abs(x) for x in rt["c"][0][:1] if x is not None]
    assert not short
    print("PASS score null below minimum window count with reason")


def test_gap_and_discontinuity_are_skipped_and_counted():
    grid = make_grid(420)
    fund = level_series(grid, 15)
    bench = level_series(grid, 10)
    broken = list(fund)
    for i in range(200, 210):
        broken[i] = None
    rt, audit = C.active_metrics(broken, bench, grid)
    assert audit["skipped"]["gap"] > 0, "missing weekly points must be counted as gap"
    assert rt["c"][0][2] < 420

    rt2, audit2 = C.active_metrics(fund, bench, grid, suspect=True)
    assert audit2["skipped"]["discontinuity"] == len(grid) * 5 or audit2["skipped"]["discontinuity"] > 0
    assert rt2["q"] == "insufficient_windows"
    assert all(x is None or x[0] is None for x in rt2["c"])
    print("PASS gap and discontinuity windows skipped and counted")


def test_ulcer_and_excess():
    grid = make_grid(420)
    # fund earns more with a smaller drawdown; benchmark has a mid-path crash
    fund = [100 * (1.13 ** ((d - grid[0]) / 365.25)) for d in grid]
    bench = []
    for d in grid:
        x = 100 * (1.10 ** ((d - grid[0]) / 365.25))
        if 340 <= (d - grid[0]) / 7 <= 410:
            x *= 0.78
        bench.append(x)
    rt, _ = C.active_metrics(fund, bench, grid)
    assert rt["ul"][0] is not None
    assert rt["ul"][0][0] is not None and 0 <= rt["ul"][0][0] <= 100
    assert rt["ul"][0][1] >= 52
    assert rt["ul"][0][2] <= rt["ul"][0][3]
    assert rt["x"][0] is not None and len(rt["x"][0]) == 2
    print("PASS Ulcer comparison and trailing excess return/risk")


def _raw_rc_reference(fund, bench, grid, years):
    """Independent brute-force 3Y rc (no consistency helpers)."""
    wins = n = 0
    for i in range(len(grid)):
        target = grid[i] - round(365.25 * years)
        j = bisect.bisect_right(grid, target) - 1
        if j < 0:
            continue
        if any(fund[k] is None for k in range(j, i + 1)):
            continue
        if fund[i] is None or fund[j] is None or bench[i] is None or bench[j] is None:
            continue
        days = grid[i] - grid[j]
        rf = ((fund[i] / fund[j]) ** (365.25 / days) - 1) * 100
        rb = ((bench[i] / bench[j]) ** (365.25 / days) - 1) * 100
        n += 1
        if rf > rb:
            wins += 1
    return wins, n


def test_real_fund_bruteforce():
    db = os.path.join(ROOT, "pipeline", "cache", "nav.sqlite")
    if not os.path.exists(db):
        print("SKIP real brute-force (no local store)")
        return
    from pipeline import benchmarks, compute
    from pipeline.store import Store
    st = Store(db)
    if st.db.execute("SELECT count(*) FROM benchmark").fetchone()[0] == 0:
        st.close()
        print("SKIP real brute-force (benchmark table empty; run pipeline.cli benchmarks)")
        return
    end = st.max_day()
    grid = compute._weekly_grid(end, compute.NAV_SERIES_WEEKS)
    schemes = list(st.schemes())
    # first active large-cap Direct scheme with a full 3Y record
    s = next((x for x in schemes if x["category"] == "Large Cap Fund" and x["plan"] == "Direct"
              and x["last_day"] >= end - 45 and x["first_day"] <= end - 1200), None)
    assert s is not None
    key, _ = benchmarks.resolve_scheme(s)
    assert key
    bd = benchmarks.build_bench_data(st, grid, [key], schemes, set(st.suspects()), end)[key]
    fund = compute._sample(st.series_of(s["code"]), grid, 7)
    bench = bd["levels"]
    rt, _ = C.active_metrics(fund, bench, grid)
    got = rt["c"][2]  # 3Y
    wins, n = _raw_rc_reference(fund, bench, grid, 3)
    want = round(100.0 * wins / n, 1) if n >= 104 else None
    assert got[1] == wins and got[2] == n, f"wins/n mismatch {got} vs {wins}/{n}"
    assert (got[0] is None and want is None) or abs(got[0] - want) <= 0.1
    print(f"PASS real 3Y rc brute-force: {s['code']} {wins}/{n} = {got[0]}% (benchmark {key})")
    st.close()


if __name__ == "__main__":
    test_exact_wins_and_invariant()
    test_flat_and_down_benchmarks()
    test_minimum_window_nulls()
    test_gap_and_discontinuity_are_skipped_and_counted()
    test_ulcer_and_excess()
    test_real_fund_bruteforce()
    print("\nOK")
