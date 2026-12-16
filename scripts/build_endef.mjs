// The English explanatory dictionary, English in English (EN → EN): the app
// pack papagaio_app/assets/packs/endef.json.gz and the site shards
// site/public/_def/en/<0..63>.json, in the shape scripts/lib/def_pack.mjs
// describes (the RU → RU dictionary's twin).
//
// Sources:
//   - data/lexicon_en (scripts/build_lexicon_en.mjs): the frequent English
//     lemmas with their Wiktionary senses;
//   - data/learner_en.json (scripts/merge_learner.mjs): plain senses with
//     examples written for learners. They lead their word (lr: 1), the
//     Wiktionary senses of the same part of speech after them (n);
//   - the English Wiktionary dump (.cache/en_wiktionary.jsonl, kaikki.org,
//     CC BY-SA 4.0), streamed once for two things: the labels of the senses
//     (archaic, dated, obsolete, rare and offensive ones go after the others, letter
//     names are dropped) and the inflected forms — went, children, better —
//     as rows {t: "went", of: "go"}, for forms in the 50,000 most frequent
//     words (.cache/en_50k.txt) whose lemma is in the lexicon.
//
// Up to three Wiktionary senses per row. Keeps the pack under 2.5 MB.
//
// Run: node scripts/build_endef.mjs [dump.jsonl]   (after build_lexicon_en.mjs)
import { createInterface } from 'node:readline';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { learnerRows, writeDefOutputs } from './lib/def_pack.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DUMP = process.argv[2] ?? join(root, '.cache', 'en_wiktionary.jsonl');
const LEX = join(root, 'data', 'lexicon_en');
const MAX_SENSES = 3;
const LIMIT = 2.5e6;

const lex = [];
for (const f of readdirSync(LEX).filter((f) => /^en_\d+\.json$/.test(f)).sort()) {
  lex.push(...JSON.parse(readFileSync(join(LEX, f), 'utf8')).words);
}
const terms = new Set(lex.map((w) => w.term));
const want = new Set(lex.map((w) => `${w.term}|${w.pos}`));
const rank = new Map();
readFileSync(join(root, '.cache', 'en_50k.txt'), 'utf8').split('\n').forEach((l, i) => {
  const w = l.split(' ')[0];
  if (w && !rank.has(w)) rank.set(w, i);
});

// Labels that send a sense to the back of its row.
const LATE = new Set(['archaic', 'dated', 'obsolete', 'rare', 'poetic', 'historical', 'derogatory', 'offensive', 'slur', 'ethnic', 'vulgar']);
const LATE_WORDS = /^\((archaic|obsolete|dated|rare|poetic)\b|\b(archaic|obsolete) (form|spelling|sense)\b/i;
const LETTER = /\b(letter of the [a-z -]*alphabet|written in the Latin script|name of the [\w -]*letter)\b/i;
// Form-of senses not worth a row.
const BAD_FORM = new Set(['archaic', 'obsolete', 'nonstandard', 'dialectal', 'misspelling', 'rare', 'alt-of', 'dated', 'pronunciation-spelling', 'eye-dialect', 'abbreviation', 'contraction']);

const late = new Map(); // term|pos|gloss -> true
const forms = new Map(); // form -> Set(lemma)
let read = 0;
if (existsSync(DUMP)) {
  const rl = createInterface({ input: createReadStream(DUMP), crlfDelay: Infinity });
  for await (const line of rl) {
    read++;
    if (read % 500000 === 0) process.stderr.write(`\r${read} lines, ${forms.size} forms  `);
    if (!line.includes('"lang_code": "en"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.lang_code !== 'en') continue;
    const term = String(e.word ?? '');
    if (!term || /[^a-zA-Z' -]/.test(term) || /^[A-Z]/.test(term)) continue;
    const k = `${term.toLowerCase()}|${e.pos}`;
    const own = want.has(k);
    const frequentForm = rank.has(term.toLowerCase());
    if (!own && !frequentForm) continue;
    for (const s of e.senses ?? []) {
      const tags = s.tags ?? [];
      if (own && tags.some((t) => LATE.has(t))) {
        for (const g of s.glosses ?? []) late.set(`${k}|${String(g).replace(/\s+/g, ' ').trim()}`, true);
      }
      if (!frequentForm || !s.form_of?.length || tags.some((t) => BAD_FORM.has(t))) continue;
      if (!tags.includes('form-of')) continue;
      const lemma = String(s.form_of[0].word ?? '').toLowerCase();
      const f = term.toLowerCase();
      if (!terms.has(lemma) || lemma === f) continue;
      if (!forms.has(f)) forms.set(f, new Set());
      forms.get(f).add(lemma);
    }
  }
  process.stderr.write('\n');
} else {
  console.error(`no dump at ${DUMP}: labels and forms skipped`);
}

// Wiktionary rows: plain senses first, labelled ones after, letters out.
const byTerm = new Map();
let dropped = 0, moved = 0;
for (const w of lex) {
  const k = `${w.term}|${w.pos}`;
  const plain = [], back = [];
  for (const d of w.defs) {
    if (LETTER.test(d)) { dropped++; continue; }
    if (late.has(`${k}|${d}`) || LATE_WORDS.test(d)) { back.push(d); moved++; } else plain.push(d);
  }
  const d = [...plain, ...back].slice(0, MAX_SENSES);
  if (!d.length) continue;
  (byTerm.get(w.term) ?? byTerm.set(w.term, []).get(w.term)).push({ t: w.term, p: w.pos, d });
}

const learnerPath = join(root, 'data', 'learner_en.json');
const learner = existsSync(learnerPath) ? JSON.parse(readFileSync(learnerPath, 'utf8')) : {};
let led = 0, leadNew = 0;
for (const [w, item] of Object.entries(learner)) {
  if (!item?.blocks?.length) continue;
  const term = w.trim().normalize('NFC');
  if (!byTerm.has(term)) { leadNew++; byTerm.set(term, []); }
  byTerm.set(term, learnerRows(term, item, byTerm.get(term), { maxOld: MAX_SENSES }));
  led++;
}

const order = (t) => rank.get(t) ?? Infinity;
const sorted = [...byTerm.keys()].sort((a, b) => order(a) - order(b) || (a < b ? -1 : a > b ? 1 : 0));
const rows = sorted.flatMap((t) => byTerm.get(t));
const formRows = [];
for (const f of [...forms.keys()].sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1))) {
  for (const lemma of [...forms.get(f)].sort().slice(0, 2)) formRows.push({ t: f, of: lemma });
}

const SOURCE = 'English Wiktionary via kaikki.org (CC BY-SA 4.0); learner senses by Azenha.AI';
const pack = join(homedir(), 'Projects', 'papagaio_app', 'assets', 'packs', 'endef.json.gz');
const out = writeDefOutputs({
  rows: [...rows, ...formRows], lang: 'en', source: SOURCE,
  packPath: pack, siteDir: join(root, 'site', 'public', '_def', 'en'),
});
console.log(`${read} dump lines; ${rows.length} rows for ${byTerm.size} headwords (learner ${led}, ${leadNew} new), ` +
  `${formRows.length} form rows; ${moved} labelled senses moved back, ${dropped} letter senses dropped`);
console.log(`app pack: ${(out.packBytes / 1e6).toFixed(2)} MB → ${pack}; site: ${out.keys} keys, ${(out.siteBytes / 1e6).toFixed(1)} MB in 64 shards`);
if (out.packBytes > LIMIT) { console.error('endef.json.gz is over 2.5 MB'); process.exitCode = 1; }
