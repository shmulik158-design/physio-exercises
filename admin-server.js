/* ============================================================
   Local admin server for the exercise library.
   Run via add-exercise.bat (or: node admin-server.js).

   Serves admin.html on localhost and exposes a small API that
   writes directly to exercises.json + images/, then optionally
   commits and pushes so the change goes live on GitHub Pages.

   No dependencies — Node built-ins only.
   ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const JSON_PATH = path.join(ROOT, 'exercises.json');
const IMAGES_DIR = path.join(ROOT, 'images');
const AUTH_PATH = path.join(ROOT, 'admin-auth.json'); // gitignored — holds only a salted hash, never the password itself
const QUICK_NOTES_PATH = path.join(ROOT, 'quick-notes.json');
const PARAGRAPHS_PATH = path.join(ROOT, 'paragraphs.json');
const TEMPLATES_PATH = path.join(ROOT, 'templates.json');
const PORT = 8765;

// Closed vocabularies — the whole point is that these can't drift.
const REGIONS = ['shoulder', 'cervical', 'thoracic', 'lumbar', 'hip', 'knee', 'ankle', 'elbow', 'wrist', 'core'];
const EQUIPMENT = ['none', 'resistance band', 'chair', 'wall', 'small ball', 'dumbbell', 'stick', 'gym', 'cushion'];

/* ---------- data helpers ---------- */

// Coerce whatever the client sent into a trimmed string, so a malformed
// request produces a clear validation error instead of a 500.
const str = v => (v === null || v === undefined ? '' : String(v)).trim();

function readExercises() {
  let raw = fs.readFileSync(JSON_PATH, 'utf8');
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // strip BOM if present
  return JSON.parse(raw);
}

// Atomic write: write to a temp file on the same volume, then rename over
// the target. rename() is an atomic filesystem op — readers/crashes never
// see a half-written exercises.json, only the old version or the new one.
function writeExercises(list) {
  const tmp = JSON_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, JSON_PATH);
}

// A quick note is { he, ru, en, ar }. Legacy files held plain Hebrew strings — upgrade them on read.
function normalizeNote(n) {
  if (typeof n === 'string') return { he: str(n), ru: '', en: '', ar: '' };
  return { he: str(n && n.he), ru: str(n && n.ru), en: str(n && n.en), ar: str(n && n.ar) };
}

// Both text banks (quick notes, saved paragraphs) are flat { he, ru } lists in their own JSON file.
function readBank(file) {
  if (!fs.existsSync(file)) return [];
  let raw = fs.readFileSync(file, 'utf8');
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
  return JSON.parse(raw).map(normalizeNote).filter(n => n.he);
}

function writeBank(file, list) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

const readQuickNotes = () => readBank(QUICK_NOTES_PATH);
const writeQuickNotes = list => writeBank(QUICK_NOTES_PATH, list);
const readParagraphs = () => readBank(PARAGRAPHS_PATH);
const writeParagraphs = list => writeBank(PARAGRAPHS_PATH, list);

// Shared sheet templates: [{ id, name_he, items:[{ id, sets?, reps?, frequency?, intensity? }], free_text?, updated_at }]
function readTemplates() {
  if (!fs.existsSync(TEMPLATES_PATH)) return [];
  let raw = fs.readFileSync(TEMPLATES_PATH, 'utf8');
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
  const list = JSON.parse(raw);
  return Array.isArray(list) ? list : [];
}
const writeTemplates = list => writeBank(TEMPLATES_PATH, list);

function validate(ex, existing, isNew) {
  const errors = [];
  if (!/^[a-z0-9_]+$/.test(ex.id || '')) {
    errors.push('מזהה (id) חייב להיות אותיות אנגליות קטנות, ספרות וקו תחתון בלבד');
  }
  if (isNew && existing.some(e => e.id === ex.id)) {
    errors.push(`המזהה "${ex.id}" כבר קיים במאגר`);
  }
  if (!(ex.name_he || '').trim()) errors.push('חסר שם התרגיל בעברית');
  if (!REGIONS.includes(ex.region)) errors.push('אזור גוף לא חוקי');
  if (!EQUIPMENT.includes(ex.equipment)) errors.push('ציוד לא חוקי');
  return errors;
}

