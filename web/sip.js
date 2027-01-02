/* SIP simulator — every number here is precomputed at build time by pipeline/sip.py.
   The browser does no NAV arithmetic: it only scales by the amount the user types,
   because XIRR is money-weighted and independent of the instalment size. */

let SIP_SEL = { si: 1, di: 1 };   // default: 3Y tenure, SIP day 5
let SIP_ADV = { result: null, opts: null, code: null };

function sipMeta() {
  return S.meta.sip || { starts: [1, 3, 5, 10], days: [1, 5, 10, 15, 25], amount: 1000 };
}

const money = (v) => '₹' + Math.round(v).toLocaleString('en-IN');

function sipAmount() {
  const el = $('sipAmt');
  const v = el ? Number(el.value) : 5000;
  return Number.isFinite(v) && v > 0 ? v : 5000;
}

function renderSip(scheme) {
  const s = scheme || (S.cat.schemes.find((x) => x.c === S.sel) || null);
  const grid = $('sipGrid');
  if (!grid) return;
  const meta = sipMeta();
  const data = s && s._series ? s._series.sip : null;

  if (!data) {
    grid.innerHTML = '<tbody><tr><td class="muted">No exact grid data for this scheme.</td></tr></tbody>';
    $('sipResult').textContent = 'This scheme has too little daily NAV history for the exact grid; try Advanced SIP.';
    if ($('sipAdv') && $('sipAdv').open) renderAdvancedSip(s);
    return;
  }

  const med = (S.cat.sipm || {})[S.plan] || null;
  const unit = '';

  let h = '<thead><tr><th class="tl">SIP from</th>';
  meta.days.forEach((d) => { h += `<th class="num">day ${d}</th>`; });
  h += '<th class="num median">peer median</th></tr></thead><tbody>';

  meta.starts.forEach((yrs, si) => {
    h += `<tr><th class="tl">${yrs}Y</th>`;
    meta.days.forEach((d, di) => {
      const x = data.x[si][di];
      const v = data.v[si][di];
      const n = data.n[si][di];
      const f = (data.f && data.f[si][di]) || 0;
      const on = (si === SIP_SEL.si && di === SIP_SEL.di) ? ' on' : '';
      if (x === null || x === undefined) {
        const abs = v === null || v === undefined ? '—' : ((v / 1000 - 1) * 100).toFixed(1) + '%';
        const tip = n ? `${n} instalments · ${abs} absolute` : 'not enough history';
        h += `<td class="num na${on}" data-si="${si}" data-di="${di}" title="${tip}">${abs}</td>`;
      } else {
        const pct = (x / 10).toFixed(1);
        const cls = x >= 0 ? 'pos' : 'neg';
        const late = f > 45 ? ` · starts ${f}d late` : '';
        h += `<td class="num ${cls}${on}" data-si="${si}" data-di="${di}" `
           + `title="${n} instalments, ${((v / 1000 - 1) * 100).toFixed(1)}% absolute${late}">${pct}%</td>`;
      }
    });
    const m = med && med[si] ? med[si][SIP_SEL.di] : null;
    h += `<td class="num median">${m === null || m === undefined ? '—' : (m / 10).toFixed(1) + '%'}</td>`;
    h += '</tr>';
  });
  h += '</tbody>';
  grid.innerHTML = h;

  grid.querySelectorAll('td[data-si]').forEach((td) => {
    td.onclick = () => {
      SIP_SEL = { si: Number(td.dataset.si), di: Number(td.dataset.di) };
      // keep the advanced panel anchored to the grid cell the user just picked
      if ($('sipStartDate')) $('sipStartDate').value = sipStartForYears(meta.starts[SIP_SEL.si]);
      if ($('sipDay')) $('sipDay').value = meta.days[SIP_SEL.di];
      renderSip(s);
    };
  });

  renderSipResult(s);
  if ($('sipAdv') && $('sipAdv').open) renderAdvancedSip(s);
}

