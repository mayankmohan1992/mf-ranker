/* MF Ranker — vanilla single page, no dependencies.
   Data: static JSON produced by pipeline/compute.py from AMFI NAV files. */

const S = {
  meta: null, cats: [], slug: null, cat: null,
  plan: 'Direct', win: '1Y', basis: 'weekly', dir: 'top', n: 20,
  sort: 'ret', sortDesc: true, span: '1Y', sel: null, search: '',
  series: {}, cmp: [], cmpOpen: false,
  view: 'returns', preset: null, consSpan: '3Y', lastRows: [],
};
const BENCH_CACHE = {};

let VISIBLE = [];

const $ = (id) => document.getElementById(id);
const fmtPct = (v) => (v === null || v === undefined) ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%';
const cls = (v) => v === null || v === undefined ? 'muted' : (v > 0 ? 'pos' : v < 0 ? 'neg' : 'muted');
const fmtNav = (v) => v === null || v === undefined ? '—' : v.toFixed(2);

/* ---------------- theme & chart tokens ----------------
   Colours for the canvas charts are read from the CSS custom properties, so a
   light/dark switch only has to redraw — there is no second palette in JS for
   the single-series charts. */
const THEME_KEY = 'mf-theme';
function currentTheme() { return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'; }
function isDarkTheme() { return currentTheme() === 'dark'; }
function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
function chartTokens() {
  return {
    axis: cssVar('--chart-axis', 'rgba(242,241,238,.5)'),
    grid: cssVar('--chart-grid', 'rgba(255,255,255,.08)'),
    series: cssVar('--chart-series-1', '#74aaff'),
    series2: cssVar('--chart-series-2', '#f2f1ee'),
    muted: cssVar('--chart-muted', '#8f939c'),
    rank: cssVar('--chart-rank', '#9aa0ad'),
    crosshair: cssVar('--chart-crosshair', 'rgba(255,255,255,.3)'),
    tipBg: cssVar('--chart-tip-bg', '#101014'),
    tipBorder: cssVar('--chart-tip-border', 'rgba(255,255,255,.28)'),
    tipFg: cssVar('--chart-tip-fg', '#f2f1ee'),
    font: '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  };
}
function applyTheme(theme, opts = {}) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#121316' : '#ffffff');
  const seg = document.getElementById('themeSeg');
  if (seg) {
    [...seg.children].forEach((b) => {
      const on = b.dataset.theme === t;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  if (opts.persist !== false) {
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* storage disabled */ }
  }
  if (opts.redraw) redrawForTheme();
}
function redrawForTheme() {
  if (!S.meta) return;
  render();
  if (!$('modal').hidden && S.sel) {
    const cur = S.cat && S.cat.schemes.find((x) => x.c === S.sel);
    if (cur && cur._series) {
      drawDetail(cur);
      renderSip(cur);
      renderConsistencyDetail(cur);
    }
  }
  if (typeof CMP_VIEW !== 'undefined' && CMP_VIEW && !$('cmpView').hidden
      && typeof refreshCompareTheme === 'function') {
    refreshCompareTheme();
  }
}

/* ---------------- tooltips, date helpers & explainers ---------------- */
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function prettyDate(iso) {
  if (!iso) return '—';
  const parts = String(iso).slice(0, 10).split('-').map(Number);
  const y = parts[0], m = parts[1], d = parts[2];
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}
function yearMonth(iso) {
  const parts = String(iso).slice(0, 10).split('-').map(Number);
  if (!parts[0] || !parts[1]) return iso || '';
  return `${MONTHS_SHORT[parts[1] - 1]} ${parts[0]}`;
}
function addYearsISO(iso, years) {
  const parts = String(iso).slice(0, 10).split('-').map(Number);
  const d = new Date(Date.UTC(parts[0] + years, parts[1] - 1, parts[2]));
  if (d.getUTCMonth() !== parts[1] - 1) d.setUTCDate(0);   // 29 Feb -> 28 Feb
  return d.toISOString().slice(0, 10);
}
function firstNavInfo(s) {
  const dates = (S.meta && S.meta.dates) || [];
  const nav = s && s._series && s._series.nav;
  if (!nav) return null;
  const idx = nav.findIndex((v) => v !== null && v !== undefined);
  return idx >= 0 && dates[idx] ? { idx, date: dates[idx] } : null;
}

let tipLayer = null;
let tipAnchor = null;
function tipTargetOf(e) {
  return e && e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
}
function positionTip() {
  if (!tipLayer || !tipAnchor) return;
  const r = tipAnchor.getBoundingClientRect();
  const w = tipLayer.offsetWidth, h = tipLayer.offsetHeight;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  let top = r.top - h - 8;
  if (top < 8) top = Math.min(r.bottom + 8, window.innerHeight - h - 8);
  tipLayer.style.left = Math.max(8, left) + 'px';
  tipLayer.style.top = Math.max(8, top) + 'px';
}
function showTip(anchor) {
  if (!anchor || !anchor.dataset || !anchor.dataset.tip) return;
  if (!tipLayer) {
    tipLayer = document.createElement('div');
    tipLayer.className = 'tip-layer';
    tipLayer.setAttribute('role', 'tooltip');
    document.body.appendChild(tipLayer);
  }
  if (tipAnchor === anchor && tipLayer.classList.contains('on')) { positionTip(); return; }
  tipAnchor = anchor;
  tipLayer.textContent = anchor.dataset.tip;
  tipLayer.classList.add('on');
  positionTip();
}
function hideTip() {
  if (tipLayer) tipLayer.classList.remove('on');
  tipAnchor = null;
}
function initTooltips() {
  if (window.__mfTips) return;
  window.__mfTips = true;
  const over = (e) => { const t = tipTargetOf(e); if (t) showTip(t); };
  document.addEventListener('mouseover', over);
  document.addEventListener('mouseout', (e) => {
    const t = tipTargetOf(e);
    if (t && !t.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener('focusin', over);
  document.addEventListener('focusout', (e) => { if (tipTargetOf(e)) hideTip(); });
  document.addEventListener('click', (e) => {
    const t = tipTargetOf(e);
    if (t) showTip(t); else hideTip();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
  window.addEventListener('scroll', hideTip, true);
  window.addEventListener('resize', hideTip);
}

/* ---------------- layout ---------------- */
/* The topbar is sticky and wraps to two lines on narrow windows, so its height is
   measured rather than assumed: the sticky table header and the sidebar offset
   both hang off this variable. */
function syncTopbarHeight() {
  const h = document.querySelector('.topbar').getBoundingClientRect().height;
  document.documentElement.style.setProperty('--topbar-h', Math.round(h) + 'px');
}
window.addEventListener('resize', syncTopbarHeight);
window.addEventListener('load', syncTopbarHeight);

/* ---------------- boot ---------------- */
async function boot() {
  syncTopbarHeight();
  applyTheme(currentTheme(), { persist: false });
  initTooltips();
  if (window.ResizeObserver) {
    new ResizeObserver(syncTopbarHeight).observe(document.querySelector('.topbar'));
  }
  S.meta = await (await fetch('data/meta.json')).json();
  $('asOf').textContent = S.meta.as_of;
  $('builtAt').textContent = S.meta.generated_at.replace('T', ' ').replace('Z', ' UTC');
  $('schemeCount').textContent = S.meta.categories.reduce((a, c) => a + c.count, 0).toLocaleString();

  const win = $('win');
  S.meta.windows.forEach((w) => {
    const o = document.createElement('option');
    o.value = w.key; o.textContent = w.label + (w.annualised ? ' (CAGR)' : '');
    win.appendChild(o);
  });
  win.value = S.win;

  // a share link reproduces the exact view: category, window, basis, count, compare set
  const q = new URLSearchParams(location.search);
  if (q.get('win')) S.win = q.get('win');
  if (q.get('basis')) S.basis = q.get('basis');
  if (q.get('dir')) S.dir = q.get('dir');
  if (q.get('plan')) S.plan = q.get('plan');
  if (q.get('n')) S.n = Math.max(1, Math.min(500, Number(q.get('n')) || 20));
  if (q.get('view') === 'consistency') S.view = 'consistency';
  if (q.get('preset')) S.preset = q.get('preset');
  if (q.get('sort')) S.sort = q.get('sort');
  if (q.get('sortDesc') === '0') S.sortDesc = false;
  $('n').value = S.n;
  document.querySelectorAll('#viewSeg [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === S.view));
  if (S.view === 'consistency' && S.sort === 'ret') { S.sort = 'c3'; S.sortDesc = true; }
  win.value = S.win;
  $('basis').value = S.basis;
  $('dir').value = S.dir;
  [...$('planSeg').children].forEach((b) => b.classList.toggle('on', b.dataset.plan === S.plan));

  buildCatNav();
  const catToggle = $('catToggle');
  if (catToggle) {
    catToggle.onclick = () => {
      const browse = $('sidebarBrowse');
      const open = !browse.classList.contains('open');
      browse.classList.toggle('open', open);
      catToggle.setAttribute('aria-expanded', String(open));
      if (open) $('search').focus({ preventScroll: true });
    };
  }
  const preferred = S.meta.categories.find((c) => c.slug === 'large-cap-fund')
    || S.meta.categories.slice().sort((a, b) => b.count - a.count)[0];
  if (q.get('cat') && S.meta.categories.some((c) => c.slug === q.get('cat'))) {
    await selectCat(q.get('cat'));
  } else if (preferred) await selectCat(preferred.slug);

  $('btnCompare').onclick = () => openCompare();
  $('btnClearCmp').onclick = () => { S.cmp = []; updateTray(); render(); };
  $('cmpBack').onclick = () => closeCompare();
  $('cmpCsv').onclick = () => compareCsv();
  $('cmpShare').onclick = () => shareLink();
  $('sipAmt').oninput = () => {
    const cur = S.cat && S.sel ? S.cat.schemes.find((x) => x.c === S.sel) : null;
    if (cur) renderSipResult(cur);
  };
  $('selAll').onchange = (e) => {
    if (e.target.checked) {
      VISIBLE.forEach((c) => { if (S.cmp.length < MAX_CMP && !S.cmp.includes(c)) S.cmp.push(c); });
    } else {
      S.cmp = S.cmp.filter((c) => !VISIBLE.includes(c));
    }
    updateTray(); render();
  };
  if (q.get('cmp')) {
    S.cmp = q.get('cmp').split(',').filter(Boolean).slice(0, MAX_CMP);
    updateTray();
    if (S.cmp.length) await openCompare();
  } else {
    updateTray();
  }

  // a shared advanced-SIP link should reopen the exact fund, not just its category
  const sharedFund = q.get('sipfund');
  if (sharedFund && S.cat && S.cat.schemes.some((s) => s.c === sharedFund)) {
    S.sel = sharedFund;
    render();
    await openDetail(S.cat.schemes.find((s) => s.c === sharedFund));
  }

  win.onchange = () => { S.win = win.value; render(); };
  $('basis').onchange = (e) => {
    S.basis = e.target.value;
    render();                       // ranks + header + ordering all depend on the basis
    if (!$('modal').hidden && S.sel) {
      const cur = S.cat.schemes.find((x) => x.c === S.sel);
      if (cur) openDetailMeta(cur);
      drawDetail();
    }
  };
  $('dir').onchange = (e) => {
    S.dir = e.target.value;
    S.sort = 'ret';
    S.sortDesc = true;              // reset direction: 'rank' sorting leaves this false
    render();
  };
  $('n').onchange = (e) => { S.n = Math.max(1, Math.min(500, +e.target.value || 20)); render(); };
  $('search').oninput = (e) => { S.search = e.target.value.toLowerCase().trim(); render(); };
  $('planSeg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    [...$('planSeg').children].forEach((x) => x.classList.toggle('on', x === b));
    S.plan = b.dataset.plan; closeModal(false); render();
  };
  $('viewSeg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    [...$('viewSeg').children].forEach((x) => x.classList.toggle('on', x === b));
    S.view = b.dataset.view;
    S.preset = null;
    S.sort = S.view === 'consistency' ? 'c3' : 'ret';
    S.sortDesc = true;
    render();
  };
  $('consPresets').onclick = (e) => {
    const b = e.target.closest('button[data-preset]'); if (!b) return;
    const p = b.dataset.preset;
    S.preset = p === 'clear' ? null : p;
    render();
  };
  const themeSegEl = $('themeSeg');
  if (themeSegEl) {
    themeSegEl.onclick = (e) => {
      const b = e.target.closest('button[data-theme]'); if (!b) return;
      if (b.dataset.theme !== currentTheme()) applyTheme(b.dataset.theme, { redraw: true });
    };
  }
  const howBtn = $('consHowBtn'), howBox = $('consHow');
  if (howBtn && howBox) {
    howBtn.onclick = () => {
      const open = howBox.hidden;
      howBox.hidden = !open;
      howBtn.setAttribute('aria-expanded', String(open));
      hideTip();
    };
  }
  $('rankCsv').onclick = () => rankCsvExport();
  $('rankShare').onclick = () => shareRankLink();
  $('methodBtn').onclick = () => openMethod();
  $('closeMethod').onclick = () => closeMethod();
  $('methodModal').querySelector('[data-method-close]').onclick = () => closeMethod();
  $('consSpanSeg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    [...$('consSpanSeg').children].forEach((x) => x.classList.toggle('on', x === b));
    S.consSpan = b.dataset.cons;
    if (S.sel) {
      const s = S.cat.schemes.find((x) => x.c === S.sel);
      if (s) drawConsistencyDetail(s);
    }
  };
  $('spanSeg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    [...$('spanSeg').children].forEach((x) => x.classList.toggle('on', x === b));
    S.span = b.dataset.span; if (S.sel) drawDetail();
  };
  $('tblHead').onclick = (e) => {
    const th = e.target.closest('th.sortable'); if (!th) return;
    const key = th.dataset.sort;
    if (S.sort === key) S.sortDesc = !S.sortDesc;
    else S.sortDesc = !(key === 'name' || key === 'amc' || key === 'rank');
    render();
  };
  window.addEventListener('resize', () => {
    syncTopbarHeight();
    if (!$('modal').hidden && S.sel) {
      drawDetail();
      const cur = S.cat && S.cat.schemes.find((x) => x.c === S.sel);
      if (cur) drawConsistencyDetail(cur);
    }
  });
  $('closeModal').onclick = () => closeModal();
  $('modal').querySelector('[data-close]').onclick = () => closeModal();
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('methodModal').hidden) closeMethod();
    else if (!$('modal').hidden) closeModal();
  });
}

function buildCatNav() {
  const groups = { Equity: [], Debt: [], Hybrid: [], Other: [] };
  S.meta.categories.forEach((c) => (groups[c.asset] || groups.Other).push(c));
  const nav = $('catNav');
  nav.innerHTML = '';
  Object.entries(groups).forEach(([asset, cats]) => {
    if (!cats.length) return;
    const h = document.createElement('div');
    h.className = 'cat-group'; h.textContent = asset + ' · ' + cats.length;
    nav.appendChild(h);
    cats.forEach((c) => {
      const b = document.createElement('button');
      b.className = 'cat-item'; b.dataset.slug = c.slug;
      b.innerHTML = `<span>${c.name}</span><span class="count">${c.count}</span>`;
      b.onclick = () => selectCat(c.slug);
      nav.appendChild(b);
    });
  });
}

function closeCatBrowse() {
  const browse = $('sidebarBrowse'); const toggle = $('catToggle');
  if (browse) browse.classList.remove('open');
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
}

async function selectCat(slug) {
  closeCatBrowse();
  if (S.slug === slug) return;
  S.slug = slug;
  document.querySelectorAll('.cat-item').forEach((b) => b.classList.toggle('on', b.dataset.slug === slug));
  S.cat = await (await fetch(`data/cat/${slug}.json`)).json();
  if ($('catToggleName')) $('catToggleName').textContent = S.cat.name;
  if (S.view === 'consistency' && (S.cat.name === 'Index Fund' || S.cat.name === 'ETF')
      && !['name', 'amc', 'te3', 'te5', 'td3', 'td5'].includes(S.sort)) {
    S.sort = 'te3'; S.sortDesc = true;
  }
  closeModal(false);
  render();
}

/* ---------------- table ---------------- */
function currentWindowLabel() {
  const w = S.meta.windows.find((x) => x.key === S.win);
  return w ? w.label : S.win;
}

function basisLabel() {
  const b = (S.meta.bases || []).find((x) => x.key === S.basis);
  return b ? b.label : S.basis;
}
function basisAsOf() { return (S.meta.basis_asof || {})[S.basis] || ''; }
/* per-basis values arrive as positional arrays in meta.bases order */
function basisIndex() {
  const i = (S.meta.bases || []).findIndex((b) => b.key === S.basis);
  return i < 0 ? 0 : i;
}
function atBasis(arr) {
  if (!arr) return null;
  const v = arr[basisIndex()];
  return v === undefined ? null : v;
}
function rankOf(s) { return atBasis(s.k[S.win]); }
function totalOf(s) { return atBasis(s.N[S.win]); }
function deltaOf(s) { return atBasis(s.d[S.win]); }

function render() {
  syncTopbarHeight();   // cheap re-measure: also self-corrects if a resize event was missed
  if (!S.cat) return;
  if (S.view === 'consistency') { renderConsistency(); return; }
  renderReturnsHead();
  $('tbl').classList.remove('cons');
  $('consPresets').hidden = true;
  $('empty').textContent = 'No schemes match.';
  $('catTitle').textContent = S.cat.name;
  const planTotal = S.cat.schemes.filter((s) => s.p === S.plan).length;
  $('catMeta').innerHTML = `${S.cat.asset} · ${planTotal} ${S.plan} growth schemes `
    + `· ranked by ${currentWindowLabel()} return `
    + `${S.cat.schemes.some((s) => s.g) ? '· index/theme funds ranked within their own benchmark' : ''}`;
  $('thRet').textContent = currentWindowLabel();
  const asOf = basisAsOf();
  $('thRank').innerHTML = `Rank <span class="basis">· ${basisLabel()}</span>`;
  const ABBR = { weekly: 'WK', monthly: 'MTH', quarterly: 'QTR', halfyearly: 'HY', annual: 'YR' };
  const prevAsOf = (S.meta.basis_prev_asof || {})[S.basis];
  $('thDelta').innerHTML = `Δ <span class="basis">${ABBR[S.basis] || ''}</span>`;
  $('thDelta').title = prevAsOf && asOf
    ? `Change in ${currentWindowLabel()} rank vs the previous ${basisLabel().toLowerCase()} `
      + `(${prevAsOf} -> ${asOf}). ▲ = moved up, ▼ = moved down.`
    : `Change in ${currentWindowLabel()} rank`;
  $('thRank').title = asOf
    ? `${currentWindowLabel()} rank within category, ${basisLabel().toLowerCase()} as of ${asOf}`
    : `${currentWindowLabel()} rank within category`;
  $('ctxHint').textContent = `Showing ${S.dir === 'top' ? 'top' : 'bottom'} ${S.n} of ${planTotal}`
    + (S.dir === 'top' ? '' : ' — worst first')
    + (asOf ? ` · ranks as of ${asOf} (${basisLabel().toLowerCase()})` : '');

  let rows = S.cat.schemes.filter((s) => s.p === S.plan);
  if (S.search) {
    rows = rows.filter((s) => (s.dn || '').toLowerCase().includes(S.search)
      || s.n.toLowerCase().includes(S.search));
  }
  // Keep funds that have no return for the selected window when the user is searching
  // for them by name - otherwise a brand-new fund is unreachable ("No schemes match")
  // even though it has a NAV chart and a SIP grid.
  if (!S.search) rows = rows.filter((s) => s.r[S.win] !== null);
  rows.sort((a, b) => {
    const pick = (s) => S.sort === 'name' ? s.n.toLowerCase() : S.sort === 'amc' ? (s.a || '').toLowerCase()
      : S.sort === 'rank' ? (rankOf(s) ?? 1e9)
        : (S.sort === 'ret' ? (s.r[S.win] ?? -1e9) : s.n.toLowerCase());
    const x = pick(a), y = pick(b);
    if (x === y) return a.n.localeCompare(b.n);
    return (x > y ? 1 : -1) * (S.sortDesc ? -1 : 1);
  });
  if (S.sort === 'ret' && S.dir === 'bottom') rows.reverse();
  rows = rows.slice(0, S.n);
  S.lastRows = rows;

  const tb = $('rows');
  tb.innerHTML = '';
  rows.forEach((s, i) => {
    const rk = rankOf(s);
    const dv = deltaOf(s);                            // positive = improved (rank number fell)
    let delta = '<span class="muted">—</span>';
    if (dv !== null && dv !== undefined && dv !== 0) {
      delta = `<span class="${dv > 0 ? 'pos' : 'neg'}">${dv > 0 ? '▲' : '▼'} ${Math.abs(dv)}</span>`;
    }

    const tr = document.createElement('tr');
    if (S.sel === s.c) tr.className = 'on';
    const checked = S.cmp.includes(s.c) ? ' checked' : '';
    tr.innerHTML = `
      <td class="selcol"><input type="checkbox" data-code="${s.c}"${checked}
        aria-label="Select for comparison" title="Select for comparison"></td>
      <td class="num muted">${i + 1}</td>
      <td class="name" title="${s.n.replace(/"/g, '&quot;')}"><b>${s.dn || s.n}</b>${s.g ? `<span class="tag">${s.g}</span>` : ''}</td>
      <td class="muted">${s.a || '—'}</td>
      <td class="num ${cls(s.r[S.win])}">${fmtPct(s.r[S.win])}</td>
      <td class="num" title="${rk !== null && totalOf(s)
        ? `ranked ${rk} of ${totalOf(s)} ${S.plan} schemes that had a ${currentWindowLabel()} record on ${asOf}`
          + ` (${planTotal} in the category)`
        : `no ${currentWindowLabel()} record on ${asOf}`}"
        ><span class="rankpill">${rk ?? '—'}${rk !== null && totalOf(s) ? ' / ' + totalOf(s) : ''}</span></td>
      <td class="num">${delta}</td>`;
    tr.onclick = () => { S.sel = s.c; render(); openDetail(s); };
    const cb = tr.querySelector('input[type="checkbox"]');
    cb.onclick = (e) => { e.stopPropagation(); toggleCmp(s.c, cb.checked); };
    tb.appendChild(tr);
  });
  VISIBLE = rows.map((s) => s.c);
  const allBox = $('selAll');
  if (allBox) {
    allBox.checked = VISIBLE.length > 0 && VISIBLE.every((c) => S.cmp.includes(c));
    allBox.indeterminate = !allBox.checked && VISIBLE.some((c) => S.cmp.includes(c));
  }
  $('empty').hidden = rows.length > 0;
}

/* ---------------- detail ---------------- */
async function loadSeries(code) {
  if (S.series[code]) return S.series[code];
  const res = await fetch(`data/s/${code}.json`);
  if (!res.ok) throw new Error('series ' + code + ' ' + res.status);
  const raw = await res.json();
  // 0 encodes "no value" (never a valid NAV or rank)
  const nav = raw.v.map((v) => (v === 0 ? null : v));
  const h = {};
  Object.keys(raw.h).forEach((k) => { h[k] = raw.h[k].map((v) => (v === 0 ? null : v)); });
  S.series[code] = {
    nav, h, sip: raw.sip || null, cy: raw.cy || {},
    rt: raw.rt || null, ix: raw.ix || null, rs: raw.rs || null,
  };
  return S.series[code];
}

function openModal() {
  const m = $('modal');
  if (m.hidden) {
    m.hidden = false;
    document.body.classList.add('modal-open');
  }
}

function closeModal(doRender = true) {
  const m = $('modal');
  if (m && !m.hidden) {
    m.hidden = true;
    document.body.classList.remove('modal-open');
  }
  S.sel = null;
  if (doRender) render();
}

function openDetailMeta(s) {
  $('dName').textContent = s.dn || s.n;
  $('dName').title = s.n;
  const asOf = basisAsOf();
  $('dMeta').innerHTML = `${s.a || '—'}${s.g ? ' · ' + s.g : ''} · ${S.plan} plan · ${S.cat.name}`
    + (asOf ? ` · ranks as of ${asOf} (${basisLabel().toLowerCase()})` : '');
}

async function openDetail(scheme) {
  const s = scheme || S.cat.schemes.find((x) => x.c === S.sel);
  if (!s) return;
  openModal();
  const card = document.querySelector('#modal .modal-card');
  if (card) card.scrollTop = 0;
  openDetailMeta(s);
  $('dStats').innerHTML = '<div class="stat"><div class="lab">loading</div><div class="val muted">…</div></div>';
  try {
    s._series = await loadSeries(s.c);
  } catch (e) {
    $('dStats').innerHTML = '<div class="stat"><div class="lab">error</div><div class="val neg">series unavailable</div></div>';
    return;
  }
  if (S.sel === s.c) { drawDetail(s); renderSip(s); renderConsistencyDetail(s); }
}

function drawDetail(scheme) {
  const s = scheme || (S.cat.schemes.find((x) => x.c === S.sel) || null);
  if (!s || !s._series) return;
  const ser = s._series;
  openDetailMeta(s);      // single source for the header line (name, category, rank as-of)

  const stats = $('dStats');
  stats.innerHTML = '';
  S.meta.windows.forEach((w) => {
    const v = s.r[w.key];
    const rk = atBasis(s.k[w.key]);
    const d = document.createElement('div');
    d.className = 'stat';
    d.innerHTML = `<div class="lab">${w.label}</div>
      <div class="val ${cls(v)}">${fmtPct(v)}</div>
      <div class="r">${rk != null ? 'rank ' + rk + (atBasis(s.N[w.key]) ? '/' + atBasis(s.N[w.key]) : '') : 'not ranked'}</div>`;
    stats.appendChild(d);
  });

  const dates = S.meta.dates;
  const nCut = S.span === '1Y' ? 53 : S.span === '3Y' ? 157 : dates.length;
  const from = Math.max(0, dates.length - nCut);

  const navPts = [];
  for (let i = from; i < dates.length; i++) navPts.push({ label: dates[i], v: ser.nav[i] });
  $('navSpanLabel').textContent = `${dates[from]} → ${dates[dates.length - 1]} · weekly closes`;
  const ct = chartTokens();
  drawChart($('navChart'), navPts, { color: ct.series, fill: true, fmt: fmtNav, unit: '₹' });

  // rank series on the selected basis
  const rDates = S.meta.rank_dates;
  const rFrom = Math.max(0, rDates.length - nCut);
  const arr = ser.h[S.win];
  const picked = [];
  let lastBucket = null;
  for (let i = rFrom; i < rDates.length; i++) {
    const key = bucketKey(rDates[i], S.basis);
    if (key !== lastBucket) { picked.push({ label: rDates[i], v: arr[i] }); lastBucket = key; }
    else { picked[picked.length - 1].v = arr[i]; picked[picked.length - 1].label = rDates[i]; }
  }
  const clean = picked.filter((p) => p.v !== null);
  const bestPossible = 1;
  const maxRank = Math.max(clean.reduce((a, p) => Math.max(a, p.v), 0), atBasis(s.N[S.win]) || 0, 2);
  $('rankSpanLabel').textContent = `${picked.length} ${S.basis} points · ${currentWindowLabel()} rank`;
  $('rankAxisNote').textContent = ' (rank 1 at top)';
  drawChart($('rankChart'), clean, {
    color: ct.rank, invert: true, minY: bestPossible, maxY: maxRank,
    fmt: (v) => '#' + Math.round(v), unit: '',
  });
}

function bucketKey(iso, basis) {
  if (basis === 'weekly') return iso;
  if (basis === 'monthly') return iso.slice(0, 7);
  const d = new Date(iso + 'T00:00:00');
  const y = d.getFullYear(), m = d.getMonth();
  if (basis === 'quarterly') return y + 'Q' + Math.floor(m / 3);
  if (basis === 'halfyearly') return y + (m < 6 ? 'H1' : 'H2');
  return String(y);
}

/* ---------------- tiny canvas chart ---------------- */
function drawChart(canvas, points, opts) {
  const dpr = window.devicePixelRatio || 1;
  // The CSS height is captured ONCE into data-h. Reading it back from the height
  // attribute was self-poisoning: we overwrite that attribute with the device-pixel
  // height, so every redraw (i.e. every mousemove) doubled the canvas and the chart
  // walked off the bottom of the screen.
  const cssH = +(canvas.dataset.h || canvas.getAttribute('height') || 220);
  if (!canvas.dataset.h) canvas.dataset.h = String(cssH);
  canvas.style.height = cssH + 'px';
  const cssW = Math.max(120, canvas.clientWidth || 420);
  const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const ct = chartTokens();

  const pad = { l: 46, r: 10, t: 10, b: 20 };
  const W = cssW - pad.l - pad.r, H = cssH - pad.t - pad.b;
  const vals = points.map((p) => p.v).filter((v) => v !== null);
  if (!vals.length) {
    ctx.fillStyle = ct.axis; ctx.font = '12px ' + ct.font; ctx.textAlign = 'center';
    ctx.fillText('No data for this window', cssW / 2, cssH / 2);
    return;
  }
  let yMin = opts.minY !== undefined ? opts.minY : Math.min(...vals);
  let yMax = opts.maxY !== undefined ? opts.maxY : Math.max(...vals);
  if (yMin === yMax) { yMin -= 1; yMax += 1; }
  const span = yMax - yMin;
  yMin -= span * 0.05; yMax += span * 0.05;

  const xOf = (i) => pad.l + (points.length <= 1 ? W / 2 : (i / (points.length - 1)) * W);
  const yOf = (v) => {
    const t = (v - yMin) / (yMax - yMin);
    return pad.t + (opts.invert ? t * H : (1 - t) * H);
  };

  // grid + y labels
  ctx.font = '10px ' + ct.font; ctx.textBaseline = 'middle';
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const v = yMin + ((yMax - yMin) * i) / ticks;
    const y = yOf(v);
    ctx.strokeStyle = ct.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.l, y + 0.5); ctx.lineTo(pad.l + W, y + 0.5); ctx.stroke();
    ctx.fillStyle = ct.axis; ctx.textAlign = 'right';
    ctx.fillText(opts.fmt ? opts.fmt(v) : v.toFixed(1), pad.l - 6, y);
  }

  // x labels
  const nLab = Math.min(5, points.length);
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = ct.axis;
  for (let i = 0; i < nLab; i++) {
    const idx = Math.round((i / Math.max(1, nLab - 1)) * (points.length - 1));
    const lab = points[idx].label || '';
    const short = lab.length > 7 ? lab.slice(2) : lab;
    const tw = ctx.measureText(short).width;
    const tx = Math.max(tw / 2 + 2, Math.min(cssW - tw / 2 - 2, xOf(idx)));
    ctx.fillText(short, tx, pad.t + H + 5);
  }

  // area: a flat low-alpha wash under the line (no gradients in this system)
  if (opts.fill) {
    ctx.beginPath();
    let started = false;
    points.forEach((p, i) => {
      if (p.v === null) return;
      if (!started) { ctx.moveTo(xOf(i), yOf(p.v)); started = true; }
      else ctx.lineTo(xOf(i), yOf(p.v));
    });
    const lastIdx = points.map((p) => p.v !== null).lastIndexOf(true);
    const firstIdx = points.map((p) => p.v !== null).indexOf(true);
    if (started) {
      ctx.lineTo(xOf(lastIdx), pad.t + H); ctx.lineTo(xOf(firstIdx), pad.t + H); ctx.closePath();
      ctx.save(); ctx.globalAlpha = 0.12; ctx.fillStyle = opts.color || ct.series; ctx.fill(); ctx.restore();
    }
  }

  // line
  ctx.beginPath(); let pen = false;
  points.forEach((p, i) => {
    if (p.v === null) { pen = false; return; }
    if (!pen) { ctx.moveTo(xOf(i), yOf(p.v)); pen = true; } else ctx.lineTo(xOf(i), yOf(p.v));
  });
  ctx.strokeStyle = opts.color; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke();

  // last point dot
  const li = points.map((p) => p.v !== null).lastIndexOf(true);
  if (li >= 0) {
    ctx.beginPath(); ctx.arc(xOf(li), yOf(points[li].v), 2.6, 0, Math.PI * 2);
    ctx.fillStyle = opts.color; ctx.fill();
  }

  canvas._chart = { points, xOf, yOf, pad, W, H, opts, cssW, cssH };
  if (!canvas._wired) {
    canvas._wired = true;
    canvas.addEventListener('mousemove', (ev) => {
      const c = canvas._chart; if (!c) return;
      const r = canvas.getBoundingClientRect();
      const x = ev.clientX - r.left;
      if (x < c.pad.l || x > c.pad.l + c.W) { drawChart(canvas, c.points, c.opts); return; }
      const idx = Math.round(((x - c.pad.l) / c.W) * (c.points.length - 1));
      const p = c.points[idx]; if (!p || p.v === null) return;
      drawChart(canvas, c.points, c.opts);
      const ctx2 = canvas.getContext('2d');
      const tip = chartTokens();
      ctx2.save();
      ctx2.strokeStyle = tip.crosshair; ctx2.setLineDash([3, 3]);
      ctx2.beginPath(); ctx2.moveTo(c.xOf(idx), c.pad.t); ctx2.lineTo(c.xOf(idx), c.pad.t + c.H); ctx2.stroke();
      ctx2.restore();
      const txt = `${p.label}  ${c.opts.fmt ? c.opts.fmt(p.v) : p.v}`;
      ctx2.font = '11px ' + tip.font;
      const w = ctx2.measureText(txt).width + 12;
      let bx = c.xOf(idx) + 8; if (bx + w > c.cssW) bx = c.xOf(idx) - w - 8;
      ctx2.fillStyle = tip.tipBg; ctx2.strokeStyle = tip.tipBorder;
      ctx2.beginPath(); ctx2.roundRect(bx, c.pad.t + 4, w, 20, 2); ctx2.fill(); ctx2.stroke();
      ctx2.fillStyle = tip.tipFg; ctx2.textAlign = 'left'; ctx2.textBaseline = 'middle';
      ctx2.fillText(txt, bx + 6, c.pad.t + 14);
    });
  }
}

function renderReturnsHead() {
  $('tblHead').innerHTML = `<tr>
    <th class="selcol"><input type="checkbox" id="selAll" title="Select all visible for comparison" aria-label="Select all visible"></th>
    <th class="num">#</th>
    <th class="sortable" data-sort="name">Scheme</th>
    <th class="sortable" data-sort="amc">Fund house</th>
    <th class="num sortable" data-sort="ret" id="thRet">Return</th>
    <th class="num sortable" data-sort="rank" id="thRank">Rank</th>
    <th class="num" id="thDelta">Δ</th>
  </tr>`;
  bindSelAll();
}
function bindSelAll() {
  const box = $('selAll');
  if (!box) return;
  box.onchange = (e) => {
    if (e.target.checked) {
      VISIBLE.forEach((c) => { if (S.cmp.length < MAX_CMP && !S.cmp.includes(c)) S.cmp.push(c); });
    } else {
      S.cmp = S.cmp.filter((c) => !VISIBLE.includes(c));
    }
    updateTray(); render();
  };
}

/* ---- rolling consistency helpers --------------------------------------- */
const RT_TRIM = [0, 2, 4]; // 1Y, 3Y, 5Y positions in u/d/ul
const Q_TEXT = {
  no_bench: 'no benchmark series',
  unmapped_category: 'category not in the benchmark map',
  not_rated_debt: 'debt screens need credit/maturity data from AMC factsheets',
  no_price_series: 'no official price series (ETFs are not judged on NAV)',
  insufficient_windows: 'not enough valid rolling windows',
  short_sample: 'short sample',
};
function qText(q) { return Q_TEXT[q] || q || 'not available'; }
function rtOf(s) { return (s && s._series && s._series.rt) || (s && s.rt) || null; }
function ixOf(s) { return (s && s._series && s._series.ix) || (s && s.ix) || null; }
function rtC(s, idx) { const r = rtOf(s); return r && r.c ? r.c[idx] : null; }
function rtD(s, idx) { const r = rtOf(s); return r && r.d ? r.d[idx] : null; }
function rtX(s, idx) { const r = rtOf(s); return r && r.x ? r.x[idx] : null; }
function rtUlCompact(s) { const r = rtOf(s); return r && Array.isArray(r.ul) && r.ul.length && typeof r.ul[0] === 'number' ? r.ul : null; }
function rtUlFull(s, idx) { const r = rtOf(s); return r && Array.isArray(r.ul) && r.ul.length === 3 ? r.ul[idx] : null; }
function ixVal(s, field, idx) { const r = ixOf(s); return r && r[field] ? r[field][idx] : null; }
function benchLabel(rt) {
  if (!rt || !rt.bk) return '—';
  const src = (S.meta.benchmark_sources || {})[rt.bk];
  return ((src && src.label) || rt.bk).replace(/ TRI$/, '');
}
function benchBadge(rt) {
  if (!rt || !rt.bk) return '<span class="muted">—</span>';
  const src = (S.meta.benchmark_sources || {})[rt.bk] || {};
  const code = rt.bs === 'off' ? 'TRI' : (rt.bs === 'prx' ? 'Proxy' : '');
  const fb = rt.fb ? ' · fallback' : '';
  const cls = rt.bs === 'off' ? 'tri' : (rt.bs === 'prx' ? 'proxy' : '');
  const title = src.source === 'index_fund_nav_proxy'
    ? `index-fund NAV proxy${src.proxy_code ? ' · code ' + src.proxy_code : ''}` : (src.source || '');
  return `<span class="badge ${cls}" title="${title}">${code}${fb}</span>`;
}
const MIN_RC_WINDOWS = 104;
const MIN_UP_DOWN = 30;
const MIN_ULCER_WEEKS = 52;

/* Score cells always keep the wins/valid pair visible; when a score is withheld
   (below the minimum sample), the sub-line says why instead of leaving a bare “—”. */
function metricCell(m, title = '', opts = {}) {
  if (m === null || m === undefined) return `<span class="muted" title="${title || 'no score'}">—</span>`;
  const compact = !!opts.compact;
  const kind = opts.kind || 'consistency';
  const min = opts.min || (kind === 'consistency' ? MIN_RC_WINDOWS : MIN_UP_DOWN);
  const s = m[0], w = m[1], n = m[2];
  if (s === null || s === undefined) {
    const why = n ? `needs ${min}` : 'none yet';
    const sub = compact ? `${w}/${n} · ${why}` : `${w}/${n} windows · ${why}`;
    return `<span class="muted" title="${title || 'Not enough windows for a score yet'}">—</span><span class="sub">${sub}</span>`;
  }
  const cls = s >= 70 ? 'pos' : (s < 50 ? 'neg' : '');
  return `<span class="${cls}">${s.toFixed(1)}%</span><span class="sub">${w}/${n}${compact ? '' : ' windows'}</span>`;
}
function ulCell(u, opts = {}) {
  const compact = !!opts.compact;
  if (!u) return '<span class="muted" title="Needs 52 weekly drawdown observations">—</span>';
  const s = u[0], n = u[1], f = u[2], b = u[3];
  if (s === null || s === undefined) {
    return `<span class="muted" title="Needs 52 weekly drawdown observations">—</span>`
      + `<span class="sub">${n}w · needs ${MIN_ULCER_WEEKS}</span>`;
  }
  const cls = s >= 60 ? 'pos' : (s < 45 ? 'neg' : '');
  const sub = `${n}w · index ${f} vs ${b}`;
  const tip = opts.title || `${n} weeks · median 13-week drawdown index ${f} (fund) vs ${b} (benchmark); lower is better`;
  return `<span class="${cls}" title="${tip}">${s.toFixed(1)}%</span><span class="sub">${sub}</span>`;
}
function xCell(x, opts = {}) {
  if (!x) {
    return '<span class="muted" title="Needs 12 monthly pairs">—</span>'
      + (opts.compact ? '' : '<span class="sub">needs 12 monthly pairs</span>');
  }
  const signed = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
  const ret = `<span class="${x[0] >= 0 ? 'pos' : 'neg'}">${signed(x[0])} pp</span>`;
  const risk = `<span>${signed(x[1])} pp</span>`;
  if (opts.compact) return ret + `<span class="sub">risk ${signed(x[1])} pp</span>`;
  return `<span class="xpair">${ret}<em>· return gap</em></span>`
    + `<span class="sub xpair">${risk}<em>· risk gap</em></span>`;
}
function ixCell(ix, field, idx) {
  if (!ix || ix.q || !ix[field]) return '<span class="muted">—</span>';
  const v = ix[field][idx];
  if (v === null || v === undefined) return '<span class="muted">—</span>';
  const rank = field === 'te' ? ix.rk?.[idx] : ix.rkd?.[idx];
  return `<span>${v.toFixed(2)}%</span><span class="sub">${rank ? '#' + rank : ''}</span>`;
}

function renderConsistency() {
  if (!S.cat) return;
  const isIndex = S.cat.name === 'Index Fund' || S.cat.name === 'ETF';
  const isDebt = S.cat.asset === 'Debt';
  const planTotal = S.cat.schemes.filter((s) => s.p === S.plan).length;
  $('catTitle').textContent = S.cat.name;
  $('consPresets').hidden = isDebt;
  const topBtn = $('consPresets').querySelector('[data-preset="top10"]');
  if (topBtn) topBtn.hidden = !isIndex;
  if (S.preset === 'top10' && !isIndex) S.preset = null;
  $('catMeta').innerHTML = `${S.cat.asset} · ${planTotal} ${S.plan} growth schemes · rolling consistency `
    + `(benchmark from ${isIndex ? 'tracked index' : 'category map'})`;
  $('ctxHint').textContent = `Consistency screen · ${S.plan} · 1Y–5Y rolling windows`;
  $('empty').textContent = 'No schemes match.';
  if (isDebt) {
    $('catMeta').innerHTML = `${S.cat.asset} · ${planTotal} ${S.plan} schemes · <b>Not rated</b> — credit-quality/maturity data is not in AMFI; risk facts only`;
    $('ctxHint').textContent = 'Not rated — risk facts only, no return-consistency score';
    $('tbl').classList.remove('cons');
    $('tblHead').innerHTML = `<tr><th class="selcol"><input type="checkbox" id="selAll" title="Select all visible" aria-label="Select all visible"></th>
      <th class="num">#</th><th class="sortable" data-sort="name">Scheme</th><th class="sortable" data-sort="amc">Fund house</th>
      <th class="num">Vol 1Y</th><th class="num">Vol 3Y</th><th class="num">Vol 5Y</th><th class="num">Max DD 3Y</th><th class="num">Max DD 5Y</th></tr>`;
    bindSelAll();
    let drows = S.cat.schemes.filter((s) => s.p === S.plan);
    if (S.search) drows = drows.filter((s) => (s.dn || '').toLowerCase().includes(S.search) || s.n.toLowerCase().includes(S.search));
    drows.sort((a, b) => {
      if (S.sort === 'name') { const x = a.n.toLowerCase(), y = b.n.toLowerCase(); return x > y ? (S.sortDesc ? -1 : 1) : (x < y ? (S.sortDesc ? 1 : -1) : 0); }
      if (S.sort === 'amc') { const x = (a.a || '').toLowerCase(), y = (b.a || '').toLowerCase(); return x > y ? (S.sortDesc ? -1 : 1) : (x < y ? (S.sortDesc ? 1 : -1) : 0); }
      const x = (((a.rt || {}).rf || {}).v || [])[1], y = (((b.rt || {}).rf || {}).v || [])[1];
      if (x == null) return 1; if (y == null) return -1;
      return (x > y ? 1 : -1) * (S.sortDesc ? -1 : 1);
    });
    drows = drows.slice(0, S.n); S.lastRows = drows; VISIBLE = drows.map((s) => s.c);
    const tb = $('rows'); tb.innerHTML = '';
    drows.forEach((s, i) => {
      const rf = (s.rt || {}).rf || {}; const v = rf.v || [null, null, null], dd = rf.d || [null, null];
      const tr = document.createElement('tr'); if (S.sel === s.c) tr.className = 'on';
      const checked = S.cmp.includes(s.c) ? ' checked' : '';
      tr.innerHTML = `<td class="selcol"><input type="checkbox" data-code="${s.c}"${checked} aria-label="Select for comparison"></td>
        <td class="num muted">${i + 1}</td><td class="name"><b>${s.dn || s.n}</b>${s.g ? `<span class="tag">${s.g}</span>` : ''}</td>
        <td class="muted">${s.a || '—'}</td>
        <td class="num">${v[0] == null ? '—' : v[0].toFixed(2) + '%'}</td><td class="num">${v[1] == null ? '—' : v[1].toFixed(2) + '%'}</td>
        <td class="num">${v[2] == null ? '—' : v[2].toFixed(2) + '%'}</td>
        <td class="num neg">${dd[0] == null ? '—' : dd[0].toFixed(2) + '%'}</td><td class="num neg">${dd[1] == null ? '—' : dd[1].toFixed(2) + '%'}</td>`;
      tr.onclick = () => { S.sel = s.c; render(); openDetail(s); };
      const cb = tr.querySelector('input[type="checkbox"]'); cb.onclick = (e) => { e.stopPropagation(); toggleCmp(s.c, cb.checked); };
      tb.appendChild(tr);
    });
    const allBox = $('selAll');
    if (allBox) { allBox.checked = VISIBLE.length > 0 && VISIBLE.every((c) => S.cmp.includes(c)); allBox.indeterminate = !allBox.checked && VISIBLE.some((c) => S.cmp.includes(c)); }
    $('empty').hidden = drows.length > 0;
    if (!drows.length) $('empty').textContent = 'No schemes match.';
    $('presetNote').textContent = '';
    return;
  }
  $('tbl').classList.add('cons');
  let rows = S.cat.schemes.filter((s) => s.p === S.plan);
  if (S.search) rows = rows.filter((s) => (s.dn || '').toLowerCase().includes(S.search) || s.n.toLowerCase().includes(S.search));
  const preset = S.preset;
  if (preset === 'c70') {
    rows = rows.filter((s) => {
      const c3 = rtC(s, 2), c5 = rtC(s, 4);
      const dd = [rtD(s, 2), rtD(s, 1), rtD(s, 0)].find((x) => x && x[2] >= 30);
      return c3 && c3[0] !== null && c3[0] >= 70 && c5 && c5[0] !== null && c5[0] >= 70
        && dd && dd[0] !== null && dd[0] >= 70;
    });
  } else if (preset === 'x') {
    rows = rows.filter((s) => {
      const r = rtOf(s); if (!r || !r.x) return false;
      return r.x.every((x) => x && x[0] > 0 && x[1] < 0);
    });
  } else if (preset === 'top10') {
    rows = rows.filter((s) => { const ix = ixOf(s); return ix && ix.top10; });
  }
  const pick = (s) => {
    if (S.sort === 'name') return s.n.toLowerCase();
    if (S.sort === 'amc') return (s.a || '').toLowerCase();
    if (isIndex) {
      const map = { te3: ['te', 2], te5: ['te', 4], td3: ['td', 2], td5: ['td', 4] };
      const m = map[S.sort]; return m ? ixVal(s, m[0], m[1]) : null;
    }
    if (S.sort === 'c3') return (rtC(s, 2) || [])[0];
    if (S.sort === 'c5') return (rtC(s, 4) || [])[0];
    if (S.sort === 'd5') return (rtD(s, 2) || [])[0];
    if (S.sort === 'ul5') return (rtUlCompact(s) || [])[0];
    return null;
  };
  rows.sort((a, b) => {
    const x = pick(a), y = pick(b);
    if (x === y) return a.n.localeCompare(b.n);
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return (x > y ? 1 : -1) * (S.sortDesc ? -1 : 1);
  });
  rows = rows.slice(0, S.n);
  S.lastRows = rows;

  const tipC = 'Share of rolling windows in which the fund beat its benchmark. Needs at least 104 windows.';
  const tipD = 'Share of 5-year windows in which the benchmark fell and the fund beat it. Needs at least 30 down-market windows.';
  const tipU = 'Share of weeks over 5 years when the fund\'s 13-week drawdown was smaller than the benchmark\'s. Needs 52 weeks.';
  const head = isIndex
    ? `<tr><th class="selcol"><input type="checkbox" id="selAll" title="Select all visible" aria-label="Select all visible"></th>
       <th class="num">#</th><th class="sortable" data-sort="name">Scheme</th>
       <th class="sortable" data-sort="amc">Fund house</th><th>Benchmark</th>
       <th class="num sortable" data-sort="te3"><span class="th-tip" role="button" tabindex="0" data-tip="Tracking error over 3 years: how far the fund's monthly returns strayed from its index (annualised). Lower is better.">TE 3Y</span></th>
       <th class="num sortable" data-sort="te5"><span class="th-tip" role="button" tabindex="0" data-tip="Tracking error over 5 years: how far the fund's monthly returns strayed from its index (annualised). Lower is better.">TE 5Y</span></th>
       <th class="num sortable" data-sort="td3"><span class="th-tip" role="button" tabindex="0" data-tip="Tracking difference over 3 years: fund CAGR minus index CAGR. Positive means the fund beat the index.">TD 3Y</span></th>
       <th class="num sortable" data-sort="td5"><span class="th-tip" role="button" tabindex="0" data-tip="Tracking difference over 5 years: fund CAGR minus index CAGR. Positive means the fund beat the index.">TD 5Y</span></th>
       <th><span class="th-tip" role="button" tabindex="0" data-tip="In the top 10 on both tracking error and tracking difference for every tenure (1Y–5Y).">Top-10</span></th></tr>`
    : `<tr><th class="selcol"><input type="checkbox" id="selAll" title="Select all visible" aria-label="Select all visible"></th>
       <th class="num">#</th><th class="sortable" data-sort="name">Scheme</th>
       <th class="sortable" data-sort="amc">Fund house</th><th>Benchmark</th>
       <th class="num sortable" data-sort="c3"><span class="th-tip" role="button" tabindex="0" data-tip="${tipC}">Consistency 3Y</span></th>
       <th class="num sortable" data-sort="c5"><span class="th-tip" role="button" tabindex="0" data-tip="${tipC}">Consistency 5Y</span></th>
       <th class="num sortable" data-sort="d5"><span class="th-tip" role="button" tabindex="0" data-tip="${tipD}">Downside 5Y</span></th>
       <th class="num sortable" data-sort="ul5"><span class="th-tip" role="button" tabindex="0" data-tip="${tipU}">Ulcer 5Y</span></th></tr>`;
  $('tblHead').innerHTML = head;
  bindSelAll();

  const tb = $('rows'); tb.innerHTML = '';
  rows.forEach((s, i) => {
    const rt = rtOf(s) || {};
    const ix = ixOf(s);
    const tr = document.createElement('tr');
    if (S.sel === s.c) tr.className = 'on';
    const checked = S.cmp.includes(s.c) ? ' checked' : '';
    let cells = `<td class="selcol"><input type="checkbox" data-code="${s.c}"${checked} aria-label="Select for comparison"></td>
      <td class="num muted">${i + 1}</td>
      <td class="name" title="${s.n.replace(/"/g, '&quot;')}"><b>${s.dn || s.n}</b>${s.g ? `<span class="tag">${s.g}</span>` : ''}</td>
      <td class="muted">${s.a || '—'}</td>
      <td>${rt.bk ? `${benchLabel(rt)} ${benchBadge(rt)}` : `<span class="muted" title="${qText(rt.q)}">${qText(rt.q)}</span>`}</td>`;
    if (isIndex) {
      cells += `<td class="num">${ixCell(ix, 'te', 2)}</td><td class="num">${ixCell(ix, 'te', 4)}</td>`
        + `<td class="num">${ixCell(ix, 'td', 2)}</td><td class="num">${ixCell(ix, 'td', 4)}</td>`
        + `<td>${ix && ix.top10 ? '<span class="badge tri">top-10 all tenures</span>' : (ix && ix.q ? `<span class="muted" title="${qText(ix.q)}">—</span>` : '<span class="muted">—</span>')}</td>`;
    } else {
      const ul = rtUlCompact(s);
      cells += `<td class="num">${metricCell(rtC(s, 2), rt.q ? qText(rt.q) : '', { compact: true })}</td>`
        + `<td class="num">${metricCell(rtC(s, 4), rt.q ? qText(rt.q) : '', { compact: true })}</td>`
        + `<td class="num">${metricCell(rtD(s, 2), 'benchmark downside windows', { compact: true, kind: 'updown' })}</td>`
        + `<td class="num">${ulCell(ul, { compact: true })}</td>`;
    }
    tr.innerHTML = cells;
    tr.onclick = () => { S.sel = s.c; render(); openDetail(s); };
    const cb = tr.querySelector('input[type="checkbox"]');
    cb.onclick = (e) => { e.stopPropagation(); toggleCmp(s.c, cb.checked); };
    tb.appendChild(tr);
  });
  VISIBLE = rows.map((s) => s.c);
  const allBox = $('selAll');
  if (allBox) {
    allBox.checked = VISIBLE.length > 0 && VISIBLE.every((c) => S.cmp.includes(c));
    allBox.indeterminate = !allBox.checked && VISIBLE.some((c) => S.cmp.includes(c));
  }
  $('empty').hidden = rows.length > 0;
  const notes = { c70: '3Y & 5Y consistency ≥70% and downside ≥70% (longest downside denominator with n≥30)', x: 'beat benchmark return and risk over 1–5Y', top10: 'top-10 by TE and TD in every tenure' };
  $('presetNote').textContent = preset ? `· ${notes[preset] || preset} · ${rows.length} match${rows.length === 1 ? '' : 'es'}` : '';
}

/* ---- consistency detail ------------------------------------------------- */
async function loadBench(key) {
  if (BENCH_CACHE[key]) return BENCH_CACHE[key];
  const res = await fetch(`data/bench/${key}.json`);
  if (!res.ok) return null;
  BENCH_CACHE[key] = await res.json();
  return BENCH_CACHE[key];
}
function fullRt(s) { return (s._series && s._series.rt) || s.rt || null; }

function sipOutcomesHtml(s) {
  const rs = s && s._series && s._series.rs;
  if (!rs) return '';
  const first = firstNavInfo(s);
  const order = ['3Y', '5Y', '7Y'];
  const pct = (v) => (v === null || v === undefined || !Number.isFinite(v)) ? '—'
    : `<span class="${cls(v)}">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</span>`;
  const plain = (v) => (v === null || v === undefined || !Number.isFinite(v)) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
  const lines = [];
  const limited = [];
  let rows = '';
  order.forEach((key) => {
    const rec = rs[key];
    const n = rec && rec.n ? rec.n : 0;
    const years = parseInt(key, 10);
    if (n > 0) {
      if (rec.q === 'short_sample') limited.push(key);
      rows += `<tr><td data-label="Held for">${key}</td>`
        + `<td data-label="Start dates">${n}${rec.q === 'short_sample' ? ' <span class="badge">limited</span>' : ''}</td>`
        + `<td data-label="Worst">${pct(rec.min)}</td>`
        + `<td data-label="10th pct">${pct(rec.p10)}</td>`
        + `<td data-label="Median">${pct(rec.p50)}</td>`
        + `<td data-label="90th pct">${pct(rec.p90)}</td>`
        + `<td data-label="Best">${pct(rec.max)}</td></tr>`;
      lines.push(`<b>${key} SIPs</b> (${n} start${n === 1 ? '' : 's'}): median ${plain(rec.p50)}, ranging from ${plain(rec.min)} (worst) to ${plain(rec.max)} (best).`);
    } else {
      const end = first ? addYearsISO(first.date, years) : null;
      const futureEnd = end && end > (S.meta.as_of || '');
      rows += `<tr><td data-label="Held for">${key}<span class="sub">not enough history yet</span></td>`
        + `<td data-label="Start dates">0</td><td data-label="Worst">—</td><td data-label="10th pct">—</td>`
        + `<td data-label="Median">—</td><td data-label="90th pct">—</td><td data-label="Best">—</td></tr>`;
      lines.push(`<b>${key} SIPs:</b> no complete window yet${futureEnd ? ` — the first one can finish around <b>${prettyDate(end)}</b>.` : '.'}`);
    }
  });
  if (!rows) return '';
  const limitedNote = limited.length
    ? `<p class="cons-note"><b>Limited sample:</b> ${limited.join(' and ')} ${limited.length > 1 ? 'have' : 'has'} fewer than 36 start dates, so one start can skew the range. Treat these percentiles as indicative.</p>`
    : '';
  const sipTip = 'Each row holds a monthly SIP for a full 3, 5 or 7 years. There is one outcome for every quarter-start date (Jan, Apr, Jul, Oct) with a complete run. Worst = lowest annualised return (XIRR); Median = middle outcome; Best = highest. Limited means fewer than 36 start dates. Percentiles only — not an average.';
  return `<div class="cons-block"><h4>Rolling SIP outcomes <button type="button" class="th-tip" data-tip="${sipTip}" aria-label="How to read Rolling SIP outcomes"></button></h4>`
    + `<p class="cons-sub">If you had invested <b>₹1,000 a month on the 5th</b> for a full 3, 5 or 7 years, starting once each quarter (Jan, Apr, Jul, Oct), what annualised return (XIRR) would you have earned? Each start date is one outcome.</p>`
    + '<div class="cons-scroll"><table class="cons-table stack"><thead><tr><th>Held for</th><th>Start dates</th><th>Worst</th><th>10th pct</th><th>Median</th><th>90th pct</th><th>Best</th></tr></thead><tbody>'
    + rows + '</tbody></table></div>'
    + limitedNote
    + `<p class="cons-interp">${lines.join('<br>')}</p>`
    + '</div>';
}

async function renderConsistencyDetail(s) {
  const box = $('consBody'); const badge = $('consBadge'); const note = $('consChartNote');
  if (!box) return;
  const rt = fullRt(s);
  const ix = ixOf(s);
  const hasMetric = !!(rt && rt.c);
  const tools = document.querySelector('#consistency .cons-tools');
  if (tools) tools.hidden = !hasMetric;
  const howBtn = $('consHowBtn'), howBox = $('consHow');
  if (howBtn) howBtn.hidden = !hasMetric;
  if (howBox && !hasMetric) { howBox.hidden = true; if (howBtn) howBtn.setAttribute('aria-expanded', 'false'); }
  if (badge) {
    badge.hidden = !hasMetric;
    badge.innerHTML = hasMetric && rt.bk ? `${benchLabel(rt)} ${benchBadge(rt)}` : '';
  }
  if (note) note.textContent = '';
  if (!rt || (!rt.c && rt.q)) {
    const reason = rt ? rt.q : null;
    let msg = `<div class="cons-empty"><b>${reason === 'not_rated_debt' ? 'Not rated — ' : ''}</b>${qText(reason || 'no_bench')}.`
      + (reason === 'no_price_series' ? ' An ETF needs its official price series; NAV is not used for tracking error.' : '')
      + '</div>';
    if (rt && rt.rf) {
      const v = rt.rf.v || [null, null, null], dd = rt.rf.d || [null, null];
      msg += `<div class="cons-block" style="margin-top:10px"><h4>Risk facts</h4><div class="cons-scroll"><table class="cons-table stack facts"><thead><tr>
        <th>Vol 1Y</th><th>Vol 3Y</th><th>Vol 5Y</th><th>Max DD 3Y</th><th>Max DD 5Y</th></tr></thead><tbody><tr>
        <td data-label="Vol 1Y">${v[0] == null ? '—' : v[0].toFixed(2) + '%'}</td><td data-label="Vol 3Y">${v[1] == null ? '—' : v[1].toFixed(2) + '%'}</td>
        <td data-label="Vol 5Y">${v[2] == null ? '—' : v[2].toFixed(2) + '%'}</td><td data-label="Max DD 3Y">${dd[0] == null ? '—' : dd[0].toFixed(2) + '%'}</td>
        <td data-label="Max DD 5Y">${dd[1] == null ? '—' : dd[1].toFixed(2) + '%'}</td></tr></tbody></table></div></div>`;
    }
    box.innerHTML = msg;
    clearConsChart();
    return;
  }
  const rows = (rt.c || []).map((c, idx) => ({ c, idx }));
  const tips = {
    period: 'Length of each rolling window: every block of this many years ending on a Friday.',
    consistency: 'Share of rolling windows in which the fund returned more than its benchmark. A score appears once at least 104 windows exist; before that you see — and how many windows exist so far.',
    up: 'Share of windows where the fund beat the benchmark, counting only windows in which the benchmark rose. Needs at least 30 such windows.',
    down: 'Share of windows where the fund beat the benchmark, counting only windows in which the benchmark fell. Needs at least 30 such windows.',
    gap: 'Return gap = fund CAGR minus benchmark CAGR over the whole period (positive is better). Risk gap = fund volatility minus benchmark volatility (negative means the fund moved less).',
    ulcer: 'Share of weeks when the fund 13-week drawdown was smaller than the benchmark. The Ulcer Index measures drawdown depth; lower is better. Needs 52 weekly observations. It is measured over the last 1 / 3 / 5 years, so it can exist even without full 5Y rolling-return windows.',
  };
  const naTip = 'Reported for 1Y, 3Y and 5Y only.';
  const showIndexBlock = !!ix;
  let h = `<div class="cons-grid${showIndexBlock ? '' : ' solo'}"><div class="cons-block"><h4>Rolling window consistency (fund vs benchmark)</h4>`;
  h += '<div class="cons-scroll"><table class="cons-table stack"><thead><tr>'
    + `<th><button type="button" class="th-tip" data-tip="${tips.period}">Period</button></th>`
    + `<th><button type="button" class="th-tip" data-tip="${tips.consistency}">Beat benchmark</button></th>`
    + `<th><button type="button" class="th-tip" data-tip="${tips.up}">Up markets</button></th>`
    + `<th><button type="button" class="th-tip" data-tip="${tips.down}">Down markets</button></th>`
    + `<th><button type="button" class="th-tip" data-tip="${tips.gap}">Gap vs benchmark</button></th>`
    + `<th><button type="button" class="th-tip" data-tip="${tips.ulcer}">Drawdown score</button></th>`
    + '</tr></thead><tbody>';
  const periodLbl = ['1Y', '2Y', '3Y', '4Y', '5Y'];
  for (const { c, idx } of rows) {
    const t = RT_TRIM.indexOf(idx);
    const u = t >= 0 && rt.u ? rt.u[t] : null;
    const d = t >= 0 && rt.d ? rt.d[t] : null;
    const ul = t >= 0 ? rtUlFull(s, t) : null;
    const x = rt.x ? rt.x[idx] : null;
    h += `<tr><td data-label="Period">${periodLbl[idx]}</td>`
      + `<td data-label="Beat benchmark">${metricCell(c)}</td>`
      + `<td data-label="Up markets">${t >= 0 ? metricCell(u, 'benchmark-up windows', { kind: 'updown' }) : `<span class="muted" title="${naTip}">—</span>`}</td>`
      + `<td data-label="Down markets">${t >= 0 ? metricCell(d, 'benchmark-down windows', { kind: 'updown' }) : `<span class="muted" title="${naTip}">—</span>`}</td>`
      + `<td data-label="Gap vs benchmark">${xCell(x)}</td>`
      + `<td data-label="Drawdown score">${t >= 0 ? ulCell(ul) : `<span class="muted" title="${naTip}">—</span>`}</td></tr>`;
  }
  h += '</tbody></table></div>';
  h += '<p class="cons-note"><b>How to read:</b> each score is the share of rolling windows the fund won against its benchmark. '
    + '<b>—</b> means there is not enough history yet — it is not a zero or a failure. Open <b>How to read this</b> above for definitions. '
    + 'Past behaviour only, not a forecast.</p></div>';

  if (showIndexBlock) {
    h += '<div class="cons-block">';
    if (!ix.q) {
      h += `<h4>Index tracking${ix.g ? ` · group of ${ix.g}` : ''}${ix.top10 ? ' · top-10 all tenures' : ''}</h4>`;
    const ixTips = {
      te: 'Tracking error: annualised volatility of monthly fund-minus-index returns. Lower is better.',
      td: 'Tracking difference: fund CAGR minus index CAGR. Positive means the fund beat the index.',
    };
    h += '<div class="cons-scroll"><table class="cons-table stack"><thead><tr><th>Period</th>'
      + `<th><button type="button" class="th-tip" data-tip="${ixTips.te}">TE</button></th>`
      + `<th><button type="button" class="th-tip" data-tip="${ixTips.td}">TD</button></th>`
      + '<th><button type="button" class="th-tip" data-tip="Rank within the tracked-index group on tracking error. Lower rank number is better.">TE rank</button></th>'
      + '<th><button type="button" class="th-tip" data-tip="Rank within the tracked-index group on tracking difference. Lower rank number is better.">TD rank</button></th></tr></thead><tbody>';
    for (let idx = 0; idx < 5; idx++) {
      h += `<tr><td data-label="Period">${periodLbl[idx]}</td><td data-label="TE">${ix.te[idx] === null ? '—' : ix.te[idx].toFixed(2) + '%'}</td>`
        + `<td data-label="TD">${ix.td[idx] === null ? '—' : (ix.td[idx] >= 0 ? '+' : '') + ix.td[idx].toFixed(2) + '%'}</td>`
        + `<td data-label="TE rank">${ix.rk && ix.rk[idx] ? '#' + ix.rk[idx] : '—'}</td><td data-label="TD rank">${ix.rkd && ix.rkd[idx] ? '#' + ix.rkd[idx] : '—'}</td></tr>`;
    }
      h += `</tbody></table></div><p class="cons-note"><b>TE</b> = tracking error (annualised volatility of monthly fund-minus-index returns; lower is better). `
        + `<b>TD</b> = tracking difference (fund CAGR − index CAGR; positive means the fund beat the index). `
        + `Source: ${ix.src === 'tri' ? 'official TRI' : 'index-fund NAV'}.</p>`;
    } else {
      h += `<h4>Index tracking</h4><p class="cons-note">${qText(ix.q)}</p>`;
    }
    h += '</div>';
  }
  h += '</div>';

  let extra = '';
  if (rt.p && (rt.p[0] || rt.p[1])) {
    const distTip = 'The fund\'s own annualised return for every completed 3-year and 5-year rolling window, shown as a range. Worst = lowest return; 10th percentile = only 10% of windows were lower; Median = middle outcome; 90th percentile = only 10% were higher; Best = highest. There is no average.';
    extra += `<div class="cons-block"><h4>Own rolling-return distribution <button type="button" class="th-tip" data-tip="${distTip}" aria-label="How to read Own rolling-return distribution"></button></h4>`
      + '<p class="cons-sub">The fund\'s own annualised returns over each completed 3-year or 5-year rolling window — not compared with the benchmark. Each column is a percentile across those windows; there is no average.</p>'
      + '<div class="cons-scroll"><table class="cons-table stack"><thead><tr><th>Window</th><th>Worst</th><th>10th pct</th><th>Median</th><th>90th pct</th><th>Best</th></tr></thead><tbody>';
    [['3Y', rt.p[0]], ['5Y', rt.p[1]]].forEach(([label, arr]) => {
      const val = (v) => v === null || v === undefined ? '—' : `<span class="${cls(v)}">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</span>`;
      if (!arr) {
        extra += `<tr><td data-label="Window">${label}<span class="sub">not enough windows yet</span></td>`
          + '<td data-label="Worst">—</td><td data-label="10th pct">—</td><td data-label="Median">—</td><td data-label="90th pct">—</td><td data-label="Best">—</td></tr>';
        return;
      }
      extra += `<tr><td data-label="Window">${label}</td><td data-label="Worst">${val(arr[3])}</td><td data-label="10th pct">${val(arr[0])}</td>`
        + `<td data-label="Median">${val(arr[1])}</td><td data-label="90th pct">${val(arr[2])}</td><td data-label="Best">${val(arr[4])}</td></tr>`;
    });
    extra += '</tbody></table></div></div>';
  }
  if (s._series && s._series.rs) extra += sipOutcomesHtml(s);
  if (extra) h += `<div class="cons-extra">${extra}</div>`;

  box.innerHTML = h;
  await drawConsistencyDetail(s);
}

function clearConsChart() {
  const c = $('consChart'); if (c) { c.hidden = false; const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height); }
  const leg = $('consChartLegend'); if (leg) { leg.innerHTML = ''; leg.hidden = false; }
  const box = $('consChartEmpty'); if (box) { box.hidden = true; box.innerHTML = ''; }
  const why = $('consChartWhy'); if (why) why.textContent = '';
  const note = $('consChartNote'); if (note) note.textContent = '';
  const fig = document.querySelector('#consistency .cons-chart'); if (fig) fig.hidden = true;
}
function showConsChartCanvas() {
  const c = $('consChart'); if (c) c.hidden = false;
  const leg = $('consChartLegend'); if (leg) leg.hidden = false;
  const box = $('consChartEmpty'); if (box) { box.hidden = true; box.innerHTML = ''; }
  const fig = document.querySelector('#consistency .cons-chart'); if (fig) fig.hidden = false;
}
function showConsChartEmpty(title, bodyHtml) {
  const fig = document.querySelector('#consistency .cons-chart'); if (!fig) return;
  fig.hidden = false;
  const c = $('consChart'); if (c) c.hidden = true;
  const leg = $('consChartLegend'); if (leg) { leg.hidden = true; leg.innerHTML = ''; }
  const why = $('consChartWhy'); if (why) why.textContent = '';
  const box = $('consChartEmpty');
  if (box) { box.hidden = false; box.innerHTML = `<b>${title}</b><span>${bodyHtml}</span>`; }
}
function emptyRollingReason(s, bench, years) {
  const dates = S.meta.dates || [];
  const nav = s._series.nav || [];
  const fi = nav.findIndex((v) => v !== null && v !== undefined);
  if (fi < 0) return { title: `No ${years}-year rolling windows`, body: 'This fund has no weekly NAV observations in the data.' };
  const fundStart = dates[fi];
  const bl = (bench && bench.levels) || [];
  const bi = bl.findIndex((v) => v !== null && v !== undefined);
  const benchStart = bi >= 0 ? dates[bi] : null;
  const fundLater = !benchStart || fundStart >= benchStart;
  const later = fundLater ? fundStart : benchStart;
  const who = fundLater ? 'fund’s NAV history' : 'benchmark’s history';
  const possible = addYearsISO(later, years);
  const asOf = S.meta.as_of || dates[dates.length - 1] || '';
  if (possible > asOf) {
    return {
      title: `No ${years}-year rolling windows yet`,
      body: `The ${who} starts on <b>${prettyDate(later)}</b>. A ${years}-year rolling window needs ${years} full years of returns, so the first one can end around <b>${prettyDate(possible)}</b>. The latest data is ${prettyDate(asOf)}.`,
    };
  }
  return {
    title: `No ${years}-year rolling windows yet`,
    body: `History is long enough, but there is no continuous ${years}-year stretch without missing weekly NAV or benchmark observations, which a rolling window needs.`,
  };
}

async function drawConsistencyDetail(s) {
  const rt = fullRt(s); const note = $('consChartNote'); const leg = $('consChartLegend'); const why = $('consChartWhy');
  if (!rt || !rt.bk || !s._series || !s._series.nav) { clearConsChart(); return; }
  const bench = await loadBench(rt.bk);
  if (S.sel !== s.c) return;
  const years = S.consSpan === '5Y' ? 5 : 3;
  if (!bench) {
    showConsChartEmpty('Benchmark series unavailable', 'The benchmark needed for this comparison could not be loaded, so no rolling chart can be drawn.');
    if (note) note.textContent = 'benchmark unavailable';
    return;
  }
  const dates = S.meta.dates;
  const nav = s._series.nav; const blevels = bench.levels;
  const times = dates.map((d) => Date.parse(d + 'T00:00:00Z') / 86400000);
  const pref = [0];
  for (let i = 0; i < nav.length; i++) pref[i + 1] = pref[i] + (nav[i] === null || nav[i] === undefined ? 1 : 0);
  const ptsF = [], ptsB = []; const spreads = [];
  for (let i = 0; i < times.length; i++) {
    const j = upperBound(times, times[i] - Math.round(365.25 * years)) - 1;
    if (j < 0 || nav[i] == null || nav[j] == null || blevels[i] == null || blevels[j] == null) continue;
    if (pref[i + 1] - pref[j] !== 0 || times[i] - times[j] <= 0) continue;
    const days = times[i] - times[j];
    const rf = (Math.pow(nav[i] / nav[j], 365.25 / days) - 1) * 100;
    const rb = (Math.pow(blevels[i] / blevels[j], 365.25 / days) - 1) * 100;
    ptsF.push({ label: dates[i], v: rf }); ptsB.push({ label: dates[i], v: rb }); spreads.push(rf - rb);
  }
  if (!ptsF.length) {
    const reason = emptyRollingReason(s, bench, years);
    showConsChartEmpty(reason.title, reason.body);
    if (note) note.textContent = `0 ${years}-year rolling windows`;
    return;
  }
  showConsChartCanvas();
  const ct = chartTokens();
  const benchName = (bench.label || 'Benchmark').replace(/\s+TRI$/, '');
  drawMulti($('consChart'), [
    { name: 'Fund', color: ct.series, pts: ptsF },
    { name: benchName, color: ct.series2, pts: ptsB },
  ], { tipPrefix: `${years}Y window ending`, tipFmt: (v) => (v >= 0 ? '+' : '') + v.toFixed(2) + '%' });
  const above = spreads.filter((x) => x > 0).length;
  const mn = Math.min(...spreads), mx = Math.max(...spreads);
  const sign = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
  if (note) {
    note.textContent = `${years}Y rolling · ${ptsF.length} weekly windows ending ${yearMonth(ptsF[0].label)} → ${yearMonth(ptsF[ptsF.length - 1].label)} · fund ahead in ${(100 * above / ptsF.length).toFixed(1)}% · return gap ${sign(mn)} to ${sign(mx)} pp`;
  }
  if (why) {
    const first = firstNavInfo(s);
    why.textContent = first
      ? `Plotted by window end date. The earliest ${years}-year window in this chart ends ${prettyDate(ptsF[0].label)}; the fund’s available NAV history starts ${prettyDate(first.date)} — a ${years}-year window needs ${years} full years of it.`
      : `Plotted by window end date, not start date: each point is the annualised return of the ${years} years ending on that date.`;
  }
  if (leg) leg.innerHTML = `<span><i style="background:var(--chart-series-1)"></i>Fund</span><span><i style="background:var(--chart-series-2)"></i>${benchName}</span>`;
}

function upperBound(arr, target) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] <= target) lo = mid + 1; else hi = mid; }
  return lo;
}

