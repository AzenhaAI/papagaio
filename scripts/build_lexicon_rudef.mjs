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
// Run: node scripts/build_lexicon_rudef.mjs   (needs .cache/ru_ruwiki.jsonl)

import { createInterface } from 'node:readline';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const SKIP_LABEL = /^(устар|истор|обл\.|диал|церк|старин|мол\. жарг|крим\. жарг|вульг|бран|обсц|матем|физ\.|хим\.|биол|спец|техн|лингв|филос|астрон|геол|анат|информ|полигр|геометр|минерал|психол|топол|логич|стат\.)/i;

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

const words = new Map();
let read = 0;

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
  for (const s of e.senses ?? []) {
    if (s.form_of || (s.tags ?? []).includes('form-of')) continue;
    for (const g0 of s.glosses ?? []) {
      let g = clean(g0);
      // A leading label ("разг.", "перен.") is kept apart from the text.
      const m = /^((?:[а-яё-]+\.\s*){1,3})(.*)$/i.exec(g);
      if (m && m[2]) {
        const lab = m[1].trim();
        if (SKIP_LABEL.test(lab)) { g = ''; } else { labels.add(lab); g = m[2]; }
      }
      if (!g || g.length < 3 || FORM_GLOSS.test(g)) continue;
      if (!defs.includes(g)) defs.push(g.length > 220 ? g.slice(0, 217).replace(/\s+\S*$/, '') + '…' : g);
    }
    if (defs.length >= 3) break;
  }
  if (!defs.length) continue;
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

// The app's copy (papagaio_app/assets/packs/rudef.json.gz, read by
// lib/data/ru_def.dart): two definitions of at most 160 characters and three
// synonyms per headword, short keys.
const cut = (d) => d.length <= 160 ? d : d.slice(0, 157).replace(/\s+\S*$/, '') + '…';
const rows = all.map((w) => ({ t: w.term, p: w.pos, d: w.defs.slice(0, 2).map(cut), ...(w.syn.length ? { s: w.syn.slice(0, 3) } : {}) }));
const appAsset = join(homedir(), 'Projects', 'papagaio_app', 'assets', 'packs', 'rudef.json.gz');
if (existsSync(dirname(appAsset))) {
  const gz = gzipSync(Buffer.from(JSON.stringify({ source: 'Russian Wiktionary via kaikki.org (CC BY-SA)', rows })), { level: 9 });
  writeFileSync(appAsset, gz);
  console.log(`app pack: ${rows.length} rows, ${(gz.length / 1e6).toFixed(1)} MB → ${appAsset}`);
}
