/* Compare up to 20 schemes: growth chart, summary, calendar years, correlation.
   Everything is derived from the same static JSON the ranking table uses. */

const MAX_CMP = 20;
const CAT_CACHE = {};
let CMP_ROWS = [];
let CMP_VIEW = null;
const CMP_HIDDEN = new Set();

/* ArtCraft palette. Dark uses the bright accent tints (blue, aquamarine,
   amber, apple, prompt violet, …); light uses the same hues at 600–700 so a
   thin line still reads on white. */
const PALETTE_DARK = ['#74aaff', '#1cb6be', '#ffde67', '#64c46b', '#ad7ef9',
  '#ea8e5a', '#d460a6', '#38d3d8', '#8ec7ff', '#98dd9d',
  '#f2f1ee', '#62e4e6', '#ffd98a', '#aef3f3', '#c5edc7',
  '#efdcdc', '#c7e8dc', '#e2c0bf', '#d19b9c', '#9aa0ad'];
const PALETTE_LIGHT = ['#1b63f5', '#1c7682', '#d97706', '#286d2e', '#7c3aed',
  '#ea580c', '#db2777', '#0891b2', '#4f46e5', '#65a30d',
  '#475569', '#0f766e', '#ca8a04', '#9333ea', '#be123c',
  '#0369a1', '#059669', '#c2410c', '#c026d3', '#4b5563'];
function comparePalette() { return isDarkTheme() ? PALETTE_DARK : PALETTE_LIGHT; }

function catSlug(code) {
  const hit = (S.lookup || []).find((x) => x[0] === code);
  return (hit && hit[2]) || S.slug;
}

function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 2200);
}

function toggleCmp(code, on) {
  if (on) {
    if (S.cmp.includes(code)) return;
    if (S.cmp.length >= MAX_CMP) { toast(`Up to ${MAX_CMP} schemes can be compared`); render(); return; }
    S.cmp.push(code);
  } else {
    S.cmp = S.cmp.filter((c) => c !== code);
  }
  updateTray();
  render();
}

function updateTray() {
  const tray = $('tray');
  if (!tray) return;
  const n = S.cmp.length;
  tray.hidden = n === 0 || S.cmpOpen;
  $('trayCount').textContent = `${n} selected`;
  $('trayHint').textContent = n >= MAX_CMP ? `limit reached (${MAX_CMP})` : `up to ${MAX_CMP} can be compared`;
  $('btnCompare').disabled = n < 2;
  $('btnCompare').title = n < 2 ? 'Select at least two schemes' : `Compare ${n} schemes`;
}

async function ensureLookup() {
  if (!S.lookup) S.lookup = await (await fetch('data/lookup.json')).json();
  return S.lookup;
}

async function schemeRow(code) {
  if (S.cat) {
    const hit = S.cat.schemes.find((s) => s.c === code);
    if (hit) return hit;
  }
  const lookup = await ensureLookup();
  const entry = lookup.find((r) => r[0] === code);
  if (!entry) return null;
  const slug = entry[2];
  if (!CAT_CACHE[slug]) {
    CAT_CACHE[slug] = await (await fetch(`data/cat/${slug}.json`)).json();
  }
  return (CAT_CACHE[slug].schemes || []).find((s) => s.c === code) || null;
}

