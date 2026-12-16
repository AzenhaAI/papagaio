// The Russian explanatory layer: Russian words defined IN Russian, from the
// Russian-language Wiktionary via kaikki (CC BY-SA). With it a Russian word
// asked about in Russian (RU → RU in the dictionary) is answered from data on
// the device, the way lexicon_ptdef answers PT → PT and lexicon_en EN → EN,
// instead of a round trip to the translator.
//
// Kept: lemmas with at least one real definition. Dropped: inflected forms,
// cross-references ("то же, что …" stays — it is a definition), obsolete and
// dialect-only senses, proper names, multi-word headwords longer than three
// words. Output: data/lexicon_rudef/ shards of
// { term, pos, defs: [...], labels: [...], syn: [...] }.
//
// Also written, from the same rows (scripts/lib/def_pack.mjs):
//   - the app pack papagaio_app/assets/packs/rudef.json.gz (lib/data/ru_def.dart);
//   - the site shards site/public/_def/ru/<0..63>.json.
// On top of the dump:
//   - data/learner_ru.json (scripts/merge_learner.mjs) leads: plain senses
//     with examples written for learners, the dump's senses of the same part
//     of speech after them in the same row (n = learner senses), lr: 1;
//   - a word whose every sense carries a specialist label (анат. ладонь,
//     спец. профессия, хим. вещество) keeps its first such sense instead of
//     vanishing; obsolete, dialect and slang senses still go;
//   - inflected forms of the frequent headwords (10,000 nouns of build/or_rank.json,
//     the first 3,000 verbs and 2,000 adjectives of OpenRussian),
//     from the dump's own declension and conjugation tables, as rows
//     {t: "воду", of: "вода"}, only where the form is not a headword itself.
//
// Run: node scripts/build_lexicon_rudef.mjs   (needs .cache/ru_ruwiki.jsonl)

import { createInterface } from 'node:readline';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defKey, learnerRows, writeDefOutputs } from './lib/def_pack.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, '.cache', 'ru_ruwiki.jsonl');
const outDir = join(root, 'data', 'lexicon_rudef');
if (!existsSync(src)) {
  console.error('download the ruwiktionary jsonl into .cache first');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) rmSync(join(outDir, f));

const POS = new Set(['noun', 'verb', 'adj', 'adv', 'phrase', 'intj', 'pron',
  'num', 'abbrev', 'prep', 'conj', 'particle', 'det', 'name']);

// Form-of glosses as ru-wiktionary words them.
const FORM_GLOSS = /^(форма|мн\. ч\.|ед\. ч\.|прич\.|деепр\.|действ\. прич|страд\. прич|сравн\. ст|превосх\. ст|уменьш\.-ласк\. к|уменьш\. к|увелич\. к|женск\. к|субстантивир)|падеж/i;
// Senses nobody living in Portugal is asking about.
// Specialist senses go too: «коса» is a braid, not a knot-theory object.
const SKIP_LABEL = /^(устар|истор|обл\.|диал|церк|старин|мол\. жарг|крим\. жарг|вульг|бран|обсц)/i;
// Specialist senses go when the word has a plain one; a word that has only
// such senses (анат. ладонь) keeps its first.
const SPEC_LABEL = /(^|\s)(матем|физ\.|хим\.|биол|спец|техн|лингв|филос|астрон|геол|анат|информ|полигр|геометр|минерал|психол|топол|логич|стат\.|мед\.|физиол|зоол|бот\.|юр\.|экон|муз\.|воен)/i;
// Leading labels: "разг.", "перен.", "ед. ч., хим." — one or more groups of
// abbreviations, separated by commas.
const LEAD_LABEL = /^[\s,;]*((?:[а-яё]+(?:-[а-яё]+)?\.\s*){1,3})(?=[\s,;(]|$)/i;

const clean = (g) => String(g)
  .normalize('NFD').replace(/\u0301/g, '').normalize('NFC') // stress marks: муки́ → муки, cátus → catus
  .replace(/\{\{[^}]*\}\}/g, '')
  .replace(/\s+/g, ' ')
  .replace(/\s+([,.;:])/g, '$1')
  .trim();