function renderSipResult(s) {
  const meta = sipMeta();
  const data = s && s._series ? s._series.sip : null;
  const out = $('sipResult');
  if (!out) return;
  if (!data) return;

  const si = SIP_SEL.si;
  const di = SIP_SEL.di;
  const yrs = meta.starts[si];
  const dom = meta.days[di];
  const x = data.x[si][di];
  const v = data.v[si][di];
  const n = data.n[si][di] || 0;
  const f = (data.f && data.f[si][di]) || 0;
  const amt = sipAmount();
  const invested = amt * n;
  const value = invested * (v === null || v === undefined ? 1 : v / 1000);
  const gain = value - invested;
  const absPct = invested > 0 ? (gain / invested) * 100 : 0;
  const med = ((S.cat.sipm || {})[S.plan] || [[null]])[si];
  const medX = med ? med[di] : null;

  let html = `<div class="siprow"><span class="k">${money(amt)}/month · ${yrs}Y · SIP day ${dom}</span>`;
  html += `<span>${n} instalments · invested <strong>${money(invested)}</strong></span>`;
  html += `<span>value <strong class="pos">${money(value)}</strong>`;
  html += ` <span class="${gain >= 0 ? 'pos' : 'neg'}">(${gain >= 0 ? '+' : ''}${money(gain)}, ${absPct.toFixed(1)}%)</span></span>`;
  if (x !== null && x !== undefined) {
    html += `<span>XIRR <strong class="pos">${(x / 10).toFixed(2)}%</strong></span>`;
    if (medX !== null && medX !== undefined) {
      const better = x >= medX;
      html += `<span class="muted">peer median ${(medX / 10).toFixed(2)}% `
            + `<span class="${better ? 'pos' : 'neg'}">(${better ? 'ahead' : 'behind'} by `
            + `${Math.abs(x / 10 - medX / 10).toFixed(2)}pp)</span></span>`;
    }
  } else {
    html += '<span class="muted">XIRR n/a — window too short to annualise</span>';
  }
  html += '</div>';

  if (f > 45) {
    const days = (S.meta.dates || []).length ? '' : '';
    html += `<div class="warn small">Fund history begins ${f} days after this window opened, so this is `
          + `not a full ${yrs}-year SIP — only ${n} instalments were possible.${days}</div>`;
  }
  out.innerHTML = html;
}


/* ---------------- advanced SIP ----------------
   Exact daily NAVs drive the grid above. The advanced panel uses the weekly
   series already shipped with the detail modal, so it can support any start
   date, frequency, step-up and lumpsum without a 40 MB daily payload. */
function sipStartForYears(years) {
  if (!S.meta || !S.meta.as_of) return '';
  const d = new Date(S.meta.as_of + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() - (Number(years) || 3));
  const iso = d.toISOString().slice(0, 10);
  const first = (S.meta.dates || [])[0] || iso;
  return iso < first ? first : iso;
}

function sipDefaultStart() {
  const meta = sipMeta();
  return sipStartForYears(meta.starts[SIP_SEL.si] || 3);
}

