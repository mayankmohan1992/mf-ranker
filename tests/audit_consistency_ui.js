/* Headless DOM-vs-JSON audit for the rolling-consistency UI.
 * Usage: node tests/audit_consistency_ui.js   (needs playwright installed locally)
 * Optional env CHROMIUM=/usr/bin/chromium, SHOTS=/tmp/opencode/shots
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
let chromium;
try { chromium = require('playwright').chromium; } catch (e) { console.log('SKIP audit: playwright not installed'); process.exit(0); }
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const MIME = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json' };
function serve() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
      const f = path.join(DIST, p);
      fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
        res.end(buf);
      });
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}
function norm(s) { return s.replace(/\s+/g, ' ').trim(); }
function containsCell(text, expected) { return norm(text).includes(norm(expected)); }
(async () => {
  if (!fs.existsSync(DIST)) { console.log('SKIP audit: no dist'); return; }
  const server = await serve(); const port = server.address().port; const base = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const fails = [];
  const check = (ok, msg) => { if (!ok) fails.push(msg); };
  const shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });

  await page.goto(base + '/?cat=large-cap-fund&view=consistency', { waitUntil: 'networkidle' });
  await page.waitForSelector('#rows tr'); await page.waitForTimeout(300);
  const cat = await (await page.request.get(base + '/data/cat/large-cap-fund.json')).json();
  const byCode = new Map(cat.schemes.map(s => [s.c, s]));
  const rows = await page.locator('#rows tr').all();
  check(rows.length > 0, 'consistency table has no rows');
  for (const tr of rows) {
    const code = await tr.locator('input[type=checkbox]').getAttribute('data-code');
    const s = byCode.get(code); const cells = await tr.locator('td').allInnerTexts();
    const c3 = s.rt.c[2], c5 = s.rt.c[4], d5 = s.rt.d[2], ul = s.rt.ul;
    if (c3) check(containsCell(cells[5], c3[0] === null ? '—' : c3[0].toFixed(1) + '%') && containsCell(cells[5], `${c3[1]}/${c3[2]}`), `c3 mismatch ${code}`);
    if (c5) check(containsCell(cells[6], c5[0] === null ? '—' : c5[0].toFixed(1) + '%') && containsCell(cells[6], `${c5[1]}/${c5[2]}`), `c5 mismatch ${code}`);
    if (d5) check(containsCell(cells[7], d5[0] === null ? '—' : d5[0].toFixed(1) + '%') && containsCell(cells[7], `${d5[1]}/${d5[2]}`), `d5 mismatch ${code}`);
    if (ul) check(containsCell(cells[8], ul[0] === null ? '—' : ul[0].toFixed(1) + '%') && containsCell(cells[8], `${ul[1]}w`), `ul mismatch ${code}`);
  }
  if (shots) await page.screenshot({ path: path.join(shots, 'consistency-view.png'), fullPage: false });
  // detail every new metric on the first row
  const first = rows[0]; const code = await first.locator('input[type=checkbox]').getAttribute('data-code');
  await first.click(); await page.waitForSelector('#consBody table'); await page.waitForTimeout(900);
  const ser = await (await page.request.get(base + '/data/s/' + code + '.json')).json();
  const table = page.locator('#consBody .cons-table').first();
  const trs = await table.locator('tbody tr').all();
  check(trs.length === 5, 'detail consistency table should have 5 tenures');
  const rt = ser.rt;
  for (let i = 0; i < trs.length; i++) {
    const cells = await trs[i].locator('td').allInnerTexts();
    const c = rt.c[i], x = rt.x[i];
    check(containsCell(cells[1], c[0] === null ? '—' : c[0].toFixed(1) + '%') && containsCell(cells[1], `${c[1]}/${c[2]}`), `detail c mismatch ${code} ${i}`);
    if (x) check(containsCell(cells[4], x[0].toFixed(2)) && containsCell(cells[4], x[1].toFixed(2)), `detail x mismatch ${code} ${i}`);
    const t = [0, 2, 4].indexOf(i);
    if (t >= 0 && rt.u && rt.u[t]) check(containsCell(cells[2], rt.u[t][0] === null ? '—' : rt.u[t][0].toFixed(1) + '%'), `detail u mismatch ${code} ${i}`);
    if (t >= 0 && rt.d && rt.d[t]) check(containsCell(cells[3], rt.d[t][0] === null ? '—' : rt.d[t][0].toFixed(1) + '%'), `detail d mismatch ${code} ${i}`);
    if (t >= 0 && rt.ul && rt.ul[t]) check(containsCell(cells[5], rt.ul[t][0] === null ? '—' : rt.ul[t][0].toFixed(1) + '%'), `detail ul mismatch ${code} ${i}`);
  }
  check((await page.locator('#consBody').innerText()).includes('Own rolling-return distribution'), 'detail p block missing');
  check((await page.locator('#consChartNote').innerText()).includes('windows'), 'chart annotation missing');
  if (shots) await page.screenshot({ path: path.join(shots, 'consistency-detail.png'), fullPage: false });
  await page.click('#closeModal');

  // index TE/TD vs JSON
  await page.goto(base + '/?cat=index-fund&view=consistency', { waitUntil: 'networkidle' });
  await page.waitForSelector('#rows tr'); await page.waitForTimeout(300);
  const icat = await (await page.request.get(base + '/data/cat/index-fund.json')).json();
  const imap = new Map(icat.schemes.map(s => [s.c, s]));
  const irow = page.locator('#rows tr').first(); const icode = await irow.locator('input[type=checkbox]').getAttribute('data-code');
  const is = imap.get(icode); const icells = await irow.locator('td').allInnerTexts();
  if (is.ix && !is.ix.q) {
    for (const [field, col] of [['te', 5], ['te', 6], ['td', 7], ['td', 8]]) {
      const idx = field === 'te' ? (col === 5 ? 2 : 4) : (col === 7 ? 2 : 4);
      const v = is.ix[field][idx];
      if (v !== null) check(containsCell(icells[col], v.toFixed(2) + '%'), `ix ${field}${idx} mismatch ${icode}`);
    }
  }
  // CSV equals the rendered table row count and carries the new fields
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rankCsv')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8').trim().split('\n');
  check(csv[0].includes('Consistency 3Y') && csv[0].includes('TE 3Y'), 'category CSV missing consistency fields');
  check(csv.length === (await page.locator('#rows tr').count()) + 1, 'category CSV row count mismatch');
  // share URL round trip
  const url = await page.evaluate(() => shareRankLink());
  check(url.includes('view=consistency') && url.includes('sort='), 'share URL missing state');
  await page.goto(url, { waitUntil: 'networkidle' }); await page.waitForSelector('#rows tr');
  check(await page.locator('#viewSeg button.on').innerText() === 'Consistency', 'share URL did not reopen consistency');

  // compare consistency table vs series JSON
  const boxes = page.locator('#rows input[type=checkbox]');
  await page.goto(base + '/?cat=index-fund&view=consistency', { waitUntil: 'networkidle' }); await page.waitForTimeout(300);
  const bxs = page.locator('#rows input[type=checkbox]'); await bxs.nth(0).click(); await bxs.nth(1).click(); await page.waitForTimeout(200);
  await page.click('#btnCompare'); await page.waitForSelector('#cmpConsistency tbody tr'); await page.waitForTimeout(300);
  const crows = await page.locator('#cmpConsistency tbody tr').all();
  check(crows.length === 2, 'compare consistency rows');
  const [cdl] = await Promise.all([page.waitForEvent('download'), page.click('#cmpCsv')]);
  const ccsv = fs.readFileSync(await cdl.path(), 'utf8').trim().split('\n');
  check(ccsv[0].includes('Consistency 3Y') && ccsv[0].includes('Ulcer 5Y'), 'compare CSV missing consistency fields');
  check(ccsv.length === 3, 'compare CSV row count mismatch');
  if (shots) await page.screenshot({ path: path.join(shots, 'consistency-compare.png'), fullPage: false });
  check(errors.length === 0, 'page errors: ' + errors.join('; '));

  // ---- responsive phone audit (390 and 320 px) ---------------------------
  for (const [vw, vh] of [[390, 844], [320, 700]]) {
    const ctx2 = await browser.newContext({ viewport: { width: vw, height: vh } });
    const mp = await ctx2.newPage();
    const merr = []; mp.on('pageerror', (e) => merr.push(e.message));
    const noDocOverflow = async (tag) => {
      const m = await mp.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      check(m.sw <= m.cw, `mobile ${vw} ${tag}: page overflows horizontally ${m.sw}>${m.cw}`);
    };
    await mp.goto(base + '/?cat=large-cap-fund', { waitUntil: 'networkidle' }); await mp.waitForTimeout(300);
    await noDocOverflow('returns');
    check(!(await mp.locator('#sidebarBrowse').isVisible()), `mobile ${vw}: category browser should start collapsed`);
    await mp.click('#catToggle'); await mp.waitForTimeout(150);
    check(await mp.locator('#sidebarBrowse').isVisible(), `mobile ${vw}: category browser did not open`);
    await mp.locator('.cat-item[data-slug="mid-cap-fund"]').click(); await mp.waitForTimeout(350);
    check(!(await mp.locator('#sidebarBrowse').isVisible()), `mobile ${vw}: category browser did not close after pick`);
    check((await mp.locator('#catToggleName').innerText()) === 'Mid Cap Fund', `mobile ${vw}: toggle label not updated`);

    await mp.goto(base + '/?cat=large-cap-fund&view=consistency', { waitUntil: 'networkidle' }); await mp.waitForTimeout(300);
    await noDocOverflow('consistency');
    check(await mp.locator('.scroll-hint').isVisible(), `mobile ${vw}: table swipe hint hidden`);
    await mp.locator('#rows tr').first().click(); await mp.waitForSelector('#consBody table'); await mp.waitForTimeout(500);
    const mc = await mp.evaluate(() => {
      const c = document.querySelector('#modal .modal-card');
      const cons = document.querySelector('.consistency');
      const tbl = document.querySelector('#consBody .cons-table');
      const fig = document.querySelector('.cons-chart');
      const stats = getComputedStyle(cons);
      return {
        csw: c.scrollWidth, cw: c.clientWidth, padL: parseFloat(stats.paddingLeft), padR: parseFloat(stats.paddingRight),
        tdisp: getComputedStyle(tbl).display, figHidden: fig.hidden,
        tdOverflow: [...tbl.querySelectorAll('td')].some((td) => {
          const r = td.getBoundingClientRect(); const cr = c.getBoundingClientRect();
          return r.left < cr.left - 1 || r.right > cr.right + 1;
        }),
      };
    });
    check(mc.csw <= mc.cw, `mobile ${vw}: detail modal overflows horizontally ${mc.csw}>${mc.cw}`);
    check(mc.padL >= 12 && mc.padR >= 12, `mobile ${vw}: consistency section lacks horizontal padding (${mc.padL}/${mc.padR})`);
    check(mc.tdisp === 'block', `mobile ${vw}: consistency table should stack into cards`);
    check(!mc.tdOverflow, `mobile ${vw}: consistency cell outside modal bounds`);
    check(!mc.figHidden, `mobile ${vw}: rolling chart should be visible for equity fund`);
    await mp.click('#closeModal');

    await mp.click('#methodBtn'); await mp.waitForTimeout(300);
    const mm = await mp.evaluate(() => {
      const c = document.querySelector('#methodModal .modal-card');
      const close = document.querySelector('#closeMethod').getBoundingClientRect();
      return { sw: c.scrollWidth, cw: c.clientWidth, closeVisible: close.width > 0 && close.right <= innerWidth + 1 };
    });
    check(mm.sw <= mm.cw, `mobile ${vw}: methodology modal overflows horizontally ${mm.sw}>${mm.cw}`);
    check(mm.closeVisible, `mobile ${vw}: methodology close button not visible`);
    await mp.click('#closeMethod');

    await mp.goto(base + '/?cat=liquid-fund&view=consistency', { waitUntil: 'networkidle' }); await mp.waitForTimeout(300);
    await noDocOverflow('debt');
    check(!(await mp.locator('#consPresets').isVisible()), `mobile ${vw}: debt presets should be hidden`);
    await mp.locator('#rows tr').first().click(); await mp.waitForSelector('#consBody .cons-block'); await mp.waitForTimeout(400);
    check(!(await mp.locator('.cons-chart').isVisible()), `mobile ${vw}: debt chart placeholder should be hidden`);
    check(!(await mp.locator('.cons-tools').isVisible()), `mobile ${vw}: debt badge/toggle should be hidden`);

    check(merr.length === 0, `mobile ${vw} page errors: ${merr.join('; ')}`);
    if (shots) await mp.screenshot({ path: path.join(shots, `mobile-debt-${vw}.png`), fullPage: false });
    await ctx2.close();
  }

  // ---- newer fund: readable consistency/SIP blocks, explainer and 5Y empty state ----
  await page.goto(base + '/?cat=large-cap-fund&view=consistency&n=500', { waitUntil: 'networkidle' });
  await page.waitForSelector('#rows tr'); await page.waitForTimeout(300);
  const woRow = page.locator('#rows tr').filter({ has: page.locator('input[data-code="150797"]') }).first();
  if (await woRow.count()) {
    await woRow.click(); await page.waitForSelector('#consBody table'); await page.waitForTimeout(800);
    const cap3 = await page.evaluate(() => ({
      note: document.querySelector('#consChartNote').innerText,
      why: document.querySelector('#consChartWhy').innerText,
      head: document.querySelector('#consBody .cons-table thead').innerText,
      body: document.querySelector('#consBody').innerText,
    }));
    check(/windows/.test(cap3.note), '3Y chart note missing window count');
    check(/window end date/.test(cap3.why) && /NAV history starts/.test(cap3.why), '3Y chart does not explain window-end plotting');
    check(/beat benchmark/i.test(cap3.head) && /drawdown score/i.test(cap3.head), 'consistency table headers not in plain language');
    check(cap3.body.includes('Rolling SIP outcomes') && /median/.test(cap3.body), 'rolling SIP outcomes block missing');
    check(/not enough history yet/i.test(cap3.body), 'SIP no-history wording missing');
    await page.click('#consHowBtn'); await page.waitForTimeout(150);
    check(await page.locator('#consHow').isVisible(), 'consistency how-to explainer did not open');
    check((await page.locator('#consHow').innerText()).includes('Beat benchmark'), 'consistency explainer missing definitions');
    await page.click('#consHowBtn');
    await page.click('#consSpanSeg button[data-cons="5Y"]'); await page.waitForTimeout(500);
    const empty5 = await page.evaluate(() => ({
      figVisible: !document.querySelector('.cons-chart').hidden,
      emptyVisible: !document.querySelector('#consChartEmpty').hidden,
      canvasHidden: document.querySelector('#consChart').hidden,
      text: document.querySelector('#consChartEmpty').innerText,
    }));
    check(empty5.figVisible && empty5.emptyVisible && empty5.canvasHidden, '5Y empty state should stay visible instead of hiding the chart');
    check(/starts on/.test(empty5.text) && /5-year/.test(empty5.text), '5Y empty state does not explain the missing history');
    await page.click('#closeModal');
  }

  console.log(fails.length ? 'FAIL\n' + fails.join('\n') : `PASS UI audit: ${rows.length} consistency rows, detail, chart, index TE/TD, share URL, compare, responsive 390/320, 5Y empty state`);
  await browser.close(); server.close();
  process.exit(fails.length ? 1 : 0);
})();