/* ---------- auth ----------
   Local-only tool, but "local-only" isn't "no one else on this machine can
   reach it" — anyone with a browser tab pointed at localhost:8765 could edit
   or delete the whole library. A password gate is cheap insurance regardless
   of any wider deployment. No accounts, no sessions — one password, checked
   via HTTP Basic Auth on every request. Hashed with scrypt (Node built-in,
   no new dependency); the file holding the hash is gitignored.
   ---------------------------------------------------------------- */

function hasPassword() {
  return fs.existsSync(AUTH_PATH);
}

function setPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  fs.writeFileSync(AUTH_PATH, JSON.stringify({ salt, hash }), 'utf8');
}

function checkPassword(password) {
  if (!hasPassword()) return false;
  const { salt, hash } = JSON.parse(fs.readFileSync(AUTH_PATH, 'utf8'));
  const attempt = crypto.scryptSync(password || '', salt, 64);
  const stored = Buffer.from(hash, 'hex');
  return attempt.length === stored.length && crypto.timingSafeEqual(attempt, stored);
}

function isAuthorized(req) {
  const header = req.headers['authorization'] || '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  const password = sep === -1 ? decoded : decoded.slice(sep + 1);
  return checkPassword(password);
}

// CSRF guard for state-changing requests. Basic-Auth credentials are cached
// by the browser per-origin and attached automatically to any request to
// that origin, including a hidden cross-site <form> POST from an unrelated
// tab — the password gate alone doesn't stop that. `admin.html` only ever
// calls these routes same-origin, so rejecting anything else costs nothing
// legitimate. Sec-Fetch-Site (sent by all modern browsers) is the strong
// signal; Origin is the fallback for anything that doesn't send it.
function isSameOriginRequest(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers['origin'];
  if (origin && origin !== `http://localhost:${PORT}` && origin !== `http://127.0.0.1:${PORT}`) return false;
  return true;
}

function sendAuthRequired(res) {
  // Header VALUES must be Latin1 — Node throws on non-ASCII here, so the realm
  // stays in English even though everything the user actually reads is Hebrew.
  res.writeHead(401, {
    'WWW-Authenticate': 'Basic realm="Exercise library admin", charset="UTF-8"',
    'Content-Type': 'text/plain; charset=utf-8'
  });
  res.end('נדרשת סיסמה.');
}

// Shown once, before any password is set — a normal request never sees this after setup.
const SETUP_PAGE = `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="UTF-8">
<title>הגדרת סיסמה — ניהול מאגר התרגילים</title>
<style>
  body{font-family:Assistant,Arial,sans-serif;background:#F6F6F1;color:#1E2B29;
       display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;}
  form{background:#fff;border:1px solid #DAD9CE;border-radius:8px;padding:32px;width:320px;}
  h1{font-size:18px;margin:0 0 8px;color:#2B4C4A;}
  p{font-size:13px;color:#5B6C69;margin:0 0 20px;line-height:1.5;}
  input{width:100%;padding:10px 12px;font-size:15px;border:1px solid #DAD9CE;border-radius:6px;
        margin-bottom:12px;box-sizing:border-box;font-family:inherit;}
  button{width:100%;padding:11px;font-size:14px;font-weight:700;background:#2B4C4A;color:#fff;
         border:none;border-radius:6px;cursor:pointer;font-family:inherit;}
  .err{color:#B85C6B;font-size:13px;margin-bottom:12px;}
</style></head><body>
<form method="POST" action="/api/setup-password">
  <h1>הגדרת סיסמה לכלי הניהול</h1>
  <p>פעם ראשונה בלבד. הסיסמה הזו תידרש בכל כניסה לכלי הניהול, בדפדפן הזה ובכל דפדפן אחר.</p>
  <div class="err" id="err"></div>
  <input type="password" name="password" placeholder="סיסמה (לפחות 6 תווים)" required minlength="6" autofocus>
  <input type="password" name="confirm" placeholder="אימות סיסמה" required minlength="6">
  <button type="submit">שמור והתחל</button>
</form>
<script>
  document.querySelector('form').addEventListener('submit', e=>{
    const p = document.querySelector('[name=password]').value;
    const c = document.querySelector('[name=confirm]').value;
    if (p !== c) { e.preventDefault(); document.getElementById('err').textContent = 'הסיסמאות לא תואמות'; }
  });
</script>
</body></html>`;