function initSipAdvanced() {
  const adv = $('sipAdv');
  if (!adv) return;
  const q = new URLSearchParams(location.search);
  if (q.get('sipadv') === '1') adv.open = true;
  if (q.get('sipstart')) $('sipStartDate').value = q.get('sipstart');
  if (q.get('sipday')) $('sipDay').value = Math.max(1, Math.min(28, Number(q.get('sipday')) || 5));
  if (q.get('sipday2')) $('sipDay2').value = Math.max(1, Math.min(28, Number(q.get('sipday2')) || 15));
  if (q.get('sipfreq')) $('sipFreq').value = q.get('sipfreq');
  if (q.get('sipstep')) $('sipStep').value = Number(q.get('sipstep')) || 0;
  if (q.get('siplump')) $('sipLump').value = Number(q.get('siplump')) || 0;
  if (q.get('sipgoal')) $('sipGoal').value = Number(q.get('sipgoal')) || 0;
  if (q.get('sipamt')) $('sipAmt').value = Number(q.get('sipamt')) || 5000;

  $('sipCalc').onclick = () => {
    const s = S.cat && S.cat.schemes.find((x) => x.c === S.sel);
    if (s) renderAdvancedSip(s);
  };
  $('sipReset').onclick = () => {
    $('sipStartDate').value = sipDefaultStart();
    $('sipDay').value = 5;
    $('sipFreq').value = '1';
    $('sipStep').value = 0;
    $('sipLump').value = 0;
    $('sipGoal').value = 0;
    const s = S.cat && S.cat.schemes.find((x) => x.c === S.sel);
    if (s) renderAdvancedSip(s);
  };
  $('sipShare').onclick = () => shareAdvancedSip();
  $('sipCsv').onclick = () => downloadAdvancedCsv();
  const syncSecondDay = () => {
    $('sipDay2Wrap').hidden = $('sipFreq').value !== '0';
  };
  $('sipFreq').addEventListener('change', () => { syncSecondDay(); if (adv.open && S.sel) renderAdvancedSip(S.cat.schemes.find((x) => x.c === S.sel)); });
  syncSecondDay();
  $('sipAmt').addEventListener('input', () => {
    if (adv.open && S.sel) {
      const s = S.cat && S.cat.schemes.find((x) => x.c === S.sel);
      if (s) renderAdvancedSip(s);
    }
  });
  adv.addEventListener('toggle', () => {
    if (adv.open && S.sel) {
      const s = S.cat && S.cat.schemes.find((x) => x.c === S.sel);
      if (s) renderAdvancedSip(s);
    }
  });
  window.addEventListener('resize', () => {
    if (adv.open && SIP_ADV.result) drawSipChart($('sipChart'), SIP_ADV.result.chart);
  });
}

function advancedOpts(s) {
  const startEl = $('sipStartDate');
  if (!startEl.value) startEl.value = sipDefaultStart();
  const dates = S.meta.dates || [];
  startEl.min = dates[0] || '';
  startEl.max = S.meta.as_of || '';
  if (startEl.value > S.meta.as_of) startEl.value = S.meta.as_of;
  if (startEl.value < (dates[0] || '')) startEl.value = dates[0];
  return {
    dates,
    navs: s._series.nav,
    start: startEl.value,
    end: S.meta.as_of,
    monthly: sipAmount(),
    day: Number($('sipDay').value) || 5,
    day2: Number($('sipDay2').value) || 15,
    frequency: Number.isFinite(Number($('sipFreq').value)) ? Number($('sipFreq').value) : 1,
    stepUpPct: Number($('sipStep').value) || 0,
    lumpsum: Number($('sipLump').value) || 0,
  };
}