// Only Russian words someone here would actually ask about: the OpenRussian
// frequency list and every Russian word or short phrase already used in a
// translation of ours (build/d1/cards.json trans_ru). The whole Wiktionary is
// 360,000 headwords and 70 MB; this is about a fifth of it.
const vocab = new Set(Object.keys(JSON.parse(readFileSync(join(root, 'build', 'or_rank.json'), 'utf8'))));
for (const c of JSON.parse(readFileSync(join(root, 'build', 'd1', 'cards.json'), 'utf8'))) {
  for (const part of String(c.trans_ru ?? '').split(/[;,/()]/)) {
    const p = part.trim().toLowerCase();
    if (p && p.split(/\s+/).length <= 3 && /^[ё а-я-]+$/.test(p)) vocab.add(p);
  }
}

// A frequent diminutive has no sense of its own in the dump ("уменьш.-ласк.
// к цепь"): written out, it is still a definition.
const DIMINUTIVE = [
  [/^уменьш\.-ласк\. к/i, 'уменьшительно-ласкательное к'],
  [/^уменьш\. к/i, 'уменьшительное к'],
  [/^увелич\. к/i, 'увеличительное к'],
  [/^женск\. к/i, 'женский род к'],
];
const rank = JSON.parse(readFileSync(join(root, 'build', 'or_rank.json'), 'utf8'));
const TOP = 10000;
// build/or_rank.json ranks nouns first, then verbs, then adjectives (it is
// OpenRussian's lists one after another), so its first 10,000 are all
// nouns. The frequent headwords whose forms are added: those, and the first
// VERB_TOP verbs and ADJ_TOP adjectives of OpenRussian's own frequency order.
const VERB_TOP = 3000, ADJ_TOP = 2000;
const frequent = new Set(Object.entries(rank).filter(([, r]) => r <= TOP).map(([w]) => w));
for (const [file, n] of [['verbs.csv', VERB_TOP], ['adjectives.csv', ADJ_TOP]]) {
  const path = join(root, '.cache', 'openrussian', file);
  if (!existsSync(path)) continue;
  readFileSync(path, 'utf8').split('\n').slice(1, n + 1).forEach((l) => { const w = l.split('\t')[0]; if (w) frequent.add(w); });
}
const words = new Map();
const formsOf = new Map(); // lemma -> Set(form), for the TOP headwords
let read = 0;
const strip = (w) => String(w).normalize('NFD').replace(/[\u0301\u0300]/g, '').normalize('NFC').trim();

