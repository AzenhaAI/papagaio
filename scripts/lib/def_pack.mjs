// Writes one monolingual dictionary (RU → RU or EN → EN) in the two shapes
// its readers take, from one list of rows:
//
//   - the app pack, papagaio_app/assets/packs/<name>.json.gz:
//       { source, rows: [{ t, p, d:[...], x?:[...], s?:[...], of?, lr?, n? }] }
//     (lib/data/ru_def.dart and its English twin read it whole);
//   - the site shards, site/public/_def/<lang>/<0..63>.json:
//       { key: [row without t, plus t only when it differs from key] }
//     key = defKey(term), shard = defShard(key): the hash of shardOf in
//     scripts/learner_pt.mjs, so every reader finds a word the same way.
//
// Row order is kept as given (the builders put learner rows first), so the
// same input always gives the same bytes.
import { mkdirSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';

export const DEF_SHARDS = 64;

/** Lower case, NFC, single spaces; for Russian also ё -> е (as RuDefs.key). */
export const defKey = (t, lang) => {
  let k = String(t ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (lang === 'ru') k = k.replace(/ё/g, 'е');
  return k;
};

export const defShard = (key, n = DEF_SHARDS) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % n;
};

/** Writes the pack (if its folder exists) and the shards. Returns { packBytes, keys }. */
export function writeDefOutputs({ rows, lang, source, packPath, siteDir }) {
  let packBytes = 0;
  if (packPath && existsSync(dirname(packPath))) {
    const gz = gzipSync(Buffer.from(JSON.stringify({ source, rows })), { level: 9 });
    writeFileSync(packPath, gz);
    packBytes = gz.length;
  }
  const shards = Array.from({ length: DEF_SHARDS }, () => ({}));
  for (const r of rows) {
    const key = defKey(r.t, lang);
    if (!key) continue;
    const { t, ...rest } = r;
    const row = t === key ? rest : { t, ...rest };
    (shards[defShard(key)][key] ??= []).push(row);
  }
  let keys = 0, siteBytes = 0;
  if (siteDir) {
    mkdirSync(siteDir, { recursive: true });
    for (const f of readdirSync(siteDir)) if (/^\d+\.json$/.test(f)) rmSync(join(siteDir, f));
    shards.forEach((s, i) => {
      const body = JSON.stringify(s);
      siteBytes += body.length;
      keys += Object.keys(s).length;
      writeFileSync(join(siteDir, `${i}.json`), body);
    });
  }
  return { packBytes, keys, siteBytes };
}

/**
 * Rows for one term: the learner entry's blocks first (lr: 1), each followed
 * by the older senses of the same part of speech (n = learner senses at the
 * start of d), then the term's other rows as they were.
 *   item: { blocks: [{ p, s: [{ d, x }] }], of? }   (data/learner_<lang>.json)
 *   old:  rows of the term without the learner layer, [{ t, p, d, x?, s? }]
 */
export function learnerRows(term, item, old, { maxOld = 2 } = {}) {
  const rest = [...old];
  const out = [];
  const norm = (d) => String(d).toLowerCase().replace(/[.!?…\s]+$/u, '').trim();
  for (const b of item.blocks ?? []) {
    const senses = (b.s ?? []).filter((s) => s?.d);
    if (!senses.length) continue;
    const d = senses.map((s) => String(s.d).trim());
    const x = senses.map((s) => String(s.x ?? '').trim());
    const i = rest.findIndex((r) => r.p === b.p);
    const was = i >= 0 ? rest.splice(i, 1)[0] : null;
    const seen = new Set(d.map(norm));
    const more = (was?.d ?? []).filter((w) => !seen.has(norm(w))).slice(0, maxOld);
    const row = { t: term, p: b.p, d: [...d, ...more] };
    if (x.some(Boolean)) row.x = [...x, ...more.map(() => '')];
    if (was?.s?.length) row.s = was.s;
    if (item.of) row.of = item.of;
    row.lr = 1;
    if (more.length) row.n = d.length;
    out.push(row);
  }
  return [...out, ...rest];
}