function renderAdvancedSip(s) {
  if (!s || !s._series || !s._series.nav || !window.SIPEngine) return;
  const out = $('sipAdvResult');
  const warn = $('sipAdvWarn');
  if (!out) return;
  const opts = advancedOpts(s);
  let r = null;
  try { r = SIPEngine.simulate(opts); } catch (e) { r = null; }
  if (!r) {
    out.innerHTML = '<span class="muted">No NAV history covers that start date. Pick a later start.</span>';
    warn.hidden = true;
    $('sipYears').innerHTML = '';
    return;
  }
  SIP_ADV = { result: r, opts, code: s.c };
  const goal = Number($('sipGoal').value) || 0;
  const required = goal > 0 ? SIPEngine.goalSeek(opts, goal) : null;
  const lumpEq = SIPEngine.lumpsumEquivalent(r);
  const pct = (v) => v === null || v === undefined ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  const pctAbs = r.invested > 0 ? (r.gain / r.invested) * 100 : 0;
  const firstDate = (S.meta.dates || [])[0] || '';
  const late = opts.start < firstDate;

  warn.hidden = !late;
  if (late) warn.textContent = `This scheme's weekly data starts ${firstDate}; the schedule buys from the first available NAV.`;

  let html = '<div class="sipadv-cards">';
  html += `<div class="sipcard"><span class="lab">SIP XIRR</span><b>${r.xirr === null ? '—' : r.xirr.toFixed(2) + '%'}</b></div>`;
  html += `<div class="sipcard"><span class="lab">Instalments</span><b>${r.n}</b></div>`;
  html += `<div class="sipcard"><span class="lab">Invested</span><b>${money(r.invested)}</b></div>`;
  html += `<div class="sipcard"><span class="lab">Value</span><b class="pos">${money(r.value)}</b></div>`;
  html += `<div class="sipcard"><span class="lab">Gain</span><b class="${r.gain >= 0 ? 'pos' : 'neg'}">${r.gain >= 0 ? '+' : ''}${money(r.gain)}</b></div>`;
  html += `<div class="sipcard"><span class="lab">Absolute</span><b class="${r.gain >= 0 ? 'pos' : 'neg'}">${pct(pctAbs)}</b></div>`;
  html += '</div>';

  html += '<div class="sipadv-lines">';
  const freqLabel = r.frequency === 0 ? 'twice monthly'
    : ({ 1: 'monthly', 3: 'quarterly', 6: 'half-yearly', 12: 'yearly' }[r.frequency] || 'monthly');
  const daysLabel = r.frequency === 0 ? `days ${r.day} + ${r.day2}` : `day ${r.day}`;
  html += `<span>${r.monthly > 0 ? money(r.monthly) : '₹0'} ${freqLabel} · ${daysLabel} · from ${r.start}</span>`;
  if (r.stepUpPct > 0) html += `<span>step-up ${r.stepUpPct.toFixed(0)}%/year</span>`;
  if (r.lumpsum > 0) html += `<span>initial lumpsum ${money(r.lumpsum)}</span>`;
  if (lumpEq !== null) {
    html += `<span>same total as a lumpsum at start: <strong>${money(lumpEq)}</strong>`;
    html += ` <span class="muted">(${pct((lumpEq / r.invested - 1) * 100)} vs SIP)</span></span>`;
  }
  html += '</div>';

  if (goal > 0) {
    html += '<div class="sipgoal">';
    if (required === null) {
      html += `<span class="muted">Goal ${money(goal)}: no positive monthly amount can reach it on this schedule.</span>`;
    } else if (required <= 0) {
      html += `<span class="pos">Goal ${money(goal)} is already covered by the initial lumpsum.</span>`;
    } else {
      html += `<span>To reach <strong>${money(goal)}</strong>: required SIP <strong>${money(required)}</strong> per instalment`;
      html += ` <span class="muted">(current ${money(r.monthly)})</span></span>`;
    }
    html += '</div>';
  }
  out.innerHTML = html;

  drawSipChart($('sipChart'), r.chart);
  renderSipYears(r.years);
}

function renderSipYears(years) {
  const tbl = $('sipYears');
  if (!tbl) return;
  if (!years || !years.length) { tbl.innerHTML = ''; return; }
  let h = '<thead><tr><th class="tl">Year</th><th class="num">Invested</th><th class="num">Value</th><th class="num">Gain</th></tr></thead><tbody>';
  years.forEach((y) => {
    const gain = y.value - y.invested;
    h += `<tr><td class="tl">${y.year}</td><td class="num">${money(y.invested)}</td>`
       + `<td class="num">${money(y.value)}</td><td class="num ${gain >= 0 ? 'pos' : 'neg'}">${gain >= 0 ? '+' : ''}${money(gain)}</td></tr>`;
  });
  h += '</tbody>';
  tbl.innerHTML = h;
}

function shortMoney(v) {
  const a = Math.abs(v);
  if (a >= 1e7) return '₹' + (v / 1e7).toFixed(1) + 'Cr';
  if (a >= 1e5) return '₹' + (v / 1e5).toFixed(1) + 'L';
  if (a >= 1e3) return '₹' + Math.round(v / 1e3) + 'k';
  return '₹' + Math.round(v);
}