/* ---- share / CSV for the category view --------------------------------- */
function shareRankLink() {
  const p = new URLSearchParams();
  p.set('cat', S.slug); p.set('plan', S.plan); p.set('win', S.win); p.set('basis', S.basis);
  p.set('dir', S.dir); p.set('n', String(S.n)); p.set('view', S.view);
  if (S.preset) p.set('preset', S.preset);
  if (S.sort) p.set('sort', S.sort);
  if (!S.sortDesc) p.set('sortDesc', '0');
  if (S.search) p.set('q', S.search);
  const url = location.origin + location.pathname + '?' + p.toString();
  copyText(url);
  return url;
}

function rankCsvExport() {
  const rows = S.lastRows || [];
  const isIndex = S.cat.name === 'Index Fund' || S.cat.name === 'ETF';
  let head, lines = [];
  if (S.view === 'consistency' && S.cat.asset === 'Debt') {
    head = ['Scheme', 'Fund house', 'Plan', 'Vol 1Y', 'Vol 3Y', 'Vol 5Y', 'Max DD 3Y', 'Max DD 5Y', 'Reason'];
    lines.push(head.join(','));
    rows.forEach((s) => {
      const rf = (s.rt || {}).rf || {}; const v = rf.v || [null, null, null], dd = rf.d || [null, null];
      lines.push([s.n, s.a || '', s.p, v[0] ?? '', v[1] ?? '', v[2] ?? '', dd[0] ?? '', dd[1] ?? '', (s.rt || {}).q || '']
        .map((x) => `"${String(x).replace(/"/g, '""')}"`).join(','));
    });
  } else if (S.view === 'consistency') {
    head = ['Scheme', 'Fund house', 'Plan', 'Benchmark', 'Source', 'Consistency 3Y', 'Consistency 3Y wins', 'Consistency 3Y n',
      'Consistency 5Y', 'Consistency 5Y wins', 'Consistency 5Y n', 'Downside 5Y', 'Downside 5Y wins', 'Downside 5Y n',
      'Ulcer 5Y', 'Ulcer 5Y n', 'TE 3Y', 'TE 5Y', 'TD 3Y', 'TD 5Y', 'Top-10', 'Reason'];
    lines.push(head.join(','));
    rows.forEach((s) => {
      const rt = rtOf(s) || {}; const ix = ixOf(s) || {};
      const c3 = rtC(s, 2) || [null, '', ''], c5 = rtC(s, 4) || [null, '', ''], d5 = rtD(s, 2) || [null, '', ''];
      const ul = rtUlCompact(s) || [null, '', ''];
      const vals = [s.n, s.a || '', s.p, benchLabel(rt), rt.bs || '', c3[0] ?? '', c3[1] ?? '', c3[2] ?? '',
        c5[0] ?? '', c5[1] ?? '', c5[2] ?? '', d5[0] ?? '', d5[1] ?? '', d5[2] ?? '', ul[0] ?? '', ul[1] ?? '',
        ixVal(s, 'te', 2) ?? '', ixVal(s, 'te', 4) ?? '', ixVal(s, 'td', 2) ?? '', ixVal(s, 'td', 4) ?? '',
        ix && ix.top10 ? 'true' : '', rt.q || ''];
      lines.push(vals.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
    });
  } else {
    head = ['Scheme', 'Fund house', 'Plan', 'Category', 'Window', 'Return %', 'Rank', 'Rank denominator', 'Basis'];
    lines.push(head.join(','));
    rows.forEach((s) => {
      lines.push([s.n, s.a || '', s.p, S.cat.name, S.win, s.r[S.win] ?? '', rankOf(s) ?? '', totalOf(s) ?? '', S.basis]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
    });
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `mf-${S.view}-${S.slug || 'category'}-${S.meta.as_of}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  if (typeof toast === 'function') toast('CSV exported');
}

/* ---- methodology modal -------------------------------------------------- */
function openMethod() {
  renderMethodology();
  const card = document.querySelector('#methodModal .modal-card');
  if (card) card.scrollTop = 0;
  $('methodModal').hidden = false;
  document.body.classList.add('modal-open');
}
function closeMethod() {
  const m = $('methodModal'); if (m && !m.hidden) m.hidden = true;
  if ($('modal').hidden) document.body.classList.remove('modal-open');
}
function renderMethodology() {
  const m = S.meta.methodology || {};
  const src = S.meta.benchmark_sources || {};
  const labels = m.benchmark_labels || {};
  const label = (k) => (src[k] && src[k].label) || labels[k] || (k || '—');
  let h = '<h3>What is published</h3><p>For every mapped equity/hybrid scheme, rolling weekly windows of 1Y–5Y compare the fund with its category benchmark. '
    + 'Scores are <b>wins / valid windows</b>, with the denominator published; they are not a rating, star or recommendation.</p>'
    + '<ul><li><b>Consistency:</b> share of windows where fund return &gt; benchmark return. Requires ≥104 valid weekly windows.</li>'
    + '<li><b>Upside / downside:</b> the same comparison restricted to benchmark-up / benchmark-down windows; flat windows are excluded. Each requires ≥30 qualifying windows.</li>'
    + '<li><b>Excess return / risk:</b> trailing CAGR difference and monthly-volatility difference over 1Y–5Y; at least 12 monthly pairs.</li>'
    + '<li><b>Ulcer:</b> 13-week rolling weekly Ulcer Index compared with the benchmark; share of weeks with a lower Ulcer. Requires ≥52 weeks.</li>'
    + '<li><b>Rolling-return distribution:</b> p10/p50/p90/min/max only — never a mean.</li>'
    + '<li><b>Index tracking:</b> TE (monthly tracking-error stdev × √12) and TD (fund CAGR − index CAGR), ranked within the tracked-index group. ETFs need a price series and are not judged on NAV.</li></ul>';
  h += `<h3>Thresholds (display guidance only)</h3><p>Consistency good ≥ ${m.thresholds?.rc_good ?? 70}% · starting point ${m.thresholds?.rc_min ?? 60}% · downside good ≥ ${m.thresholds?.dn_good ?? 70}%. Guidance, not a score.</p>`;
  h += '<h3>Benchmark map</h3><div class="table-scroll"><table class="stack method-stack"><thead><tr><th>Category</th><th>Primary</th><th>Fallback / alternates</th></tr></thead><tbody>';
  Object.entries(m.benchmark_map || {}).forEach(([cat, v]) => {
    const seen = new Set();
    const alt = [v.fallback ? `fallback: ${label(v.fallback)}` : '',
      ...(v.alternates || []).filter((k) => k !== v.fallback).map(label)]
      .filter((x) => x && !seen.has(x) && seen.add(x)).join('; ');
    h += `<tr><td data-label="Category">${cat}</td><td data-label="Primary">${label(v.primary)}</td><td data-label="Fallback / alternates">${alt || '—'}</td></tr>`;
  });
  h += '</tbody></table></div><p>Index funds/ETFs use the tracked index parsed from the scheme name (<code>rgroup</code>), with no category fallback. '
    + 'Unrecognised tracked indices get <code>no_bench</code>. The complete index-group map is in <code>data/meta.json</code>.</p>';
  h += '<h3>Benchmark sources in this build</h3><div class="table-scroll"><table class="stack method-stack"><thead><tr><th>Key</th><th>Label</th><th>Source</th><th>Proxy code</th><th>Rows</th></tr></thead><tbody>';
  Object.entries(src).forEach(([k, v]) => {
    h += `<tr><td data-label="Key"><code>${k}</code></td><td data-label="Label">${v.label}</td>`
      + `<td data-label="Source">${v.source}${v.source === 'index_fund_nav_proxy' ? ' (disclosed proxy)' : ''}</td>`
      + `<td data-label="Proxy code">${v.proxy_code || '—'}</td><td data-label="Rows">${v.rows ?? v.levels ?? ''}</td></tr>`;
  });
  h += '</tbody></table></div>';
  h += '<h3>Where this differs from the source</h3><ul>'
    + '<li>Weekly Friday grid (actual elapsed days) instead of daily NAVs; the compacted state keeps Friday/SIP/year-end rows only.</li>'
    + '<li>Ulcer is 13-week rolling on weekly values, not the source’s daily 90-day basis.</li>'
    + '<li>Monthly TE/excess-risk uses the last weekly-grid observation in each calendar month (state has no daily month-ends).</li>'
    + '<li>Rolling SIP summary starts quarterly on day 5 and is published as a distribution only; n &lt; 36 is marked short_sample.</li>'
    + '<li>No debt credit-quality/maturity screens: AMFI does not publish AMC factsheets; debt categories are <code>not_rated_debt</code>.</li>'
    + '<li>Aggressive Hybrid uses its planned Nifty 100 TRI fallback because CRISIL Hybrid 65:35 is not available from the NiftyIndices TRI endpoint; flagged <code>fb</code>.</li>'
    + '<li>ETFs wait for an official price series; no NAV-based tracking error.</li>'
    + '<li>Data begins December 2016; 7Y history arrives only when the grid allows.</li></ul>';
  h += '<h3>Disclaimers</h3><ul>' + (m.disclaimers || []).map((d) => `<li>${d}</li>`).join('') + '</ul>';
  h += '<p class="cons-note">Independent implementation of freefincal-style rolling screens; not affiliated with or endorsed by freefincal. Educational analytics only.</p>';
  $('methodBody').innerHTML = h;
}

boot().catch((e) => {
  document.body.insertAdjacentHTML('beforeend',
    `<pre style="padding:20px;color:var(--danger);font-family:ui-monospace,monospace">Failed to load data: ${e}</pre>`);
});