const rl = createInterface({ input: createReadStream(src), crlfDelay: Infinity });
for await (const line of rl) {
  read++;
  if (read % 50000 === 0) process.stderr.write(`\r${read} read, ${words.size} kept  `);
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  if (e.lang_code && e.lang_code !== 'ru') continue;
  const term = String(e.word ?? '').trim();
  if (!term || term.length > 40 || !POS.has(e.pos) || e.pos === 'name') continue;
  if (!/^[ЁёА-яA-Za-z][ЁёА-я -]*$/.test(term) || /[A-Za-z]/.test(term)) continue;
  if (term.split(/\s+/).length > 3 || !vocab.has(term.toLowerCase())) continue;
  if (/^[ЁА-Я]/.test(term) && term !== term.toUpperCase()) continue; // names

  const defs = [];
  const labels = new Set();
  let spec = null; // the first specialist sense, the fallback
  let last = null; // the last resort: a diminutive, or an old sense (of a TOP word, or
  // one whose first label is another: "книжн., устар.")
  const top = frequent.has(term.toLowerCase());
  for (const s of e.senses ?? []) {
    if (s.form_of || (s.tags ?? []).includes('form-of')) continue;
    for (const g0 of s.glosses ?? []) {
      let g = clean(g0);
      // Leading labels ("разг.", "перен.", "ед. ч., хим.") are kept apart
      // from the text; what is left must not start with their commas.
      const labs = [];
      for (let m; (m = LEAD_LABEL.exec(g)) && labs.length < 4;) {
        labs.push(m[1].trim());
        g = g.slice(m[0].length).replace(/^[\s,]*(?:или|и)\s+(?=[а-яё-]+\.)/i, '');
      }
      g = g.replace(/^[\s,;:]+/, '').trim();
      const lab = labs.join(' ');
      const skipped = labs.some((l) => SKIP_LABEL.test(l));
      if (!last && g.length >= 3 && !/вульг|бран|обсц|жарг/.test(lab)) {
        const dim = DIMINUTIVE.find(([re]) => re.test(g));
        if (dim) last = { d: g.replace(dim[0], dim[1]).replace(/ к ([а-яё-]+)$/i, ' к слову «$1»'), lab: '' };
        else if (skipped && (top || !SKIP_LABEL.test(labs[0])) && !FORM_GLOSS.test(g)) last = { d: g, lab };
      }
      if (skipped) continue;
      if (!g || g.length < 3 || FORM_GLOSS.test(g)) continue;
      const d = g.length > 220 ? g.slice(0, 217).replace(/\s+\S*$/, '') + '…' : g;
      if (SPEC_LABEL.test(lab)) { spec ??= { d, lab }; continue; }
      labs.forEach((l) => labels.add(l));
      if (!defs.includes(d)) defs.push(d);
    }
    if (defs.length >= 3) break;
  }
  if (!defs.length && spec) { defs.push(spec.d); labels.add(spec.lab); }
  if (!defs.length && last) { defs.push(last.d); if (last.lab) labels.add(last.lab); }
  if (!defs.length) continue;
  if (top) {
    const set = formsOf.get(term) ?? new Set();
    for (const f of e.forms ?? []) {
      const tags = f.tags ?? [];
      if (tags.includes('stressed') || tags.includes('romanization') || tags.includes('table-tags')) continue;
      const w = strip(f.form);
      if (w && w !== term && /^[ЁёА-я-]+$/.test(w) && w.length < 30) set.add(w);
    }
    if (set.size) formsOf.set(term, set);
  }
  // "действие по значению гл. сдать" is a grammarian's note, not what the
  // word means in a shop: the concrete senses go first.
  defs.sort((x, y) => /^действие по знач|^состояние по знач|^свойство по знач/.test(x) - /^действие по знач|^состояние по знач|^свойство по знач/.test(y));
  const syn = [...new Set((e.synonyms ?? []).map((x) => String(x.word ?? '').trim())
    .filter((w) => w && w !== term && /^[ЁёА-я -]+$/.test(w)))].slice(0, 6);

  const key = `${term}\u0000${e.pos}`;
  const prev = words.get(key);
  if (prev) {
    for (const d of defs) if (prev.defs.length < 3 && !prev.defs.includes(d)) prev.defs.push(d);
    continue;
  }
  words.set(key, { term, pos: e.pos, defs, labels: [...labels].slice(0, 4), syn });
}
process.stderr.write('\n');

const all = [...words.values()].sort((a, b) => a.term.localeCompare(b.term, 'ru'));
const PER = 5000;
for (let i = 0, n = 1; i < all.length; i += PER, n++) {
  const shard = String(n).padStart(3, '0');
  writeFileSync(join(outDir, `rudef_${shard}.json`), JSON.stringify({
    meta: { shard, source: 'Russian Wiktionary via kaikki.org (CC BY-SA)' },
    words: all.slice(i, i + PER),
  }));
}
console.log(`${read} entries read, ${all.length} kept, ${Math.ceil(all.length / PER)} shards`);

