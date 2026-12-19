"""Pipeline entry points.

  python -m pipeline.cli backfill --years 10   # one-time / self-healing full history
  python -m pipeline.cli daily                 # today's NAVAll into the store
  python -m pipeline.cli build                 # store -> dist/ (static site)
  python -m pipeline.cli state-unpack          # restore DB from state branch archive
  python -m pipeline.cli state-pack            # archive DB for state branch
  python -m pipeline.cli all                   # backfill if needed + daily + build
"""
from __future__ import annotations

import argparse
import concurrent.futures as futures
import datetime as dt
import gzip
import os
import sys
import time

from . import amfi, benchmarks, categories, compute
from .store import Store, from_day, unpack

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "pipeline", "cache")
RAW = os.path.join(CACHE, "raw")
DB = os.path.join(CACHE, "nav.sqlite")
STATE = os.path.join(CACHE, "state.sqlite.gz")
DIST = os.path.join(ROOT, "dist")


def _raw_path(lo: dt.date) -> str:
    return os.path.join(RAW, lo.strftime("%Y-%m") + ".txt.gz")


def _load_span(lo: dt.date, hi: dt.date, workers_ref=None) -> str:
    path = _raw_path(lo)
    if os.path.exists(path):
        with gzip.open(path, "rt", errors="ignore") as fh:
            return fh.read()
    text = amfi.fetch_history(lo, hi)
    os.makedirs(RAW, exist_ok=True)
    tmp = path + ".tmp"
    with gzip.open(tmp, "wt", compresslevel=6) as fh:
        fh.write(text)
    os.replace(tmp, path)
    return text


def backfill(years: float = 10.0, workers: int = 6, quiet: bool = False) -> None:
    end = dt.date.today()
    start = end - dt.timedelta(days=int(365.25 * years))
    spans = list(amfi.month_spans(start, end))
    t0 = time.time()
    print(f"backfill: {len(spans)} month chunks {spans[0][0]} .. {spans[-1][1]}", flush=True)
    st = Store(DB)
    done = 0

    def work(span):
        lo, hi = span
        return lo, _load_span(lo, hi)

    with futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for lo, text in pool.map(work, spans):
            kept = st.ingest(amfi.parse(text))
            done += 1
            if not quiet and (done % 5 == 0 or done == len(spans)):
                print(
                    f"  [{done}/{len(spans)}] {lo:%Y-%m} rows_kept={kept} "
                    f"schemes={st.scheme_count()} navs={st.nav_count()} "
                    f"{time.time()-t0:.0f}s",
                    flush=True,
                )
    st.set_meta("backfill_done", dt.datetime.now().isoformat(timespec="seconds"))
    st.set_meta("backfill_start", start.isoformat())
    st.close()
    print(f"backfill complete in {time.time()-t0:.0f}s", flush=True)


def daily(repair: bool = True) -> None:
    """Ingest today's NAVAll, then heal any gap with the history endpoint.

    NAVAll only carries the *latest* NAV per scheme. If a scheduled run is missed
    (Actions outage, AMFI late publication, laptop asleep), the next run would
    otherwise skip those dates forever. Re-fetch a short recent window and, when
    the store is further behind, the whole gap. Both writes are idempotent.
    """
    st = Store(DB)
    before = st.nav_count()
    text = amfi.fetch_navall()
    rows = list(amfi.parse(text))
    latest = max((r["date"] for r in rows), default=None)
    kept = st.ingest(rows)
    repaired = 0
    if latest is not None:
        latest_day = (latest - dt.date(1970, 1, 1)).days
        max_day = st.max_day()
        lo_day = latest_day - 35
        if max_day is not None:
            lo_day = min(lo_day, max_day + 1)
        lo_day = max(0, lo_day)
        if lo_day <= latest_day and (repair or (max_day is not None and latest_day > max_day)):
            lo = from_day(lo_day)
            print(f"daily: history repair {lo} .. {latest}", flush=True)
            repaired = st.ingest(amfi.parse(amfi.fetch_history(lo, latest)))
        st.set_meta("latest_nav_date", latest.isoformat())
    st.set_meta("last_navall", dt.datetime.now().isoformat(timespec="seconds"))
    try:
        b = benchmarks.update_official(st)
        if b["updated"] or b["failed"]:
            print(f"daily: benchmarks updated={len(b['updated'])} failed={len(b['failed'])}",
                  flush=True)
    except Exception as exc:  # noqa: BLE001 - NAV update must not fail on a benchmark outage
        print(f"daily: benchmark update skipped: {exc}", flush=True)
    after = st.nav_count()
    st.close()
    print(
        f"daily: navall_rows_kept={kept} repair_rows_kept={repaired} "
        f"nav_rows {before} -> {after}",
        flush=True,
    )


def build() -> None:
    st = Store(DB)
    stats = compute.build(st, DIST)
    st.close()
    print(
        f"build: {stats['schemes']} schemes, {stats['dates']} nav dates, "
        f"{stats['categories']} categories, as_of {stats['as_of']}",
        flush=True,
    )
    if "payload_added" in stats:
        print(
            f"build: consistency payload +{stats['payload_added']/1024:.0f} KB total, "
            f"max category {stats['payload_max_category']['file']} "
            f"+{stats['payload_max_category']['bytes']/1024:.0f} KB, "
            f"max scheme {stats['payload_max_scheme']} B",
            flush=True,
        )


def update_benchmarks() -> None:
    st = Store(DB)
    t0 = time.time()
    res = benchmarks.update_official(st)
    st.close()
    print(f"benchmarks: updated={len(res['updated'])} failed={len(res['failed'])} "
          f"in {time.time()-t0:.1f}s", flush=True)
    if res["failed"]:
        print("benchmarks failed: " + ", ".join(res["failed"]), flush=True)


def state_unpack() -> bool:
    ok = unpack(STATE, DB)
    print(f"state-unpack: {'ok' if ok else 'no archive -> full rebuild needed'}", flush=True)
    return ok


def state_pack() -> None:
    st = Store(DB)
    st.pack(STATE)
    st.close()
    print(f"state-pack: {os.path.getsize(STATE)/1e6:.1f} MB", flush=True)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="pipeline")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("backfill")
    b.add_argument("--years", type=float, default=10.0)
    b.add_argument("--workers", type=int, default=6)
    b.add_argument("--quiet", action="store_true")
    d = sub.add_parser("daily")
    d.add_argument("--no-repair", action="store_true",
                   help="skip the recent history re-fetch (faster, but a missed day stays missed)")
    sub.add_parser("build")
    sub.add_parser("benchmarks")
    sub.add_parser("state-unpack")
    sub.add_parser("state-pack")
    a = sub.add_parser("all")
    a.add_argument("--years", type=float, default=10.0)
    a.add_argument("--workers", type=int, default=6)

    args = ap.parse_args(argv)
    os.makedirs(CACHE, exist_ok=True)

    if args.cmd == "backfill":
        backfill(args.years, args.workers, args.quiet)
    elif args.cmd == "daily":
        daily(repair=not args.no_repair)
    elif args.cmd == "build":
        build()
    elif args.cmd == "benchmarks":
        update_benchmarks()
    elif args.cmd == "state-unpack":
        state_unpack()
    elif args.cmd == "state-pack":
        state_pack()
    elif args.cmd == "all":
        st = Store(DB)
        fresh = st.nav_count() == 0
        st.close()
        if fresh:
            backfill(args.years, args.workers)
        daily()
        build()
    return 0


if __name__ == "__main__":
    sys.exit(main())
