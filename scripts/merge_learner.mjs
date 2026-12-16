// Merges the learner-layer batches into the per-language learner files.
//
// build/learner/<lang>_out_NN.json are written batch by batch (checked by
// scripts/check_learner.mjs): { word: {blocks:[{p,s:[{d,x}]}], tr?, of?} } or
// { word: {skip: "why"} }. This folds every entry without "skip" into
// data/learner_<lang>.json, the file the dictionary builders read
// (scripts/learner_pt.mjs, build_lexicon_rudef.mjs, build_endef.mjs).
//
// Never drops an entry already in data/: a batch entry replaces the one of
// the same word (a newer pass over the same word wins), the rest stay.
// Existing keys keep their order, new ones follow in batch order, so the
// same inputs give the same file.
//
//   node scripts/merge_learner.mjs            all of pt, en, ru
//   node scripts/merge_learner.mjs ru en      only these
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IN = join(ROOT, 'build/learner');
const langs = process.argv.slice(2).length ? process.argv.slice(2) : ['pt', 'en', 'ru'];

for (const lang of langs) {
  const path = join(ROOT, `data/learner_${lang}.json`);
  const have = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const before = Object.keys(have).length;
  const files = existsSync(IN) ? readdirSync(IN).filter((f) => new RegExp(`^${lang}_out_\\d+\\.json$`).test(f)).sort() : [];
  let read = 0, skipped = 0, bad = 0, replaced = 0;
  for (const f of files) {
    let batch;
    try { batch = JSON.parse(readFileSync(join(IN, f), 'utf8')); } catch (e) { console.error(`${f}: ${e.message}`); bad++; continue; }
    for (const [w, e] of Object.entries(batch)) {
      read++;
      if (!e || e.skip) { skipped++; continue; }
      if (!Array.isArray(e.blocks) || !e.blocks.some((b) => b?.s?.length)) { bad++; continue; }
      const k = w.trim().normalize('NFC');
      if (have[k]) replaced++;
      have[k] = e;
    }
  }
  const sorted = have;
  writeFileSync(path, JSON.stringify(sorted, null, 1));
  console.log(`${lang}: ${files.length} batches, ${read} read, ${skipped} skipped, ${bad} bad; ` +
    `${before} -> ${Object.keys(sorted).length} entries (${replaced} replaced) -> ${path}`);
}