// The app pack and the site shards: two definitions of at most 160
// characters and three synonyms per dump row, learner rows first, then the
// form rows.
const SOURCE = 'Russian Wiktionary via kaikki.org (CC BY-SA); learner senses by Azenha.AI';
const cut = (d) => d.length <= 160 ? d : d.slice(0, 157).replace(/\s+\S*$/, '') + '…';
const byTerm = new Map();
for (const w of all) {
  const row = { t: w.term, p: w.pos, d: w.defs.slice(0, 2).map(cut), ...(w.syn.length ? { s: w.syn.slice(0, 3) } : {}) };
  (byTerm.get(w.term) ?? byTerm.set(w.term, []).get(w.term)).push(row);
}
const learnerPath = join(root, 'data', 'learner_ru.json');
const learner = existsSync(learnerPath) ? JSON.parse(readFileSync(learnerPath, 'utf8')) : {};
let led = 0, leadNew = 0;
for (const [w, item] of Object.entries(learner)) {
  if (!item?.blocks?.length) continue;
  const term = w.trim().normalize('NFC');
  if (!byTerm.has(term)) { leadNew++; byTerm.set(term, []); }
  byTerm.set(term, learnerRows(term, item, byTerm.get(term)));
  led++;
}
const rows = [];
for (const term of [...byTerm.keys()].sort((a, b) => a.localeCompare(b, 'ru') || (a < b ? -1 : a > b ? 1 : 0))) rows.push(...byTerm.get(term));
// The dump's conjugation tables have no past tense or imperative («сказал»),
// and some adjectives no table at all: OpenRussian's (CC BY-SA) fill them in.
const OR = join(root, '.cache', 'openrussian');
const orCols = {
  'verbs.csv': ['imperative_sg', 'imperative_pl', 'past_m', 'past_f', 'past_n', 'past_pl', 'presfut_sg1', 'presfut_sg2', 'presfut_sg3', 'presfut_pl1', 'presfut_pl2', 'presfut_pl3'],
  'adjectives.csv': null, // every column after the bare form that holds a form
  'nouns.csv': ['sg_nom', 'sg_gen', 'sg_dat', 'sg_acc', 'sg_inst', 'sg_prep', 'pl_nom', 'pl_gen', 'pl_dat', 'pl_acc', 'pl_inst', 'pl_prep'],
};
for (const [file, cols] of Object.entries(orCols)) {
  const path = join(OR, file);
  if (!existsSync(path)) continue;
  const [head, ...lines] = readFileSync(path, 'utf8').split('\n');
  const names = head.split('\t');
  const idx = (cols ?? names.filter((c) => /^(decl_|comparative|superlative|short_)/.test(c))).map((c) => names.indexOf(c)).filter((i) => i >= 0);
  for (const line of lines) {
    const f = line.split('\t');
    const lemma = f[0];
    if (!lemma || !frequent.has(lemma) || !byTerm.has(lemma)) continue;
    const set = formsOf.get(lemma) ?? new Set();
    for (const i of idx) {
      for (const v of String(f[i] ?? '').split(/[,;]\s*/)) {
        const w = strip(v.replace(/'/g, ''));
        if (w && w !== lemma && /^[ЁёА-я-]+$/.test(w) && w.length < 30) set.add(w);
      }
    }
    if (set.size) formsOf.set(lemma, set);
  }
}
// Forms: only where the key is not a headword already (ё folded the way
// the readers fold it).
const heads = new Set([...byTerm.keys()].map((t) => defKey(t, 'ru')));
const formRows = [];
const seenForm = new Set();
for (const lemma of [...formsOf.keys()].sort()) {
  if (!byTerm.has(lemma)) continue;
  for (const f of [...formsOf.get(lemma)].sort()) {
    const k = defKey(f, 'ru');
    if (heads.has(k) || seenForm.has(`${k}|${lemma}`)) continue;
    seenForm.add(`${k}|${lemma}`);
    formRows.push({ t: f, of: lemma });
  }
}
const appAsset = join(homedir(), 'Projects', 'papagaio_app', 'assets', 'packs', 'rudef.json.gz');
const out = writeDefOutputs({
  rows: [...rows, ...formRows], lang: 'ru', source: SOURCE,
  packPath: appAsset, siteDir: join(root, 'site', 'public', '_def', 'ru'),
});
console.log(`learner layer: ${led} headwords (${leadNew} not in the dump); ${rows.length} rows, ${formRows.length} form rows`);
console.log(`app pack: ${(out.packBytes / 1e6).toFixed(2)} MB → ${appAsset}; site: ${out.keys} keys, ${(out.siteBytes / 1e6).toFixed(1)} MB in 64 shards`);
if (out.packBytes > 4.5e6) { console.error('rudef.json.gz is over 4.5 MB'); process.exitCode = 1; }
