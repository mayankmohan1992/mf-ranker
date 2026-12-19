"""State compaction must be lossless for BOTH product samplers.

Run: python3 tests/test_state.py

The bug this guards against: the `state` branch kept only Friday rows for
history older than 45 days. The ranking table reads the last row on/before each
Friday, so that was fine. The SIP grid buys the first row on/after each chosen
day (1, 5, 10, 15, 25), so a CI build was silently buying at the wrong NAV or
skipping months. This test packs a synthetic daily store, unpacks it, and
requires the SIP plan, calendar years and weekly NAV samples to be identical.
"""
import datetime as dt
import gzip
import os
import shutil
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pipeline import sip, compute  # noqa: E402
from pipeline.store import EPOCH, Store, unpack  # noqa: E402


def _seed(db_path: str, years: int = 4) -> tuple[list[tuple[int, float]], int]:
    st = Store(db_path)
    start = dt.date(2022, 1, 3)
    end = start + dt.timedelta(days=int(365.25 * years))
    pts = []
    nav = 10.0
    day = start
    i = 0
    while day <= end:
        # weekdays only, plus deliberate holiday gaps to exercise "first NAV on/after"
        holiday = ((day.day == 26 and day.month in (1, 5, 8))
                   or ((day - start).days % 137 == 0 and day != start))
        if day.weekday() < 5 and not holiday:
            nav *= 0.99975 if i % 11 == 0 else 1.00065
            pts.append(((day - EPOCH).days, round(nav, 6)))
            i += 1
        day += dt.timedelta(days=1)
    first, last = pts[0][0], pts[-1][0]
    st.db.execute(
        "INSERT INTO schemes VALUES (?,?,?,?,?,?,?,?,?,?)",
        ("999999", "Synthetic Test Fund - Direct Plan - Growth", "Test AMC",
         "Open Ended Schemes(Equity Scheme - Large Cap Fund)", "Large Cap Fund",
         "Equity", "Direct", "", first, last),
    )
    st.db.executemany("INSERT INTO nav VALUES (?,?,?)", [(c, d, n) for c, (d, n) in
                                                        zip(["999999"] * len(pts), pts)])
    st.db.execute("INSERT INTO benchmark VALUES (?,?,?,?,?)",
                  ("synthetic_bench", last, 123.45, "official_tri", "2026-01-01T00:00:00Z"))
    st.db.commit()
    st.close()
    return pts, last


def _series(db_path: str) -> list[tuple[int, float]]:
    con = sqlite3.connect(db_path)
    rows = con.execute("SELECT day, nav FROM nav WHERE code='999999' ORDER BY day").fetchall()
    con.close()
    return rows


def test_packed_state_keeps_sip_and_rank_samples():
    work = tempfile.mkdtemp(prefix="mf-state-")
    try:
        full = os.path.join(work, "full.sqlite")
        packed = os.path.join(work, "packed.sqlite")
        state = os.path.join(work, "state.sqlite.gz")
        pts, end = _seed(full)
        st = Store(full)
        st.pack(state, keep_daily_days=45, keep_years=3.0)
        st.close()
        assert os.path.getsize(state) > 0
        assert unpack(state, packed)

        a, b = _series(full), _series(packed)
        assert len(a) == len(pts)
        assert len(b) < len(a), "packing did not drop any rows; test is not exercising compaction"

        # 1. SIP grid, including weekends/holidays in the target dates
        pa = sip.plan(a, end)
        pb = sip.plan(b, end)
        assert pa == pb, "SIP plan differs between full and packed state"
        assert sip.calendar_years(a, end) == sip.calendar_years(b, end)

        # 2. weekly "as of" NAV samples used by the charts
        grid = compute._weekly_grid(end, compute.NAV_SERIES_WEEKS)
        assert compute._sample(a, grid) == compute._sample(b, grid)

        # 3. benchmark table is carried with the state
        con = sqlite3.connect(packed)
        assert con.execute("SELECT key,level,source FROM benchmark").fetchone() == ("synthetic_bench", 123.45, "official_tri")
        con.close()
        print(f"ok: packed state is SIP-, rank- and benchmark-lossless "
              f"({len(a)} -> {len(b)} rows, {os.path.getsize(state)/1e6:.2f} MB)")
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    test_packed_state_keeps_sip_and_rank_samples()
