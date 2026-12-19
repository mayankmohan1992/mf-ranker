"""Benchmark map / TRI parsing / proxy resolution tests.

Run: python3 tests/test_benchmarks.py
"""
import os
import shutil
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pipeline import benchmarks as B  # noqa: E402
from pipeline.store import Store  # noqa: E402


def test_map_covers_intended_categories():
    expected = {
        "Large Cap Fund", "Contra Fund", "Dividend Yield Fund", "ELSS",
        "Flexi Cap Fund", "Multi Cap Fund", "Focused Fund", "Large & Mid Cap Fund",
        "Value Fund", "Mid Cap Fund", "Small Cap Fund", "Aggressive Hybrid Fund",
        "Sectoral / Thematic Fund",
    }
    assert set(B.CATEGORY_BENCH) == expected
    assert B.CATEGORY_BENCH["Small Cap Fund"]["primary"] == "nifty_midcap150"
    assert B.CATEGORY_BENCH["Sectoral / Thematic Fund"]["primary"] == "nifty_largemidcap250"
    for entry in B.CATEGORY_BENCH.values():
        for k in [entry.get("primary"), entry.get("fallback")] + entry.get("alternates", []):
            if k:
                assert k in B.BENCHMARK_DEFS, k
    print("PASS category map covers the intended categories")


def test_resolution_precedence_and_fallback():
    assert B.resolve_scheme({"category": "Large Cap Fund"}) == ("nifty100", False)
    assert B.resolve_scheme({"category": "ELSS"}) == ("nifty100", False)
    assert B.resolve_scheme({"category": "Flexi Cap Fund"}) == ("nifty_largemidcap250", False)
    assert B.resolve_scheme({"category": "Mid Cap Fund"}) == ("nifty_midcap150", False)
    assert B.resolve_scheme({"category": "Small Cap Fund"}) == ("nifty_midcap150", False)
    assert B.resolve_scheme({"category": "Aggressive Hybrid Fund"}) == ("nifty100", True)
    assert B.resolve_scheme({"category": "Index Fund", "rgroup": "Nifty 50"}) == ("nifty50", False)
    assert B.resolve_scheme({"category": "ETF", "rgroup": "Nifty Next 50"}) == ("nifty_next50", False)
    assert B.resolve_scheme({"category": "Index Fund", "rgroup": "Other Index / ETF"}) == (None, "no_bench")
    assert B.resolve_scheme({"category": "Liquid Fund", "asset": "Debt"}) == (None, "not_rated_debt")
    assert B.resolve_scheme({"category": "Fund of Funds", "asset": "Other"}) == (None, "unmapped_category")
    print("PASS benchmark resolution: index group, category default, fallback, reasons")


def test_required_keys_includes_fallback():
    schemes = [
        {"category": "Aggressive Hybrid Fund", "plan": "Direct", "last_day": 20807,
         "rgroup": "", "asset": "Hybrid"},
        {"category": "Index Fund", "plan": "Direct", "last_day": 20807,
         "rgroup": "Nifty Next 50", "asset": "Other"},
    ]
    keys = B.required_keys(schemes)
    assert "nifty100" in keys and "nifty_next50" in keys
    print("PASS required keys include Aggressive Hybrid's planned Nifty 100 fallback")


def test_official_benchmark_name_normalisation():
    assert B.normalize_index_name("NIFTY 50 TRI") == "nifty50"
    assert B.normalize_index_name("Nifty Midcap 150 Total Return Index") == "nifty_midcap150"
    assert B.normalize_index_name("NIFTY LARGEMIDCAP 250") == "nifty_largemidcap250"
    assert B.normalize_index_name("S&P 500 TRI") is None
    assert B.normalize_index_name("Unrecognised Index") is None
    print("PASS official benchmark-name normalisation fixtures")


def test_tri_payload_parser():
    data = {"data": [
        {"TRIDate": "01 Dec 2026", "Total Returns Index": "39376.92"},
        {"TRIDate": "30 Nov 2026", "Total Returns Index": "38,000.5"},
        {"TRIDate": "bad", "Total Returns Index": "1"},
        {"TRIDate": "29 Nov 2026", "Total Returns Index": "-"},
    ]}
    rows = B.parse_tri_payload(data)
    assert len(rows) == 2 and rows[0][1] == 38000.5 and rows[1][1] == 39376.92
    print("PASS NiftyIndices TRI payload parsing (dates, commas, malformed rows)")


def test_proxy_is_longest_history():
    tmp = tempfile.mkdtemp(prefix="mf-bench-")
    try:
        path = os.path.join(tmp, "nav.sqlite")
        st = Store(path)
        rows = [
            ("900001", "Long Index Fund", "AMC", "sec", "Index Fund", "Other", "Direct", "Nifty Midcap 150", 20000, 20807),
            ("900002", "Short Index Fund", "AMC", "sec", "Index Fund", "Other", "Direct", "Nifty Midcap 150", 20500, 20807),
            ("900003", "Not The Index", "AMC", "sec", "Index Fund", "Other", "Direct", "Nifty 50", 19000, 20807),
        ]
        st.db.executemany("INSERT INTO schemes VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
        grid = [20000 + 7 * i for i in range(60)]
        for code in ("900001", "900002", "900003"):
            st.db.executemany("INSERT INTO nav(code,day,nav) VALUES (?,?,?)",
                              [(code, d, 10 + i * 0.01) for i, d in enumerate(grid)])
        st.db.commit()
        schemes = list(st.schemes())
        levels, code = B._proxy_grid(st, "nifty_midcap150", schemes, set(), grid)
        assert code == "900001", code
        assert levels and len(levels) == len(grid)
        # official_grid is absent, so build_bench_data picks the proxy and labels it
        bd = B.build_bench_data(st, grid, ["nifty_midcap150"], schemes, set(), 20807)
        assert bd["nifty_midcap150"]["source"] == "index_fund_nav_proxy"
        assert bd["nifty_midcap150"]["proxy_code"] == "900001"
        st.close()
        print("PASS proxy pick is the longest-history Direct index fund tracking the index")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    test_map_covers_intended_categories()
    test_resolution_precedence_and_fallback()
    test_required_keys_includes_fallback()
    test_official_benchmark_name_normalisation()
    test_tri_payload_parser()
    test_proxy_is_longest_history()
    print("\nOK")