/* ---------- request helpers ---------- */

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = '';
    req.on('data', c => { chunks += c; });
    req.on('end', () => resolve(chunks));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = '';
    req.on('data', c => {
      chunks += c;
      if (chunks.length > 30 * 1024 * 1024) { // 30MB guard
        reject(new Error('הבקשה גדולה מדי'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(chunks ? JSON.parse(chunks) : {}); }
      catch (e) { reject(new Error('גוף בקשה לא תקין')); }
    });
    req.on('error', reject);
  });
}

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/* ---------- routes ---------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const route = url.pathname;

  try {
    // --- first run: no password set yet — only the setup flow is reachable ---
    if (!hasPassword()) {
      if (req.method === 'GET' && (route === '/' || route === '/admin.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(SETUP_PAGE);
      }
      if (req.method === 'POST' && route === '/api/setup-password') {
        if (!isSameOriginRequest(req)) { res.writeHead(403); return res.end(); }
        const raw = await readRawBody(req);
        const params = new URLSearchParams(raw);
        const password = params.get('password') || '';
        if (password.length < 6) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(SETUP_PAGE.replace('id="err"></div>', 'id="err">הסיסמה קצרה מדי</div>'));
        }
        setPassword(password);
        res.writeHead(302, { Location: '/' });
        return res.end();
      }
      res.writeHead(302, { Location: '/' });
      return res.end();
    }

    // --- password is set — everything below requires it ---
    if (!isAuthorized(req)) return sendAuthRequired(res);

    // --- state-changing requests must be same-origin (see isSameOriginRequest) ---
    if (req.method === 'POST' && !isSameOriginRequest(req)) {
      return sendJSON(res, 403, { ok: false, errors: ['הבקשה נדחתה מטעמי אבטחה (מקור לא תואם).'] });
    }

    // --- static: the admin page itself ---
    if (req.method === 'GET' && (route === '/' || route === '/admin.html')) {
      const html = fs.readFileSync(path.join(ROOT, 'admin.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }

    // --- static: images, so the admin page can preview them ---
    if (req.method === 'GET' && route.startsWith('/images/')) {
      const name = path.basename(decodeURIComponent(route));
      const file = path.join(IMAGES_DIR, name);
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }

    // --- static: the real sheet builder, opened in "admin mode" so it can save shared templates ---
    if (req.method === 'GET' && route === '/builder') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(ROOT, 'index.html')));
    }
    if (req.method === 'GET' && ['/exercises.json', '/templates.json', '/paragraphs.json', '/quick-notes.json'].includes(route)) {
      const file = path.join(ROOT, route.slice(1));
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }

    // --- save (create or replace-by-name) a shared template ---
    if (req.method === 'POST' && route === '/api/template') {
      const body = await readBody(req);
      const name = str(body.name_he);
      const errors = [];
      if (!name || name.length > 80) errors.push('שם התבנית חסר או ארוך מדי (עד 80 תווים).');
      const exIds = new Set(readExercises().map(e => e.id));
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length < 1 || rawItems.length > 40) errors.push('התבנית חייבת להכיל בין 1 ל-40 תרגילים.');
      const items = [];
      for (const it of rawItems) {
        const id = str(it && it.id);
        if (!exIds.has(id)) { errors.push('תרגיל לא קיים: ' + id); continue; }
        const item = { id };
        for (const k of ['sets', 'reps', 'frequency', 'intensity']) {
          const v = str(it[k]);
          if (v.length > 200) errors.push('ערך ארוך מדי בשדה ' + k);
          else if (v) item[k] = v;
        }
        items.push(item);
      }
      const freeText = str(body.free_text);
      if (freeText.length > 2000) errors.push('ההערה הכללית ארוכה מדי.');
      if (errors.length) return sendJSON(res, 400, { ok: false, errors });
      const list = readTemplates();
      const existing = list.find(t => t.name_he === name);
      const tpl = { id: existing ? existing.id : 'tpl_' + Date.now().toString(36), name_he: name, items };
      if (freeText) tpl.free_text = freeText;
      tpl.updated_at = new Date().toISOString().slice(0, 10);
      if (existing) list[list.indexOf(existing)] = tpl; else list.push(tpl);
      writeTemplates(list);
      return sendJSON(res, 200, { ok: true, replaced: !!existing, templates: list });
    }

    if (req.method === 'POST' && route === '/api/template/delete') {
      const body = await readBody(req);
      const list = readTemplates();
      if (!list.some(t => t.id === body.id)) return sendJSON(res, 404, { ok: false, errors: ['התבנית לא נמצאה'] });
      const next = list.filter(t => t.id !== body.id);
      writeTemplates(next);
      return sendJSON(res, 200, { ok: true, templates: next });
    }

    // --- vocabularies + current library ---
    if (req.method === 'GET' && route === '/api/data') {
      return sendJSON(res, 200, {
        regions: REGIONS,
        equipment: EQUIPMENT,
        exercises: readExercises(),
        quickNotes: readQuickNotes(),
        paragraphs: readParagraphs()
      });
    }

    // --- replace the whole saved-paragraphs bank (longer reusable text blocks for the sheet's closing note) ---
    if (req.method === 'POST' && route === '/api/paragraphs') {
      const body = await readBody(req);
      const list = Array.isArray(body.paragraphs) ? body.paragraphs.map(normalizeNote).filter(n => n.he) : [];
      writeParagraphs(list);
      return sendJSON(res, 200, { ok: true, paragraphs: list });
    }

    // --- replace the whole quick-notes bank (a short reusable-phrase list, not per-exercise) ---
    if (req.method === 'POST' && route === '/api/quick-notes') {
      const body = await readBody(req);
      const list = Array.isArray(body.notes) ? body.notes.map(normalizeNote).filter(n => n.he) : [];
      writeQuickNotes(list);
      return sendJSON(res, 200, { ok: true, quickNotes: list });
    }

    // --- create / update one exercise ---
    if (req.method === 'POST' && route === '/api/exercise') {
      const body = await readBody(req);
      const list = readExercises();
      const idx = list.findIndex(e => e.id === body.original_id);
      const isNew = idx === -1;

      const ex = {
        id: str(body.id),
        name_he: str(body.name_he),
        region: str(body.region),
        equipment: str(body.equipment),
        image_file: str(body.id) + '.png',
        default_sets: str(body.default_sets),
        default_reps: str(body.default_reps),
        instructions_he: str(body.instructions_he) || 'TODO',
        // Russian translation layer — optional, unvalidated. Empty means "not translated yet",
        // same convention as instructions_he:'TODO'. Never machine-generated by the server.
        name_ru: str(body.name_ru),
        instructions_ru: str(body.instructions_ru),
        default_reps_ru: str(body.default_reps_ru),
        // English / Arabic layers: same convention as Russian (empty = not translated yet).
        name_en: str(body.name_en),
        instructions_en: str(body.instructions_en),
        default_reps_en: str(body.default_reps_en),
        name_ar: str(body.name_ar),
        instructions_ar: str(body.instructions_ar),
        default_reps_ar: str(body.default_reps_ar),
        updated_at: new Date().toISOString().slice(0, 10)
      };

      const errors = validate(ex, list, isNew || body.id !== body.original_id);

      // Variant grouping: `variant_of` names the lead exercise of a bundle ("" = standalone).
      // One level only — a variant can't have variants, and a lead can't later become a variant.
      const variantOf = str(body.variant_of);
      if (variantOf) {
        const lead = list.find(e => e.id === variantOf);
        if (!lead) errors.push('התרגיל הראשי של הוריאציה לא נמצא במאגר');
        else if (variantOf === ex.id || variantOf === body.original_id) errors.push('תרגיל לא יכול להיות וריאציה של עצמו');
        else if (lead.variant_of) errors.push('התרגיל הראשי שנבחר הוא בעצמו וריאציה — בחר את הראשון באגד');
        else if (!isNew && list.some(e => e.variant_of === body.original_id)) {
          errors.push('לתרגיל הזה יש וריאציות משלו, ולכן הוא לא יכול להיות וריאציה של תרגיל אחר');
        }
      }
      if (errors.length) return sendJSON(res, 400, { ok: false, errors });

      // Image: optional on edit, required on create.
      if (body.image_data) {
        const b64 = body.image_data.replace(/^data:image\/\w+;base64,/, '');
        fs.writeFileSync(path.join(IMAGES_DIR, ex.image_file), Buffer.from(b64, 'base64'));
      } else if (isNew) {
        return sendJSON(res, 400, { ok: false, errors: ['חובה לצרף תמונה לתרגיל חדש'] });
      } else if (body.id !== body.original_id) {
        // Renamed id with no new image — carry the old file over. original_id
        // reaches the filesystem below, so it must pass the same closed
        // character set as any other id — otherwise a crafted value like
        // "../../../whatever" could move an arbitrary file into images/.
        const originalId = str(body.original_id);
        if (!/^[a-z0-9_]+$/.test(originalId)) {
          return sendJSON(res, 400, { ok: false, errors: ['מזהה קודם לא תקין'] });
        }
        const oldFile = path.join(IMAGES_DIR, originalId + '.png');
        if (fs.existsSync(oldFile)) fs.renameSync(oldFile, path.join(IMAGES_DIR, ex.image_file));
      }

      if (variantOf) ex.variant_of = variantOf;
      // Optional frequency (e.g. "פעמיים ביום"): empty clears it.
      const freq = str(body.default_frequency);
      if (freq) ex.default_frequency = freq;

      if (isNew) {
        list.push(ex);
      } else {
        // Preserve fields the form doesn't manage (e.g. image_prompt) — but variant_of IS managed
        // by the form, so an empty value must clear it rather than keep the old one.
        const merged = { ...list[idx], ...ex };
        if (!variantOf) delete merged.variant_of;
        if (!freq) delete merged.default_frequency;
        list[idx] = merged;
        // Renamed id: variants of this exercise must follow the new id.
        if (ex.id !== body.original_id) {
          list.forEach(e => { if (e.variant_of === body.original_id) e.variant_of = ex.id; });
        }
      }
      writeExercises(list);
      return sendJSON(res, 200, { ok: true, exercises: list });
    }

    // --- delete ---
    if (req.method === 'POST' && route === '/api/delete') {
      const body = await readBody(req);
      let list = readExercises();
      const target = list.find(e => e.id === body.id);
      if (!target) return sendJSON(res, 404, { ok: false, errors: ['התרגיל לא נמצא'] });
      list = list.filter(e => e.id !== body.id);
      // Variants of a deleted lead become standalone exercises instead of dangling references.
      list.forEach(e => { if (e.variant_of === body.id) delete e.variant_of; });
      writeExercises(list);
      const img = path.join(IMAGES_DIR, target.image_file);
      if (fs.existsSync(img)) fs.unlinkSync(img);
      return sendJSON(res, 200, { ok: true, exercises: list });
    }

    // --- publish: commit + push so GitHub Pages rebuilds ---
    if (req.method === 'POST' && route === '/api/publish') {
      // Track commit and push separately: if commit succeeds but push fails
      // (no network, remote rejected, etc.), the change is saved locally but
      // NOT live — that distinction must reach the UI, not get flattened
      // into one generic "publish failed" message.
      let committed = false;
      try {
        git(['add', 'exercises.json', 'templates.json', 'quick-notes.json', 'paragraphs.json', 'images', 'index.html', 'admin.html', 'admin-server.js', 'add-exercise.bat']);
        const status = git(['status', '--porcelain']).trim();
        if (!status) return sendJSON(res, 200, { ok: true, message: 'אין שינויים חדשים לפרסום' });

        git(['commit', '-m', 'Update exercise library']);
        committed = true;

        git(['push', 'origin', 'main']);
        return sendJSON(res, 200, { ok: true, message: 'פורסם. האתר יתעדכן תוך כדקה.' });
      } catch (e) {
        const detail = (e.stderr || e.stdout || e.message || '').toString().trim();
        if (committed) {
          return sendJSON(res, 500, {
            ok: false,
            errors: [
              'השינוי נשמר במחשב הזה אבל לא עלה לאתר (הדחיפה ל-GitHub נכשלה).',
              'האתר החי עדיין מציג את הגרסה הקודמת. נסה "פרסם" שוב כשהרשת תחזור.',
              detail
            ]
          });
        }
        return sendJSON(res, 500, { ok: false, errors: ['הפרסום נכשל:', detail] });
      }
    }

    res.writeHead(404);
    res.end();
  } catch (err) {
    sendJSON(res, 500, { ok: false, errors: [err.message] });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const addr = `http://localhost:${PORT}`;
  console.log('');
  console.log('  ניהול מאגר התרגילים פועל.');
  console.log('  ' + addr);
  console.log('');
  console.log('  לסגירה: Ctrl+C בחלון הזה.');
  console.log('');
  try {
    execFileSync('cmd', ['/c', 'start', '', addr], { stdio: 'ignore' });
  } catch { /* browser will just have to be opened manually */ }
});
