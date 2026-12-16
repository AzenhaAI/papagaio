// Non-verb forms, and forms of the verbs the conjugator does not cover, in
// the Portuguese explanatory dictionary.
//
// scripts/verb_forms_pt.mjs answers every simple-tense form of the product's
// 439 verbs. A reader also taps plurals and feminines (criminosos, lábios,
// perdida, consequências), comparatives (piores), and forms of the other
// verbs (criticávamos), and found nothing. The English Wiktionary's
// Portuguese section (.cache/pt_wiktionary.jsonl, kaikki.org, CC BY-SA 4.0)
// says what each of those is a form of; this script turns that into one block
// per form, in European Portuguese:
//   "Plural de criminoso. Pessoa que comete crimes."   (the lemma's first sense)
//   "Feminino de perdido. …"
//   "Forma do verbo criticar: nós, no pretérito imperfeito."  (worded exactly
//    like verb_forms_pt.mjs)
// Only for forms with no entry at all, whose lemma has one, and that occur in
// the frequency list (.cache/pt_full.txt, at least MIN_COUNT times).
// Brazilian-only forms and the "vós" persons are left out; "falamos" is not
// given as a preterite (that is "falámos" in Portugal).
//
// Strictly an addition: existing entries are never touched. What it adds is
// flagged nf: 1 (block and senses), so a rebuild replaces it, not doubles it.
//
//   build_explain_pt.mjs calls applyNounForms(entries) after the verb forms;
//   node scripts/noun_forms_pt.mjs --site site/public/_def/pt
//   node scripts/noun_forms_pt.mjs --app ../papagaio_app/assets/explain/pt
//   node scripts/noun_forms_pt.mjs --sample criminosos perdida criticávamos
import { createInterface } from 'node:readline';
import { createReadStream, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERBS } from '../src/verbs.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DUMP = join(ROOT, '.cache/pt_wiktionary.jsonl');
const FREQ = join(ROOT, '.cache/pt_full.txt');
const MIN_COUNT = 20;

