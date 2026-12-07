// The learner layer of the Portuguese explanatory dictionary.
//
// The explanatory entries (scripts/build_explain_pt.mjs) lead with the
// teaching deck's own definitions where a word is in the deck. The frequent
// words outside it were led by the Portuguese Wiktionary: a dozen bookish,
// often Brazilian senses (passar), or the wrong word altogether — "está"
// answered only with the telephone greeting. data/learner_pt.json gives the
// first thousand words what the deck gives its own: one to three senses in
// plain European Portuguese, each with an everyday example, and for an
// inflected form what it is a form of. Those lead; what was there before stays
// as the entry's folded "mais significados" (w: 1).
//
// Used two ways:
//   - build_explain_pt.mjs calls applyLearner(entries) before writing files,
//     so a rebuild keeps the layer;
//   - as a command, on files already built, without the Wiktionary dump:
//       node scripts/learner_pt.mjs --site ../azenha/papagaio/_def/pt
//       node scripts/learner_pt.mjs --app ../papagaio_app/assets/explain/pt
//     Idempotent: senses it wrote before (lr: 1) are replaced, not doubled.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LEARNER = join(ROOT, 'data/learner_pt.json');

const keyOf = (t) => String(t ?? '').trim().normalize('NFC').toLowerCase();
const norm = (d) => String(d ?? '').toLowerCase().replace(/[.!?…\s]+$/u, '').replace(/\s+/g, ' ').trim();
const shardOf = (key, n) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % n;
};

export function loadLearner(path = LEARNER) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

/** One entry (a list of part-of-speech blocks) with the learner layer on top. */
export function learnerEntry(blocks, item) {
  // Senses this layer wrote before (lr) and the generated verb-form senses
  // (af, scripts/verb_forms_pt.mjs) are not kept: the learner entry says
  // what the form is itself, and the form layer is re-added after it.
  // A block left empty here is kept until the end: the learner block that
  // takes its place inherits its keys (gender, the Wiktionary credit), so a
  // second run gives the same entry as the first.
  const old = (blocks ?? [])
    .map(({ af, ...b }) => ({ ...b, s: (b.s ?? []).filter((s) => !s.lr && !s.af) }));
  // Forms (of): the blocks the learner layer does not cover belong to other
  // words spelt the same, so their etymology must not be printed as this
  // word's ("vão" the verb form is not Latin vanus).
  if (item.of) old.forEach((b) => { delete b.ety; });
  const lead = [];
  for (const lb of item.blocks) {
    const mine = lb.s.map((s) => ({ d: s.d, ...(s.x ? { x: [s.x] } : {}), lr: 1 }));
    const seen = new Set(mine.map((s) => norm(s.d)));
    const i = old.findIndex((b) => b.p === lb.p);
    const was = i >= 0 ? old.splice(i, 1)[0] : { p: lb.p };
    const rest = (was.s ?? []).filter((s) => !seen.has(norm(s.d))).map((s) => ({ ...s, w: 1 }));
    // Synonyms come per word, not per sense: under hand-written senses they
    // read as synonyms of the wrong one (the deck's rule in build_explain_pt).
    const { syn, ant, ...keep } = was;
    lead.push({ ...keep, p: lb.p, s: [...mine, ...rest] });
  }
  // lead: the dictionary has no row for this word's main use (its rows are
  // other words spelt the same, or the dump's guess: "há" as an Arabic
  // letter), so the readers put this entry first whatever row asked for it.
  if (item.lead) lead[0].ld = 1;
  else delete lead[0].ld;
  return [...lead, ...old.filter((b) => b.s.length)];
}

/** Applies the layer to a Map or plain object of key -> blocks. Returns the count. */
export function applyLearner(entries, learner = loadLearner()) {
  let n = 0;
  const get = (k) => (entries instanceof Map ? entries.get(k) : entries[k]);
  const set = (k, v) => (entries instanceof Map ? entries.set(k, v) : (entries[k] = v));
  for (const [k, item] of Object.entries(learner)) {
    if (!item?.blocks?.length) continue;
    set(keyOf(k), learnerEntry(get(keyOf(k)), item));
    n++;
  }
  return n;
}

// ---- Command: patch built shards in place ----
function patchDir(dir, { gz }) {
  const files = readdirSync(dir).filter((f) => /^\d+\.json(\.gz)?$/.test(f));
  const N = files.length;
  const read = (f) => JSON.parse((gz ? gunzipSync(readFileSync(join(dir, f))) : readFileSync(join(dir, f))).toString('utf8'));
  const shards = new Map(files.map((f) => [Number(f.split('.')[0]), read(f)]));
  const learner = loadLearner();
  let n = 0, added = 0;
  for (const [k, item] of Object.entries(learner)) {
    if (!item?.blocks?.length) continue;
    const key = keyOf(k);
    const s = shards.get(shardOf(key, N));
    if (!(key in s)) added++;
    s[key] = learnerEntry(s[key], item);
    n++;
  }
  for (const [i, s] of shards) {
    const body = Buffer.from(JSON.stringify(s));
    writeFileSync(join(dir, `${i}.json${gz ? '.gz' : ''}`), gz ? gzipSync(body, { level: 9 }) : body);
  }
  const idx = join(dir, 'index.json');
  if (gz && existsSync(idx)) {
    const meta = JSON.parse(readFileSync(idx, 'utf8'));
    meta.count = [...shards.values()].reduce((m, s) => m + Object.keys(s).length, 0);
    writeFileSync(idx, JSON.stringify(meta));
  }
  console.log(`learner layer: ${n} headwords in ${dir} (${added} new), ${N} shards`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : null; };
  const site = at('--site'), app = at('--app');
  if (!site && !app) {
    console.error('usage: node scripts/learner_pt.mjs [--site <_def/pt dir>] [--app <assets/explain/pt dir>]');
    process.exit(2);
  }
  if (site) patchDir(site, { gz: false });
  if (app) patchDir(app, { gz: true });
}
