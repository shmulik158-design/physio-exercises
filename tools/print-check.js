// Print regression check. Compares the printed sheet (#print-sheet, print media) of the working-tree index.html
// against a baseline version of index.html from git (default: HEAD), pixel for pixel, in Hebrew and Russian.
// Also renders English and Arabic to PNG files for a visual look (no baseline exists for them).
//
// Run from the project folder:   node tools/print-check.js            (baseline = HEAD)
//                                node tools/print-check.js 6218eee    (baseline = any commit)
// Needs Playwright with a Chromium install. It is NOT a dependency of this project: it is resolved by walking up
// from this folder (on the owner's machine it lives in the parent folder's node_modules). Exit code 1 = a mismatch.
// Reminder: the printed sheet of Hebrew and Russian must never change unless the user asked for exactly that.
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os');
const { execFileSync } = require('child_process');
const { createRequire } = require('module');
const root = path.resolve(__dirname, '..');
const ref = process.argv[2] || 'HEAD';
const { chromium } = createRequire(root + path.sep)('playwright');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'print-check-'));
const baselineHtml = execFileSync('git', ['show', ref + ':index.html'], { cwd: root, maxBuffer: 1e8 });
const TYPES = { '.html': 'text/html;charset=utf-8', '.json': 'application/json', '.png': 'image/png' };
const srv = http.createServer((q, r) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/__baseline.html') { r.setHeader('content-type', TYPES['.html']); return r.end(baselineHtml); }
  const f = path.join(root, p === '/' ? 'index.html' : p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end(); }
  r.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); r.end(fs.readFileSync(f));
}).listen(0, '127.0.0.1');
const IDS = ['hip_glutmax_stretch', 'hip_bridge', 'pullups', 'sh_er_band', 'core_dead_bug'];

async function render(browser, port, page_, lang) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/${page_}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof EXERCISES !== 'undefined' && EXERCISES.length > 0);
  await page.evaluate(ids => {
    document.getElementById('therapistName').value = 'Test';
    ids.forEach(id => addToSheet(EXERCISES.find(x => x.id === id)));
    sheet[0].intensity = 'test note'; document.getElementById('patientName').value = 'Patient';
  }, IDS);
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(l => { document.getElementById('printLanguage').value = l; buildPrintSheet(); }, lang);
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(400);
  const shot = await page.locator('#print-sheet').screenshot();
  await ctx.close();
  return { shot, errors };
}

(async () => {
  if (!srv.listening) await new Promise(res => srv.once('listening', res));
  const port = srv.address().port; const browser = await chromium.launch(); let bad = false;
  for (const lang of ['he', 'ru']) {
    let same = false, errs = [];
    for (let attempt = 0; attempt < 2 && !same; attempt++) {   // one retry: a web font can lose the race on the first pass
      const a = await render(browser, port, '__baseline.html', lang), b = await render(browser, port, 'index.html', lang);
      same = Buffer.compare(a.shot, b.shot) === 0; errs = [...a.errors, ...b.errors];
      if (!same) { fs.writeFileSync(path.join(outDir, `diff_baseline_${lang}.png`), a.shot); fs.writeFileSync(path.join(outDir, `diff_current_${lang}.png`), b.shot); }
    }
    console.log(`print ${lang} vs ${ref}: ${same ? 'IDENTICAL' : 'DIFFERENT'}${errs.length ? '  JS errors: ' + errs.join('; ') : ''}`);
    if (!same || errs.length) bad = true;
  }
  for (const lang of ['en', 'ar']) {
    const r = await render(browser, port, 'index.html', lang);
    fs.writeFileSync(path.join(outDir, `sheet_${lang}.png`), r.shot);
    console.log(`print ${lang}: rendered${r.errors.length ? '  JS errors: ' + r.errors.join('; ') : ''}`);
    if (r.errors.length) bad = true;
  }
  console.log('images written to', outDir);
  await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
})();