async function openCompare() {
  if (S.cmp.length < 2) return;
  S.cmpOpen = true;
  const view = $('cmpView');
  $('rankCard').hidden = true;
  $('tray').hidden = true;
  view.hidden = false;
  $('cmpTitle').textContent = 'Comparing';
  $('cmpMeta').textContent = 'loading…';
  $('cmpWarn').hidden = true;

  // lookup carries the category slug for codes outside the current table
  await ensureLookup();

  // rows first, so we can label the view even while series load
  const rows = [];
  for (const code of S.cmp.slice()) {
    const r = await schemeRow(code);
    if (r) rows.push(r);
  }
  CMP_ROWS = rows;
  CMP_HIDDEN.clear();

  const series = await Promise.all(rows.map(async (r) => {
    try { return await loadSeries(r.c); } catch (e) { return null; }
  }));
  rows.forEach((r, i) => { r._series = series[i]; });

  const plans = [...new Set(rows.map((r) => r.p))];
  const cats = [...new Set(rows.map((r) => ((S.lookup || []).find((x) => x[0] === r.c) || [])[2] || S.slug))];
  const warn = [];
  if (plans.length > 1) warn.push(`mixing ${plans.join(' and ')} plans`);
  if (cats.length > 1) warn.push(`${cats.length} categories — ranks are only comparable inside a category`);
  if (warn.length) {
    $('cmpWarn').hidden = false;
    $('cmpWarn').textContent = 'Heads up: ' + warn.join(' · ') + '.';
  }

  const dates = S.meta.dates;
  const firsts = rows.map((r) => {
    const nav = r._series ? r._series.nav : [];
    const i = nav.findIndex((v) => v !== null);
    return i < 0 ? dates.length - 1 : i;
  });
  const startIdx = Math.max(...firsts);
  const endIdx = dates.length - 1;
  $('cmpSpan').textContent = startIdx < endIdx
    ? `${dates[startIdx]} → ${dates[endIdx]} · common window`
    : 'not enough overlap';
  $('cmpMeta').textContent = `${rows.length} schemes · ${dates[startIdx]} → ${dates[endIdx]}`;
  CMP_VIEW = { rows, startIdx, endIdx };

  drawCompareChart(rows, startIdx, endIdx);
  buildSummary(rows);
  buildCalendar(rows);
  buildCorrelation(rows, startIdx, endIdx);
  buildConsistency(rows);
  updateTray();
}

function closeCompare() {
  S.cmpOpen = false;
  CMP_VIEW = null;
  $('cmpView').hidden = true;
  $('rankCard').hidden = false;
  updateTray();
  render();
}

function growth(row, startIdx, endIdx) {
  const nav = row._series ? row._series.nav : null;
  if (!nav) return null;
  const base = nav[startIdx];
  if (!base) return null;
  const pts = [];
  let missing = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const v = nav[i];
    if (v === null || v === undefined) { missing++; pts.push({ label: S.meta.dates[i], v: null }); }
    else pts.push({ label: S.meta.dates[i], v: (v / base) * 10000 });
  }
  return { pts, missing, coverage: 1 - missing / Math.max(1, pts.length) };
}

function drawCompareChart(rows, startIdx, endIdx) {
  const canvas = $('cmpChart');
  const lines = [];
  rows.forEach((r, i) => {
    const g = growth(r, startIdx, endIdx);
    if (!g) return;
    const pal = comparePalette();
    lines.push({ name: r.dn || r.n, color: pal[i % pal.length], pts: g.pts, code: r.c, coverage: g.coverage });
  });
  drawMulti(canvas, lines.filter((l) => !CMP_HIDDEN.has(l.code)));

  const legend = $('cmpLegend');
  legend.innerHTML = '';
  lines.forEach((l) => {
    const b = document.createElement('button');
    b.className = 'chip' + (CMP_HIDDEN.has(l.code) ? ' off' : '');
    b.innerHTML = `<i style="background:${l.color}"></i>${l.name}`;
    b.title = l.name;
    b.onclick = () => {
      if (CMP_HIDDEN.has(l.code)) CMP_HIDDEN.delete(l.code); else CMP_HIDDEN.add(l.code);
      drawCompareChart(CMP_ROWS, startIdx, endIdx);
    };
    legend.appendChild(b);
  });
}

