// Snapshots of /api/counts, /api/deck and the verb tables as static files, written before a
// site build into public/_def/ (served from Pages, excluded from Functions).
//
// The home and dictionary pages asked the Worker for these on every view,
// and Cloudflare's free plan counts each one against the account's 100,000
// requests a day, shared by every product on azenha.ai. The numbers change
// once a day and the deck between deploys at most, so a snapshot per build
// serves the same answer for nothing. Pages fall back to the API when a file
// is missing, so a build that could not reach the API still works.
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { conjugate } from '../../src/conjugate.js';
import { VERBS } from '../../src/verbs.js';
import { GLOSS_RU } from '../../src/verbs_ru.js';
import { VERB_EXAMPLES } from '../../src/verb_examples.js';
import { VERB_SHARDS, verbShard } from '../src/lib/verbdata.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', '_def');
const ROOT_DATA = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
const API = 'https://azenha.ai';
const files = [
  // Kept even when the server has no saved counts ({stale: true}): the pages
  // then keep the figures they shipped with, and still ask the Worker nothing.
  ['counts.json', '/api/counts', (d) => d && typeof d === 'object' && !Array.isArray(d)],
  ['deck-pt.json', '/api/deck?course=pt&limit=2000', (d) => (d?.cards?.length ?? 0) > 500],
  ['deck-en.json', '/api/deck?course=en&limit=2000', (d) => (d?.cards?.length ?? 0) > 100],
];

mkdirSync(OUT, { recursive: true });
for (const [name, path, ok] of files) {
  const out = join(OUT, name);
  try {
    const r = await fetch(API + path, { headers: { 'user-agent': 'papagaio-site-build' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    if (!ok(d)) throw new Error('unexpected shape');
    // Russian examples and notes for the Portuguese deck (data/deck_ru.json):
    // merged here, so the pages need no database column for them.
    if (name === 'deck-pt.json') {
      const ru = JSON.parse(readFileSync(join(ROOT_DATA, 'deck_ru.json'), 'utf8')).cards;
      for (const c of d.cards) {
        const x = ru[c.id];
        if (x?.e) c.ex_trans_ru = x.e;
        if (x?.n) c.note_ru = x.n;
      }
    }
    writeFileSync(out, JSON.stringify(d));
    console.log(`static data: ${name} (${path})`);
  } catch (e) {
    console.warn(`static data: ${name} not refreshed (${e.message})${existsSync(out) ? ', keeping the previous one' : ', pages will use the API'}`);
  }
}

// Verb tables, computed here with the Worker's own engine (no request): the
// list as /api/conjugate?list answers it, and every verb's table as
// /api/conjugate?v= does, in VERB_SHARDS files (~16 KB gzipped each).
{
  const dir = join(OUT, 'verbs');
  mkdirSync(dir, { recursive: true });
  const list = { count: VERBS.length, verbs: VERBS.map((v) => ({ ...v, gloss_ru: GLOSS_RU[v.inf] ?? null })) };
  writeFileSync(join(dir, 'list.json'), JSON.stringify(list));
  const shards = Array.from({ length: VERB_SHARDS }, () => ({}));
  for (const v of VERBS) {
    const inf = v.inf.replace(/-se$/, '');
    const forms = conjugate(inf);
    if (!forms) continue;
    shards[verbShard(v.inf)][v.inf] = {
      verb: v.inf, gloss: v.gloss ?? '', gloss_ru: GLOSS_RU[v.inf] ?? null, conj: forms,
      examples: VERB_EXAMPLES[v.inf] ?? VERB_EXAMPLES[inf] ?? null,
    };
  }
  shards.forEach((x, n) => writeFileSync(join(dir, `${n}.json`), JSON.stringify(x)));
  console.log(`static data: verbs (${VERBS.length} in ${VERB_SHARDS} files)`);
}

// Pronunciation in Cyrillic for the Russian interface: headword -> "[тынью́]",
// from the learner layer (data/learner_pt.json). Small (tens of KB), fetched
// once by the dictionary when the interface is Russian.
{
  const learner = JSON.parse(readFileSync(join(ROOT_DATA, 'learner_pt.json'), 'utf8'));
  const tr = Object.fromEntries(Object.entries(learner)
    .filter(([, v]) => typeof v?.tr === 'string' && /[а-яё]/i.test(v.tr))
    .map(([k, v]) => [k, v.tr.trim()]));
  // The deck's own cards (data/deck_ru.json, field t), keyed by the term as the
  // card shows it ("o pássaro", "bom dia"); a learner-layer word keeps its own.
  const deckFile = join(OUT, 'deck-pt.json');
  if (existsSync(deckFile)) {
    const ruCards = JSON.parse(readFileSync(join(ROOT_DATA, 'deck_ru.json'), 'utf8')).cards;
    for (const c of JSON.parse(readFileSync(deckFile, 'utf8')).cards ?? []) {
      const t = ruCards[c.id]?.t;
      const key = String(c.term ?? '').trim().toLowerCase();
      if (key && typeof t === 'string' && /[а-яё]/i.test(t) && !tr[key]) tr[key] = t.trim();
    }
    // A word reached without its article ("casa" tapped in a definition, a
    // lexicon hit) finds the card's transcription too: the bare key is added
    // where it is missing, with the article's sound dropped from the front.
    for (const [k, v] of Object.entries({ ...tr })) {
      const m = /^(?:o|a|os|as|um|uma) (.+)$/.exec(k);
      if (!m || tr[m[1]]) continue;
      const bare = v.replace(/^\[?[^\s\]]+\s+/, (x) => (x.startsWith('[') ? '[' : ''));
      tr[m[1]] = bare;
    }
  }
  // «ɐ» (a reduced a) slipped into some transcriptions; a Russian reader
  // reads «а» there anyway.
  for (const k of Object.keys(tr)) tr[k] = tr[k].replace(/ɐ/g, 'а');
  writeFileSync(join(OUT, 'tr_ru.json'), JSON.stringify(tr));
  console.log(`static data: tr_ru (${Object.keys(tr).length} words)`);
}
