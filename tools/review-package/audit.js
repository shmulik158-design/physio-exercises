// Mechanical audit of exercises.json + images/. Prints findings as JSON (consumed by the report writer).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = process.argv[2];

const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'exercises.json'), 'utf8').replace(/^﻿/, ''));
const byId = Object.fromEntries(list.map(e => [e.id, e]));
const F = {}; // findings by check name -> array of strings
const add = (k, v) => (F[k] = F[k] || []).push(v);
const heRe = /[֐-׿]/;

// ---- schema
const FIELDS = ['id', 'name_he', 'region', 'equipment', 'image_file', 'default_sets', 'default_reps', 'instructions_he', 'name_ru', 'instructions_ru', 'default_reps_ru', 'updated_at'];
const OPTIONAL = new Set(['variant_of']);
for (const e of list) {
  for (const f of FIELDS) if (e[f] === undefined || e[f] === '') add('schema_missing_or_empty', `${e.id}: ${f}`);
  for (const k of Object.keys(e)) if (!FIELDS.includes(k) && !OPTIONAL.has(k)) add('schema_unknown_field', `${e.id}: ${k}`);
}
// default_reps_ru empty is only a problem when the Hebrew dose has a unit (a bare "8-12" needs no translation)
const hasUnit = s => /חזרות|שניות|דקות|החזקות|פעמיים|ביום/.test(s);
F.schema_missing_or_empty = (F.schema_missing_or_empty || []).filter(x => !(x.endsWith('default_reps_ru') && !hasUnit(byId[x.split(':')[0]].default_reps)));

// ---- dose
const repsKinds = {};
for (const e of list) {
  repsKinds[e.default_reps] = (repsKinds[e.default_reps] || 0) + 1;
  if (!hasUnit(e.default_reps)) add('dose_reps_without_unit', `${e.id}: "${e.default_reps}"`);
  const stretch = /^מתיחת|^מתיחה| - מתיחה|מתיחה /.test(e.name_he);
  const timed = /שניות|דקות/.test(e.default_reps);
  if (stretch && !timed) add('dose_stretch_not_timed', `${e.id}: ${e.name_he} -> "${e.default_reps}"`);
  if (!stretch && timed && !/איזומטר|פלאנק|עמידה|טנדם|החזק/.test(e.name_he + e.instructions_he.slice(0, 0))) add('dose_timed_but_not_stretch_or_hold', `${e.id}: ${e.name_he} -> "${e.default_reps}"`);
  if (!/^\d+(-\d+)?$/.test(e.default_sets)) add('dose_sets_format', `${e.id}: "${e.default_sets}"`);
}

// ---- equipment vs instruction text
const kw = [
  ['resistance band', /גומי/], ['dumbbell', /משקולת/], ['stick', /מקל/], ['small ball', /כדור/],
  ['wall', /קיר/], ['chair', /כיסא|ספסל|מדרגה|שולחן|מיטה|משטח/], ['gym', /מכשיר|מוט/]
];
for (const e of list) {
  const t = e.instructions_he;
  for (const [eq, re] of kw) {
    const mentioned = re.test(t);
    if (mentioned && e.equipment !== eq && !(eq === 'chair' && e.equipment === 'gym')) add('equipment_mentioned_in_text_but_not_set', `${e.id} (${e.equipment}): הטקסט מזכיר ${eq}`);
    if (!mentioned && e.equipment === eq && eq !== 'gym') add('equipment_set_but_not_in_text', `${e.id}: ${eq}`);
  }
}

