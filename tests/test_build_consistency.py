"""Invariants over the built consistency payload.

Run after `python -m pipeline.cli build`. Skips cleanly when dist is absent.
"""
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")


def finite(x):
    return x is not None and isinstance(x, (int, float)) and math.isfinite(x)


def test_category_metrics_and_budget():
    if not os.path.isdir(os.path.join(DIST, "data", "cat")):
        print("SKIP built-payload audit (no dist)")
        return
    meta = json.load(open(os.path.join(DIST, "data", "meta.json")))
    assert "methodology" in meta and "benchmark_sources" in meta
    total_delta = 0
    max_delta = 0
    for fn in os.listdir(os.path.join(DIST, "data", "cat")):
        path = os.path.join(DIST, "data", "cat", fn)
        d = json.load(open(path))
        cur = os.path.getsize(path)
        for s in d["schemes"]:
            rt = s.get("rt")
            assert isinstance(rt, dict), (fn, s["c"], "missing rt")
            if "c" in rt:
                assert len(rt["c"]) == 5 and len(rt["d"]) == 3 and len(rt["x"]) == 5
                for m in rt["c"]:
                    if m:
                        assert len(m) == 3 and m[1] <= m[2]
                        if m[0] is not None:
                            assert finite(m[0]) and 0 <= m[0] <= 100 and m[2] >= 104
                for m in rt["d"]:
                    if m and m[0] is not None:
                        assert 0 <= m[0] <= 100 and m[2] >= 30
                if rt.get("ul"):
                    u = rt["ul"]
                    assert len(u) == 4
                    if u[0] is not None:
                        assert 0 <= u[0] <= 100 and u[1] >= 52
                for x in rt["x"]:
                    if x:
                        assert all(finite(v) for v in x)
            else:
                assert rt.get("q"), (fn, s["c"], "missing reason for empty rt")
            if "ix" in s:
                ix = s["ix"]
                if ix and not ix.get("q"):
                    for field in ("te", "td"):
                        if field in ix:
                            assert len(ix[field]) == 5
                            assert all(v is None or finite(v) for v in ix[field])
            # strip new fields for the exact additive payload delta
            s.pop("rt", None); s.pop("ix", None)
        base = len(json.dumps(d, separators=(",", ":")).encode())
        delta = cur - base
        total_delta += delta
        max_delta = max(max_delta, delta)
        assert delta <= 150 * 1024, (fn, delta)
        # restore is unnecessary; file on disk untouched
    assert max_delta <= 150 * 1024
    # series files: rt + ix + rs, numeric sanity
    ser_delta = 0
    for fn in os.listdir(os.path.join(DIST, "data", "s")):
        path = os.path.join(DIST, "data", "s", fn)
        d = json.load(open(path))
        cur = os.path.getsize(path)
        assert "rt" in d, fn
        rs = d.get("rs") or {}
        for k, v in rs.items():
            if v.get("n"):
                for q in ("p10", "p50", "p90", "min", "max"):
                    assert finite(v.get(q)), (fn, k, q)
                assert v["min"] <= v["p10"] <= v["p50"] <= v["p90"] <= v["max"]
        for k in ("rt", "ix", "rs"):
            d.pop(k, None)
        base = len(json.dumps(d, separators=(",", ":")).encode())
        ser_delta += cur - base
    bench = sum(os.path.getsize(os.path.join(DIST, "data", "bench", f))
                for f in os.listdir(os.path.join(DIST, "data", "bench")))
    total = total_delta + ser_delta + bench
    assert total <= 4 * 1024 * 1024, total
    print(f"PASS built payload: category +{total_delta/1024:.0f} KB, series +{ser_delta/1024:.0f} KB, "
          f"bench +{bench/1024:.0f} KB, total +{total/1024:.0f} KB; max category {max_delta/1024:.0f} KB")


if __name__ == "__main__":
    test_category_metrics_and_budget()
    print("\nOK")
