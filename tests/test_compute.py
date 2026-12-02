"""Return-validity guards.

Run: python3 tests/test_compute.py

The bug this guards against: AMFI history contains a new fund's pre-launch NAV
(10 -> 1000) and segregated-portfolio revaluations. A plain return calculation
turns those into impossible alpha and corrupts the rank of every peer in the
category.
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pipeline.compute import has_discontinuity  # noqa: E402


def test_jump_detection():
    normal = [(0, 10.0), (1, 10.02), (2, 10.01), (3, 10.05)]
    launch = [(0, 10.0127), (1, 1001.3989), (2, 1001.5), (3, 1002.0)]
    split = [(0, 100.0), (1, 50.0), (2, 50.1)]
    debt_creep = [(0, 100.0), (1, 100.08), (2, 100.16)]
    debt_event = [(0, 100.0), (1, 112.0), (2, 112.1)]

    assert not has_discontinuity(normal)
    assert has_discontinuity(launch)
    assert has_discontinuity(split)
    assert not has_discontinuity(debt_creep, 0.10)
    assert has_discontinuity(debt_event, 0.10)
    print("PASS discontinuities are rejected; ordinary and debt noise is kept")


if __name__ == "__main__":
    test_jump_detection()