// ---- names
const nameKey = s => s.replace(/[^֐-׿a-z0-9]/gi, '');
const seen = {};
for (const e of list) {
  const k = nameKey(e.name_he);
  (seen[k] = seen[k] || []).push(e.id);
  if (/[A-Za-z]{2,}/.test(e.name_he)) add('names_latin_letters', `${e.id}: ${e.name_he}`);
  if (/כנגד|כיפוף|גומייה/.test(e.name_he)) add('names_convention_terms', `${e.id}: ${e.name_he}`);
  if (/גומייה/.test(e.instructions_he)) add('text_old_band_spelling', e.id);
  if (/[א-ת]"[א-ת]/.test(e.name_he + e.instructions_he)) add('names_plain_quote_acronym', e.id);
  if (/[A-Za-z]{3,}/.test(e.name_ru) ) add('ru_names_latin_letters', `${e.id}: ${e.name_ru}`);
}
Object.values(seen).filter(a => a.length > 1).forEach(a => add('names_duplicate', a.join(' = ')));

// ---- instruction text quality
const lens = list.map(e => e.instructions_he.length).sort((a, b) => a - b);
const median = lens[Math.floor(lens.length / 2)];
for (const e of list) {
  const t = e.instructions_he;
  if (t.length < 90) add('text_very_short', `${e.id} (${t.length}): ${t}`);
  if (t.length > 420) add('text_very_long', `${e.id} (${t.length})`);
  if (!/[.!?]$/.test(t.trim())) add('text_no_final_period', e.id);
  if (/\n|  /.test(t)) add('text_whitespace_oddity', e.id);
  if (/TODO/.test(t)) add('text_todo', e.id);
  const r = e.instructions_ru.length / t.length;
  if (r < 0.9 || r > 1.9) add('ru_length_ratio_outlier', `${e.id}: ru/he = ${r.toFixed(2)}`);
  if (heRe.test(e.name_ru + e.instructions_ru + e.default_reps_ru)) add('ru_contains_hebrew', e.id);
}

// ---- near-duplicate instructions (token Jaccard) and identical images
const tok = s => new Set(s.replace(/[^֐-׿a-z0-9 ]/gi, ' ').split(/\s+/).filter(w => w.length > 2));
const toks = Object.fromEntries(list.map(e => [e.id, tok(e.instructions_he)]));
for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
  const a = toks[list[i].id], b = toks[list[j].id];
  let inter = 0; a.forEach(w => { if (b.has(w)) inter++; });
  const jac = inter / (a.size + b.size - inter);
  if (jac >= 0.55) {
    const linked = list[i].variant_of === list[j].id || list[j].variant_of === list[i].id || (list[i].variant_of && list[i].variant_of === list[j].variant_of);
    add('instructions_near_duplicate', `${list[i].id} ~ ${list[j].id} (${jac.toFixed(2)})${linked ? ' [same bundle]' : ' [NOT linked]'}`);
  }
}
const imgDir = path.join(ROOT, 'images');
const hashes = {}, dims = [];
for (const e of list) {
  const p = path.join(imgDir, e.image_file);
  if (!fs.existsSync(p)) { add('images_missing_file', e.id); continue; }
  const buf = fs.readFileSync(p);
  const h = crypto.createHash('md5').update(buf).digest('hex');
  (hashes[h] = hashes[h] || []).push(e.id);
  if (buf.length > 220 * 1024) add('images_large_file', `${e.id}: ${Math.round(buf.length / 1024)}KB`);
}
Object.values(hashes).filter(a => a.length > 1).forEach(a => add('images_identical', a.join(' = ')));
const referenced = new Set(list.map(e => e.image_file));
fs.readdirSync(imgDir).filter(f => !referenced.has(f)).forEach(f => add('images_orphan_file', f));

// ---- variants / bundles
const leads = {};
for (const e of list) if (e.variant_of) (leads[e.variant_of] = leads[e.variant_of] || []).push(e.id);
for (const [lead, vs] of Object.entries(leads)) {
  if (!byId[lead]) add('variants_dangling', `${lead} <- ${vs.join(',')}`);
  else {
    if (byId[lead].variant_of) add('variants_chain', lead);
    for (const v of vs) {
      if (byId[v].region !== byId[lead].region) add('variants_region_differs', `${v} (${byId[v].region}) vs ${lead} (${byId[lead].region})`);
      const root = byId[lead].name_he.split(' - ')[0];
      if (!byId[v].name_he.startsWith(root.split(' ').slice(0, 2).join(' '))) add('variants_name_not_based_on_lead', `${v}: "${byId[v].name_he}" vs lead "${byId[lead].name_he}"`);
    }
  }
}
// families that share the first two words of the name but are not (all) linked
const fam = {};
for (const e of list) { const k = e.name_he.split(' - ')[0].split(' ').slice(0, 2).join(' '); (fam[k] = fam[k] || []).push(e); }
for (const [k, es] of Object.entries(fam)) {
  if (es.length < 2) continue;
  const roots = new Set(es.map(e => e.variant_of || e.id));
  if (roots.size > 1) add('possible_unlinked_family', `"${k}": ${es.map(e => `${e.id}${e.variant_of ? '→' + e.variant_of : ''}`).join(', ')}`);
}

// ---- coverage
const regions = {}, matrix = {}, kinds = {};
const kindOf = e => /איזומטר/.test(e.name_he) ? 'איזומטרי' : /^מתיחת|^מתיחה|מתיחה פסיבית/.test(e.name_he) ? 'מתיחה' : /עמידה על רגל|טנדם|שיווי משקל|כרית/.test(e.name_he) ? 'שיווי משקל' : /גלייד|סיבוב מותני|סיבוב|רוטציית|החלקת|פנדול|רטרקציית|כפיפת צוואר$|פשיטת צוואר$|כפיפה מותנית|פשיטה מותנית|תנועתיות/.test(e.name_he) ? 'תנועתיות/טווח' : 'חיזוק/פונקציונלי';
for (const e of list) {
  regions[e.region] = (regions[e.region] || 0) + 1;
  matrix[e.region] = matrix[e.region] || {};
  matrix[e.region][e.equipment] = (matrix[e.region][e.equipment] || 0) + 1;
  kinds[e.region] = kinds[e.region] || {};
  const k = kindOf(e); kinds[e.region][k] = (kinds[e.region][k] || 0) + 1;
}
const months = {};
for (const e of list) { const m = (e.updated_at || '').slice(0, 7) || 'none'; months[m] = (months[m] || 0) + 1; }

console.log(JSON.stringify({
  total: list.length, bundles: Object.keys(leads).length, variants: list.filter(e => e.variant_of).length,
  textLength: { min: lens[0], median, max: lens[lens.length - 1] },
  repsKinds, regions, matrix, kinds, months, findings: F
}, null, 1));
