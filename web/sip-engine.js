/* SIP engine for the advanced simulator.
 *
 * The default grid above the fold is built from exact daily NAVs by
 * pipeline/sip.py. This engine drives the "advanced" panel with any start date,
 * day, frequency and step-up. It uses the per-scheme weekly NAV series the
 * detail modal already downloads (`s._series.nav`), so a custom schedule buys at
 * the first weekly close on/after the chosen date. That is transparently
 * labelled in the UI as a weekly-NAV approximation.
 *
 * No dependencies. Loaded as a plain script in the browser and via
 * `require()` in tests/test_sip_engine.js.
 */
(function (root) {
  'use strict';

  const DAY = 86400000;

  function parseISO(s) {
    if (s instanceof Date) return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()));
    const p = String(s).slice(0, 10).split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  }

  function iso(date) {
    return date.toISOString().slice(0, 10);
  }

  function dayNumber(date) {
    return Math.round(date.getTime() / DAY);
  }

  function daysInMonth(y, m) {
    return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  }

  function firstOnOrAfter(times, target) {
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo < times.length ? lo : -1;
  }

  function lastOnOrBefore(times, target) {
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  function xirr(cfs) {
    if (!cfs || cfs.length < 2) return null;
    const t0 = cfs[0][0];
    const span = cfs[cfs.length - 1][0] - t0;
    if (span <= 0) return null;

    function npv(r) {
      let s = 0;
      for (let i = 0; i < cfs.length; i++) {
        s += cfs[i][1] / Math.pow(1 + r, (cfs[i][0] - t0) / 365);
      }
      return s;
    }
    function dnpv(r) {
      let s = 0;
      for (let i = 0; i < cfs.length; i++) {
        const e = (cfs[i][0] - t0) / 365;
        s += -e * cfs[i][1] / Math.pow(1 + r, e + 1);
      }
      return s;
    }

    let r = 0.12;
    for (let i = 0; i < 50; i++) {
      const f = npv(r), fd = dnpv(r);
      if (!isFinite(f) || !isFinite(fd) || fd === 0) break;
      if (Math.abs(f) < 1e-6) return r;
      const next = r - f / fd;
      if (!isFinite(next) || next <= -0.9999 || next > 10) break;
      if (Math.abs(next - r) < 1e-10) return next;
      r = next;
    }

    let lo = -0.9999, hi = 10;
    let flo = npv(lo), fhi = npv(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
    for (let i = 0; i < 160; i++) {
      const mid = (lo + hi) / 2;
      const fm = npv(mid);
      if (Math.abs(fm) < 1e-7) return mid;
      if (flo * fm <= 0) { hi = mid; fhi = fm; }
      else { lo = mid; flo = fm; }
    }
    return (lo + hi) / 2;
  }

  /**
   * @param {object} opts
   *   dates: ISO strings, ascending (weekly NAV grid)
   *   navs: numbers aligned with dates; null/0 means no NAV
   *   start, end: ISO dates
   *   monthly: base instalment
   *   day: 1..28
   *   frequency: 1, 3, 6, 12 months
   *   stepUpPct: annual increase applied every 12 months
   *   lumpsum: initial one-time amount
   */
  function simulate(opts) {
    const dates = opts.dates.slice();
    const navs = opts.navs.slice();
    const times = dates.map((s) => parseISO(s).getTime());
    const start = parseISO(opts.start);
    const end = parseISO(opts.end);
    const startMs = start.getTime(), endMs = end.getTime();
    if (!(startMs <= endMs)) return null;

    const monthly = Math.max(0, Number(opts.monthly) || 0);
    const day = Math.max(1, Math.min(28, Number(opts.day) || 1));
    const day2 = Math.max(1, Math.min(28, Number(opts.day2) || 15));
    const frequency = [0, 1, 3, 6, 12].includes(Number(opts.frequency)) ? Number(opts.frequency) : 1;
    const step = Math.max(0, Number(opts.stepUpPct) || 0) / 100;
    const lumpsum = Math.max(0, Number(opts.lumpsum) || 0);

    const installments = [];
    const cashflows = [];
    let units = 0;
    let invested = 0;

    // initial lumpsum: buy the first available NAV on/after the start date.
    // startBuyIdx is kept even when there is no lumpsum, so the SIP-vs-lumpsum
    // comparison still has a start NAV to work with.
    const startBuyIdx = firstOnOrAfter(times, startMs);
    if (lumpsum > 0 && startBuyIdx >= 0 && dates[startBuyIdx] <= iso(end)) {
      const price = navs[startBuyIdx];
      if (price > 0) {
        units += lumpsum / price;
        invested += lumpsum;
        cashflows.push([dayNumber(parseISO(dates[startBuyIdx])), -lumpsum]);
        installments.push({
          date: dates[startBuyIdx], amount: lumpsum, nav: price,
          units: lumpsum / price, kind: 'lumpsum',
        });
      }
    }

    const y0 = start.getUTCFullYear(), m0 = start.getUTCMonth();
    const yEnd = end.getUTCFullYear(), mEnd = end.getUTCMonth();
    const chart = [];
    const finalCharts = [];

    let monthIndex = 0;
    for (let y = y0, m = m0; y < yEnd || (y === yEnd && m <= mEnd);) {
      const isScheduleMonth = frequency === 0 || monthIndex % frequency === 0;
      if (isScheduleMonth) {
        const doms = frequency === 0 ? [...new Set([day, day2])] : [day];
        for (const dom of doms) {
          const targetDate = new Date(Date.UTC(y, m, Math.min(dom, daysInMonth(y, m))));
          const targetMs = targetDate.getTime();
          if (targetMs < startMs || targetMs > endMs) continue;
          const i = firstOnOrAfter(times, targetMs);
          if (i < 0) continue;
          const buy = parseISO(dates[i]);
          // Do not silently buy in the next month when this month had no NAV.
          if (buy.getUTCFullYear() !== y || buy.getUTCMonth() !== m || !(navs[i] > 0)) continue;
          const stepIndex = Math.floor(monthIndex / 12);
          const amount = monthly * Math.pow(1 + step, stepIndex);
          if (!(amount > 0)) continue;
          units += amount / navs[i];
          invested += amount;
          cashflows.push([dayNumber(buy), -amount]);
          installments.push({
            date: dates[i], amount, nav: navs[i],
            units: amount / navs[i], kind: 'sip',
          });
        }
      }

      // month-end portfolio value for the chart
      const monthEnd = new Date(Date.UTC(y, m + 1, 0));
      const valMs = Math.min(monthEnd.getTime(), endMs);
      const vi = lastOnOrBefore(times, valMs);
      if (vi >= 0 && navs[vi] > 0) {
        chart.push({
          date: iso(new Date(Math.min(valMs, parseISO(dates[vi]).getTime()))),
          invested: +invested.toFixed(2),
          value: +(units * navs[vi]).toFixed(2),
        });
      }

      monthIndex++;
      if (m === 11) { y++; m = 0; } else { m++; }
    }

    const endIdx = lastOnOrBefore(times, endMs);
    if (endIdx < 0 || navs[endIdx] <= 0) return null;
    const endNav = navs[endIdx];
    const value = units * endNav;
    const lastChart = chart.length ? chart[chart.length - 1] : null;
    if (!lastChart || lastChart.date !== iso(end)) {
      chart.push({ date: iso(end), invested: +invested.toFixed(2), value: +value.toFixed(2) });
    }
    const cfs = cashflows.concat([[dayNumber(parseISO(dates[endIdx])), value]]);
    const rate = xirr(cfs);

    // one row per calendar year (last chart point in each year)
    const years = [];
    const byYear = {};
    chart.forEach((p) => {
      const y = p.date.slice(0, 4);
      byYear[y] = p;
    });
    Object.keys(byYear).sort().forEach((y) => years.push({
      year: y,
      invested: byYear[y].invested,
      value: byYear[y].value,
    }));

    let startNav = null;
    if (startBuyIdx >= 0 && navs[startBuyIdx] > 0) startNav = navs[startBuyIdx];

    return {
      installments,
      chart,
      years,
      invested,
      value,
      gain: value - invested,
      xirr: rate === null ? null : rate * 100,
      n: installments.filter((x) => x.kind === 'sip').length,
      lumpsum,
      startNav,
      endNav,
      start: iso(start),
      end: iso(end),
      monthly,
      day,
      day2,
      frequency,
      stepUpPct: step * 100,
      avgCost: units > 0 ? invested / units : null,
      units,
    };
  }

  /** Required monthly SIP to reach `target` given the same schedule and lumpsum. */
  function goalSeek(opts, target) {
    if (!(target > 0)) return null;
    const zero = simulate(Object.assign({}, opts, { monthly: 0 }));
    const base = simulate(Object.assign({}, opts, { monthly: 1000 }));
    if (!zero || !base) return null;
    const slope = (base.value - zero.value) / 1000;
    if (!(slope > 0)) return null;
    return Math.max(0, (target - zero.value) / slope);
  }

  /** What the total invested would have become as one lumpsum at the start. */
  function lumpsumEquivalent(result) {
    if (!result || !result.startNav || !result.endNav) return null;
    return result.invested * (result.endNav / result.startNav);
  }

  const API = { simulate, goalSeek, lumpsumEquivalent, xirr, parseISO, iso };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.SIPEngine = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