function drawMulti(canvas, lines, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const cssH = +(canvas.dataset.h || canvas.getAttribute('height') || 320);
  if (!canvas.dataset.h) canvas.dataset.h = String(cssH);
  canvas.style.height = cssH + 'px';
  const cssW = Math.max(200, canvas.clientWidth || 600);
  const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
  if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const ct = chartTokens();
  const pad = { l: 58, r: 12, t: 12, b: 24 };
  const W = cssW - pad.l - pad.r, H = cssH - pad.t - pad.b;
  const vals = [];
  lines.forEach((l) => l.pts.forEach((p) => { if (p.v !== null) vals.push(p.v); }));
  if (!vals.length) {
    ctx.fillStyle = ct.axis; ctx.font = '12px ' + ct.font; ctx.textAlign = 'center';
    ctx.fillText('No overlapping data', cssW / 2, cssH / 2);
    return;
  }
  let yMin = Math.min(...vals), yMax = Math.max(...vals);
  const padY = (yMax - yMin) * 0.06 || 100;
  yMin -= padY; yMax += padY;
  const n = lines[0].pts.length;
  const xOf = (i) => pad.l + (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const yOf = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * H;

  ctx.font = '10px ' + ct.font; ctx.textBaseline = 'middle';
  for (let t = 0; t <= 4; t++) {
    const v = yMin + ((yMax - yMin) * t) / 4;
    const y = yOf(v);
    ctx.strokeStyle = ct.grid; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + W, y); ctx.stroke();
    ctx.fillStyle = ct.axis; ctx.textAlign = 'right';
    ctx.fillText(Math.round(v).toLocaleString('en-IN'), pad.l - 6, y);
  }
  const step = Math.max(1, Math.floor(n / 5));
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let i = 0; i < n; i += step) {
    const lab = lines[0].pts[i].label.slice(0, 7);
    const tw = ctx.measureText(lab).width;
    const tx = Math.max(tw / 2 + 2, Math.min(cssW - tw / 2 - 2, xOf(i)));
    ctx.fillStyle = ct.axis;
    ctx.fillText(lab, tx, cssH - pad.b + 6);
  }

  lines.forEach((l) => {
    ctx.strokeStyle = l.color; ctx.lineWidth = 1.6; ctx.beginPath();
    let started = false;
    l.pts.forEach((p, i) => {
      if (p.v === null) { started = false; return; }
      const x = xOf(i), y = yOf(p.v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();
  });

  // rolling-consistency chart: hover shows the window-end date and both series
  canvas._multi = { lines, pad, W, H, n, cssW, cssH, opts };
  if (opts.tipPrefix && !canvas._multiWired) {
    canvas._multiWired = true;
    const redraw = (c, hoverIdx) => {
      drawMulti(canvas, c.lines, c.opts);
      if (hoverIdx === null) return;
      const m = canvas._multi; if (!m) return;
      const ctx2 = canvas.getContext('2d');
      const tip = chartTokens();
      const x = m.pad.l + (m.n <= 1 ? m.W / 2 : (hoverIdx / (m.n - 1)) * m.W);
      ctx2.save();
      ctx2.strokeStyle = tip.crosshair; ctx2.setLineDash([3, 3]);
      ctx2.beginPath(); ctx2.moveTo(x, m.pad.t); ctx2.lineTo(x, m.pad.t + m.H); ctx2.stroke();
      ctx2.restore();
      const p0 = m.lines[0].pts[hoverIdx];
      const head = `${m.opts.tipPrefix} ${p0.label}`;
      const rows = m.lines.map((l) => {
        const p = l.pts[hoverIdx];
        const v = p && p.v !== null && p.v !== undefined
          ? (m.opts.tipFmt ? m.opts.tipFmt(p.v) : String(p.v)) : '—';
        return [l.name, v, l.color];
      });
      ctx2.font = '10px ' + tip.font;
      const padX = 8, lineH = 15;
      const widest = Math.max(ctx2.measureText(head).width, ...rows.map(([nm, v]) => ctx2.measureText(`${nm}  ${v}`).width));
      const w = Math.min(m.cssW - 8, widest + padX * 2);
      const h = 8 + lineH * (rows.length + 1) + 4;
      let bx = x + 10;
      if (bx + w > m.cssW - 2) bx = x - w - 10;
      if (bx < 2) bx = 2;
      const by = m.pad.t + 2;
      ctx2.fillStyle = tip.tipBg; ctx2.strokeStyle = tip.tipBorder;
      ctx2.beginPath(); ctx2.roundRect(bx, by, w, h, 2); ctx2.fill(); ctx2.stroke();
      ctx2.textAlign = 'left'; ctx2.textBaseline = 'middle'; ctx2.fillStyle = tip.tipFg;
      ctx2.fillText(head, bx + padX, by + 8 + lineH / 2);
      rows.forEach(([nm, v], i) => {
        const y = by + 8 + lineH * (i + 1) + lineH / 2;
        ctx2.fillStyle = tip.tipFg;
        ctx2.fillText(`${nm}  ${v}`, bx + padX, y);
      });
    };
    canvas.addEventListener('mousemove', (ev) => {
      const c = canvas._multi; if (!c) return;
      const r = canvas.getBoundingClientRect();
      const x = ev.clientX - r.left;
      if (x < c.pad.l || x > c.pad.l + c.W) { redraw(c, null); return; }
      const idx = Math.max(0, Math.min(c.n - 1, Math.round(((x - c.pad.l) / c.W) * (c.n - 1))));
      redraw(c, idx);
    });
    canvas.addEventListener('mouseleave', () => { const c = canvas._multi; if (c) redraw(c, null); });
  }
}

function buildSummary(rows) {
  const t = $('cmpTable');
  const W = S.meta.windows;
  let h = '<thead><tr><th class="tl">Scheme</th><th>Cat</th>';
  W.forEach((w) => { h += `<th class="num">${w.label}</th>`; });
  h += '<th class="num">SIP 5Y</th></tr></thead><tbody>';
  rows.forEach((r) => {
    const sip = r._series && r._series.sip ? r._series.sip.x[2][1] : null;
    h += `<tr><td class="tl" title="${r.n.replace(/"/g, '&quot;')}">${r.dn || r.n}`
       + `<div class="muted tiny">${r.a || ''} · ${r.p}</div></td>`;
    h += `<td class="muted">${catSlug(r.c)}</td>`;
    W.forEach((w) => {
      const v = r.r[w.key];
      h += `<td class="num ${cls(v)}">${fmtPct(v)}</td>`;
    });
    h += `<td class="num ${sip === null || sip === undefined ? 'muted' : 'pos'}">`
       + `${sip === null || sip === undefined ? '—' : (sip / 10).toFixed(1) + '%'}</td></tr>`;
  });
  h += '</tbody>';
  t.innerHTML = h;
}

function buildCalendar(rows) {
  const t = $('cmpCal');
  const years = [...new Set(rows.flatMap((r) => Object.keys((r._series && r._series.cy) || {})))]
    .map(Number).sort();
  if (!years.length) { t.innerHTML = '<tbody><tr><td class="muted">no data</td></tr></tbody>'; return; }
  let h = '<thead><tr><th class="tl">Scheme</th>';
  years.forEach((y) => { h += `<th class="num">${String(y).slice(2)}</th>`; });
  h += '</tr></thead><tbody>';
  rows.forEach((r) => {
    const cy = (r._series && r._series.cy) || {};
    h += `<tr><td class="tl" title="${r.n.replace(/"/g, '&quot;')}">${r.dn || r.n}</td>`;
    years.forEach((y) => {
      const v = cy[y];
      h += `<td class="num ${cls(v)}">${v === undefined ? '—' : v.toFixed(1)}</td>`;
    });
    h += '</tr>';
  });
  t.innerHTML = h + '</tbody>';
}

function weeklyReturns(ser, startIdx, endIdx) {
  const out = [];
  for (let i = startIdx + 1; i <= endIdx; i++) {
    const a = ser.nav[i - 1], b = ser.nav[i];
    if (a && b) out.push({ i, r: b / a - 1 });
  }
  return out;
}

function buildCorrelation(rows, startIdx, endIdx) {
  const t = $('cmpCorr');
  const rets = rows.map((r) => (r._series ? weeklyReturns(r._series, startIdx, endIdx) : []));
  const map = rets.map((arr) => new Map(arr.map((x) => [x.i, x.r])));
  const corr = (a, b) => {
    const xs = [], ys = [];
    map[a].forEach((v, k) => { if (map[b].has(k)) { xs.push(v); ys.push(map[b].get(k)); } });
    if (xs.length < 10) return null;
    const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
    const my = ys.reduce((s, v) => s + v, 0) / ys.length;
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < xs.length; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2;
    }
    return dx && dy ? num / Math.sqrt(dx * dy) : null;
  };
  let h = '<thead><tr><th class="tl"></th>';
  rows.forEach((r) => { h += `<th class="num" title="${r.n.replace(/"/g, '&quot;')}">`
    + `${(r.dn || r.n).slice(0, 3)}</th>`; });
  h += '</tr></thead><tbody>';
  rows.forEach((r, i) => {
    h += `<tr><td class="tl" title="${r.n.replace(/"/g, '&quot;')}">${r.dn || r.n}</td>`;
    rows.forEach((_, j) => {
      const c = i === j ? 1 : corr(i, j);
      if (c === null) { h += '<td class="num muted">—</td>'; return; }
      const op = Math.max(0, Math.min(1, Math.abs(c)));
      const heat = isDarkTheme() ? `rgba(116,170,255,${(op * 0.3).toFixed(2)})` : `rgba(45,129,255,${(op * 0.18).toFixed(2)})`;
      h += `<td class="num" style="background:${heat}">${c.toFixed(2)}</td>`;
    });
    h += '</tr>';
  });
  t.innerHTML = h + '</tbody>';
}

function buildConsistency(rows) {
  const t = $('cmpConsistency');
  if (!t) return;
  let h = '<thead><tr><th class="tl">Scheme</th><th>Benchmark</th><th class="num">Cons 3Y</th><th class="num">Cons 5Y</th>'
    + '<th class="num">Down 5Y</th><th class="num">Ulcer 5Y</th><th class="num">TE 3Y</th><th class="num">TE 5Y</th>'
    + '<th class="num">TD 3Y</th><th class="num">TD 5Y</th></tr></thead><tbody>';
  rows.forEach((r) => {
    const rt = rtOf(r) || {}; const ix = ixOf(r) || {};
    h += `<tr><td class="tl" title="${r.n.replace(/"/g, '&quot;')}">${r.dn || r.n}</td>`
      + `<td>${rt.bk ? benchLabel(rt) + ' ' + benchBadge(rt) : (rt.q ? qText(rt.q) : '—')}</td>`
      + `<td class="num">${metricCell(rtC(r, 2), rt.q ? qText(rt.q) : '')}</td>`
      + `<td class="num">${metricCell(rtC(r, 4), rt.q ? qText(rt.q) : '')}</td>`
      + `<td class="num">${metricCell(rtD(r, 2), 'downside windows')}</td>`
      + `<td class="num">${ulCell(rtUlFull(r, 2))}</td>`
      + `<td class="num">${ixCell(ix, 'te', 2)}</td><td class="num">${ixCell(ix, 'te', 4)}</td>`
      + `<td class="num">${ixCell(ix, 'td', 2)}</td><td class="num">${ixCell(ix, 'td', 4)}</td></tr>`;
  });
  t.innerHTML = h + '</tbody>';
}

function compareCsv() {
  const W = S.meta.windows;
  const head = ['Scheme', 'Fund house', 'Plan', 'Category', ...W.map((w) => w.label), 'SIP 5Y XIRR %',
    'Benchmark', 'Benchmark source', 'Consistency 3Y', 'Consistency 3Y wins', 'Consistency 3Y n',
    'Consistency 5Y', 'Consistency 5Y wins', 'Consistency 5Y n', 'Downside 5Y', 'Downside 5Y wins',
    'Downside 5Y n', 'Ulcer 5Y', 'Ulcer 5Y n', 'TE 3Y', 'TE 5Y', 'TD 3Y', 'TD 5Y', 'Top-10', 'Reason'];
  const lines = [head.join(',')];
  CMP_ROWS.forEach((r) => {
    const sip = r._series && r._series.sip ? (r._series.sip.x[2][1] / 10).toFixed(2) : '';
    const cat = catSlug(r.c);
    const rt = rtOf(r) || {}; const ix = ixOf(r) || {};
    const c3 = rtC(r, 2) || [null, '', ''], c5 = rtC(r, 4) || [null, '', ''], d5 = rtD(r, 2) || [null, '', ''];
    const ul = rtUlFull(r, 2) || [null, ''];
    const cells = [r.n, r.a || '', r.p, cat, ...W.map((w) => (r.r[w.key] === null ? '' : r.r[w.key])), sip,
      rt.bk ? benchLabel(rt) : '', rt.bs || '', c3[0] ?? '', c3[1] ?? '', c3[2] ?? '',
      c5[0] ?? '', c5[1] ?? '', c5[2] ?? '', d5[0] ?? '', d5[1] ?? '', d5[2] ?? '',
      ul[0] ?? '', ul[1] ?? '', ixVal(r, 'te', 2) ?? '', ixVal(r, 'te', 4) ?? '',
      ixVal(r, 'td', 2) ?? '', ixVal(r, 'td', 4) ?? '', ix && ix.top10 ? 'true' : '', rt.q || ''];
    lines.push(cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','));
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `mf-compare-${S.meta.as_of}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('CSV exported');
}

function shareLink() {
  const p = new URLSearchParams();
  p.set('cat', S.slug);
  p.set('win', S.win);
  p.set('basis', S.basis);
  p.set('dir', S.dir);
  p.set('plan', S.plan);
  p.set('n', String(S.n));
  if (S.cmp.length) p.set('cmp', S.cmp.join(','));
  p.set('view', S.view);
  if (S.preset) p.set('preset', S.preset);
  if (S.sort) p.set('sort', S.sort);
  if (!S.sortDesc) p.set('sortDesc', '0');
  const url = location.origin + location.pathname + '?' + p.toString();
  copyText(url);
  return url;
}

/* Copy without blocking the page: prompt() freezes the UI (and blocks automation),
   and navigator.clipboard is unavailable on plain http. Fall back to a hidden
   textarea + execCommand, and always show the link in the toast so it can be read. */
function copyText(text) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
    toast('Link copied · ' + text.slice(-48));
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => toast('Link copied'), fallback);
  } else {
    fallback();
  }
}


/* redraw charts, legend chips and the correlation heat when the theme flips */
function refreshCompareTheme() {
  if (!CMP_VIEW || !$('cmpView') || $('cmpView').hidden) return;
  drawCompareChart(CMP_VIEW.rows, CMP_VIEW.startIdx, CMP_VIEW.endIdx);
  buildSummary(CMP_VIEW.rows);
  buildCalendar(CMP_VIEW.rows);
  buildCorrelation(CMP_VIEW.rows, CMP_VIEW.startIdx, CMP_VIEW.endIdx);
  buildConsistency(CMP_VIEW.rows);
}

/* keep the multi-line chart crisp when a phone rotates or the window resizes */
let _cmpResizeTimer = null;
window.addEventListener('resize', () => {
  if (!$('cmpView') || $('cmpView').hidden || !CMP_VIEW) return;
  clearTimeout(_cmpResizeTimer);
  _cmpResizeTimer = setTimeout(() => {
    if (CMP_VIEW && !$('cmpView').hidden) drawCompareChart(CMP_VIEW.rows, CMP_VIEW.startIdx, CMP_VIEW.endIdx);
  }, 120);
});