const keyOf = (t) => String(t ?? '').trim().normalize('NFC').toLowerCase();
const shardOf = (key, n) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % n;
};
const both = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}` : xs[0]);

// Non-verb forms: what the gloss says -> the Portuguese label.
const NOMINAL = [
  [/^(masculine\/feminine plural|masculine plural|plural)$/, 'Plural'],
  [/^feminine plural$/, 'Feminino plural'],
  [/^(feminine singular|feminine|female equivalent)$/, 'Feminino'],
  [/^diminutive$/, 'Diminutivo'],
  [/^augmentative$/, 'Aumentativo'],
  [/^(superlative|superlative degree|absolute superlative)$/, 'Superlativo'],
  [/^comparative( degree)?$/, 'Comparativo'],
];
const PERSON = {
  'first-person singular': ['eu'],
  'second-person singular': ['tu'],
  'third-person singular': ['ele/ela/você'],
  'first/third-person singular': ['eu', 'ele/ela/você'],
  'first-person plural': ['nós'],
  'third-person plural': ['eles/elas/vocês'],
};
const IMPER = {
  'second-person singular': ['tu'],
  'third-person singular': ['você'],
  'first-person plural': ['nós'],
  'third-person plural': ['vocês'],
};
// Tenses in the order verb_forms_pt.mjs lists them.
const TENSE = [
  ['present indicative', 'no presente'],
  ['preterite indicative', 'no pretérito perfeito'],
  ['imperfect indicative', 'no pretérito imperfeito'],
  ['pluperfect indicative', 'no pretérito mais-que-perfeito'],
  ['future indicative', 'no futuro'],
  ['conditional', 'no condicional'],
  ['present subjunctive', 'no presente do conjuntivo'],
  ['imperfect subjunctive', 'no imperfeito do conjuntivo'],
  ['future subjunctive', 'no futuro do conjuntivo'],
  ['imperative', 'no imperativo'],
];
const tenseIdx = new Map(TENSE.map(([, l], i) => [l, i]));

/** One verb-form gloss ("first-person plural imperfect indicative") -> [{label, persons}] or null. */
function verbWhat(what) {
  if (/^(past participle|short past participle|masculine singular past participle)$/.test(what)) return [{ part: 1 }];
  if (what === 'gerund') return [{ ger: 1 }];
  const m = /^((?:first|second|third|first\/third)-person (?:singular|plural)) (.+)$/.exec(what);
  if (!m) return null;
  let rest = m[2].replace(/^affirmative /, '');
  if (/negative|personal infinitive/.test(rest)) return null;
  if (rest === 'imperative') {
    const p = IMPER[m[1]];
    return p ? [{ label: 'no imperativo', persons: p }] : null;
  }
  const persons = PERSON[m[1]];
  if (!persons) return null; // vós
  // "present/preterite indicative": the preterite spelt so is Brazilian.
  rest = rest.replace(/^present\/preterite /, 'present ');
  const mood = rest.split(' ').slice(1).join(' ');
  const tenses = rest.split(' ')[0].split('/').map((t) => (mood ? `${t} ${mood}` : t));
  const out = [];
  for (const t of tenses) {
    const hit = TENSE.find(([en]) => en === t);
    if (!hit) return null;
    out.push({ label: hit[1], persons });
  }
  return out;
}

const verbSet = new Set(VERBS.map((v) => keyOf(v.inf)));

/** Streams the dump: form -> { nominal: [{label, lemma, pos}], verb: Map(lemma -> [what]) }. */
export async function nounForms({ dump = DUMP, freq = FREQ, min = MIN_COUNT } = {}) {
  const common = new Set();
  if (existsSync(freq)) {
    for (const l of readFileSync(freq, 'utf8').split('\n')) {
      const [w, n] = l.split(' ');
      if (w && Number(n) >= min) common.add(keyOf(w));
    }
  }
  const forms = new Map();
  if (!existsSync(dump)) return forms;
  const rl = createInterface({ input: createReadStream(dump), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('form-of') && !line.includes(' of ')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.lang_code !== 'pt') continue;
    const form = keyOf(e.word);
    if (!form || /[\s\d]/.test(form) || (common.size && !common.has(form))) continue;
    for (const s of e.senses ?? []) {
      const tags = s.tags ?? [];
      if (tags.some((t) => /^(Brazil|obsolete|archaic|misspelling|nonstandard|dated|rare)$/.test(t))) continue;
      for (const g of s.glosses ?? []) {
        const m = /^(.+?) of ([\p{L}-]+)$/u.exec(String(g).trim());
        if (!m) continue;
        const lemma = keyOf(s.form_of?.[0]?.word ?? m[2]);
        if (!lemma || lemma === form) continue;
        const f = forms.get(form) ?? { nominal: [], verb: new Map() };
        if (e.pos === 'verb') {
          if (verbSet.has(lemma)) continue; // verb_forms_pt.mjs has it
          const w = verbWhat(m[1]);
          if (!w) continue;
          if (!f.verb.has(lemma)) f.verb.set(lemma, []);
          f.verb.get(lemma).push(...w);
        } else {
          const hit = NOMINAL.find(([re]) => re.test(m[1]));
          if (!hit) continue;
          if (!f.nominal.some((x) => x.lemma === lemma && x.label === hit[1])) f.nominal.push({ label: hit[1], lemma, pos: e.pos });
        }
        forms.set(form, f);
      }
    }
  }
  return forms;
}

const firstSense = (blocks, pos) => {
  const own = (blocks ?? []).filter((b) => !b.nf && !b.af);
  const b = own.find((x) => x.p === pos) ?? own[0];
  const s = (b?.s ?? []).find((x) => !x.nf && !x.af && x.d);
  return s ? String(s.d).trim() : '';
};

/** The block for one form, or null. */
export function formBlock(form, f, get) {
  const nominal = f.nominal.filter((x) => get(x.lemma)?.length);
  if (nominal.length) {
    const s = nominal.slice(0, 2).map(({ label, lemma, pos }) => {
      let first = firstSense(get(lemma), pos);
      if (first.length > 200) first = first.slice(0, 197).replace(/\s+\S*$/, '') + '…';
      return { d: `${label} de ${lemma}.${first ? ` ${first}` : ''}`, nf: 1 };
    });
    return { p: nominal[0].pos === 'adj' ? 'adj' : 'noun', s, nf: 1 };
  }
  const verbs = [...f.verb].filter(([v]) => get(v)?.length).slice(0, 3);
  if (!verbs.length) return null;
  const s = verbs.map(([verb, whats]) => {
    const bits = [];
    if (whats.some((w) => w.part)) bits.push(`particípio passado (ex.: tenho ${form})`);
    if (whats.some((w) => w.ger)) bits.push('gerúndio');
    const byTense = new Map();
    for (const w of whats) {
      if (!w.label) continue;
      const ps = byTense.get(w.label) ?? [];
      for (const p of w.persons) if (!ps.includes(p)) ps.push(p);
      byTense.set(w.label, ps);
    }
    const order = ['eu', 'tu', 'ele/ela/você', 'você', 'nós', 'eles/elas/vocês', 'vocês'];
    for (const [label, ps] of [...byTense].sort((a, b) => tenseIdx.get(a[0]) - tenseIdx.get(b[0]))) {
      bits.push(`${both(ps.sort((a, b) => order.indexOf(a) - order.indexOf(b)))}, ${label}`);
    }
    return bits.length ? { d: `Forma do verbo ${verb}: ${bits.join('; ')}.`, nf: 1 } : null;
  }).filter(Boolean);
  return s.length ? { p: 'verb', s, nf: 1 } : null;
}

/** Applies the forms to a Map or plain object of key -> blocks. */
export function applyNounForms(entries, forms) {
  const get = (k) => (entries instanceof Map ? entries.get(k) : entries[k]);
  const set = (k, v) => (entries instanceof Map ? entries.set(k, v) : (entries[k] = v));
  const del = (k) => (entries instanceof Map ? entries.delete(k) : delete entries[k]);
  const keys = entries instanceof Map ? [...entries.keys()] : Object.keys(entries);
  // What this script wrote before goes first, so a rebuild starts clean.
  let removed = 0;
  for (const k of keys) {
    const b = get(k);
    if (!b?.some((x) => x.nf || x.s?.some((s) => s.nf))) continue;
    const keep = b.filter((x) => !x.nf).map((x) => ({ ...x, s: (x.s ?? []).filter((s) => !s.nf) })).filter((x) => x.s.length);
    if (keep.length) set(k, keep); else { del(k); removed++; }
  }
  let nominal = 0, verb = 0;
  for (const form of [...forms.keys()].sort()) {
    if (get(form)?.length) continue; // strictly additive
    const b = formBlock(form, forms.get(form), get);
    if (!b) continue;
    set(form, [b]);
    if (b.p === 'verb') verb++; else nominal++;
  }
  return { nominal, verb, removed };
}

function patchDir(dir, { gz }, forms) {
  const files = readdirSync(dir).filter((f) => /^\d+\.json(\.gz)?$/.test(f));
  const N = files.length;
  const read = (f) => JSON.parse((gz ? gunzipSync(readFileSync(join(dir, f))) : readFileSync(join(dir, f))).toString('utf8'));
  const all = {};
  for (const f of files) Object.assign(all, read(f));
  const r = applyNounForms(all, forms);
  const out = Array.from({ length: N }, () => ({}));
  for (const k of Object.keys(all).sort()) out[shardOf(k, N)][k] = all[k];
  let bytes = 0;
  out.forEach((s, i) => {
    const raw = Buffer.from(JSON.stringify(s));
    const body = gz ? gzipSync(raw, { level: 9 }) : raw;
    bytes += body.length;
    writeFileSync(join(dir, `${i}.json${gz ? '.gz' : ''}`), body);
  });
  const idx = join(dir, 'index.json');
  if (gz && existsSync(idx)) {
    const meta = JSON.parse(readFileSync(idx, 'utf8'));
    meta.count = Object.keys(all).length;
    writeFileSync(idx, JSON.stringify(meta));
  }
  console.log(`noun forms: ${r.nominal} nominal + ${r.verb} verb forms in ${dir} (${Object.keys(all).length} entries, ${(bytes / 1e6).toFixed(2)} MB, ${N} shards)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : null; };
  const site = at('--site'), app = at('--app');
  if (!site && !app && !process.argv.includes('--sample')) {
    console.error('usage: node scripts/noun_forms_pt.mjs [--site <dir>] [--app <dir>] | --sample <form>…');
    process.exit(2);
  }
  const forms = await nounForms();
  if (process.argv.includes('--sample')) {
    for (const w of process.argv.slice(process.argv.indexOf('--sample') + 1)) {
      const f = forms.get(keyOf(w));
      console.log(w, '→', f ? JSON.stringify({ nominal: f.nominal, verb: [...f.verb] }) : '(none)');
    }
    console.log(`(${forms.size} forms)`);
  }
  if (site) patchDir(site, { gz: false }, forms);
  if (app) patchDir(app, { gz: true }, forms);
}