function drawSipChart(canvas, points) {
  if (!canvas || !points || !points.length) return;
  const dpr = window.devicePixelRatio || 1;
  const cssH = +(canvas.dataset.h || canvas.getAttribute('height') || 220);
  if (!canvas.dataset.h) canvas.dataset.h = String(cssH);
  canvas.style.height = cssH + 'px';
  const cssW = Math.max(140, canvas.clientWidth || 500);
  const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
  if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const pad = { l: 54, r: 12, t: 10, b: 22 };
  const W = cssW - pad.l - pad.r, H = cssH - pad.t - pad.b;
  const vals = points.flatMap((p) => [p.invested, p.value]).filter((v) => isFinite(v));
  if (!vals.length) return;
  let yMin = Math.min(...vals, 0), yMax = Math.max(...vals);
  if (yMin === yMax) { yMin -= 1; yMax += 1; }
  const span = yMax - yMin;
  if (yMin < 0) yMin -= span * 0.06; else yMin = 0;
  yMax += span * 0.08;
  const xOf = (i) => pad.l + (points.length <= 1 ? W / 2 : (i / (points.length - 1)) * W);
  const yOf = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * H;

  ctx.font = '10px "Geist Mono", ui-monospace, monospace'; ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const v = yMin + ((yMax - yMin) * i) / 4;
    const y = yOf(v);
    ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.l, y + 0.5); ctx.lineTo(pad.l + W, y + 0.5); ctx.stroke();
    ctx.fillStyle = 'rgba(242,241,238,.5)'; ctx.textAlign = 'right';
    ctx.fillText(shortMoney(v), pad.l - 6, y);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = 'rgba(242,241,238,.5)';
  const nLab = Math.min(5, points.length);
  for (let i = 0; i < nLab; i++) {
    const idx = Math.round((i / Math.max(1, nLab - 1)) * (points.length - 1));
    const lab = points[idx].date.slice(0, 7);
    const tw = ctx.measureText(lab).width;
    const tx = Math.max(tw / 2 + 2, Math.min(cssW - tw / 2 - 2, xOf(idx)));
    ctx.fillText(lab, tx, pad.t + H + 5);
  }

  function line(key, color, width) {
    ctx.beginPath(); let pen = false;
    points.forEach((p, i) => {
      const v = p[key];
      if (!isFinite(v)) { pen = false; return; }
      if (!pen) { ctx.moveTo(xOf(i), yOf(v)); pen = true; } else ctx.lineTo(xOf(i), yOf(v));
    });
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
  }
  // invested is a step-like line, value is the portfolio path
  line('invested', '#8f939c', 1.4);
  line('value', '#74aaff', 1.9);
  const li = points.length - 1;
  ctx.beginPath(); ctx.arc(xOf(li), yOf(points[li].value), 2.6, 0, Math.PI * 2);
  ctx.fillStyle = '#74aaff'; ctx.fill();
  const leg = $('sipChartLegend');
  if (leg) leg.innerHTML = '<span><i style="background:#74aaff"></i>portfolio value</span>'
    + '<span><i style="background:#8f939c"></i>invested</span>';
}

function shareAdvancedSip() {
  const u = new URL(location.href);
  u.searchParams.set('sipadv', '1');
  u.searchParams.set('sipstart', $('sipStartDate').value || sipDefaultStart());
  u.searchParams.set('sipday', $('sipDay').value || '5');
  u.searchParams.set('sipday2', $('sipDay2').value || '15');
  u.searchParams.set('sipfreq', $('sipFreq').value || '1');
  u.searchParams.set('sipstep', $('sipStep').value || '0');
  u.searchParams.set('siplump', $('sipLump').value || '0');
  u.searchParams.set('sipgoal', $('sipGoal').value || '0');
  u.searchParams.set('sipamt', String(sipAmount()));
  if (SIP_ADV.code) u.searchParams.set('sipfund', SIP_ADV.code);
  const txt = u.toString();
  const done = () => sipToast('SIP link copied');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(done).catch(() => prompt('Copy this SIP link', txt));
  } else {
    prompt('Copy this SIP link', txt);
  }
}

function downloadAdvancedCsv() {
  if (!SIP_ADV.result) return;
  const r = SIP_ADV.result;
  const rows = [['date', 'kind', 'amount', 'nav', 'units']];
  r.installments.forEach((x) => rows.push([x.date, x.kind, x.amount.toFixed(2), x.nav.toFixed(4), x.units.toFixed(4)]));
  rows.push([]);
  rows.push(['invested', r.invested.toFixed(2)]);
  rows.push(['value', r.value.toFixed(2)]);
  rows.push(['gain', r.gain.toFixed(2)]);
  rows.push(['xirr_pct', r.xirr === null ? '' : r.xirr.toFixed(2)]);
  const csv = rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sip-${SIP_ADV.code}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function sipToast(msg) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('on');
  setTimeout(() => el.classList.remove('on'), 1600);
}

initSipAdvanced();
