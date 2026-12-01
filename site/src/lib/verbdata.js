// Verb tables from the site build (public/_def/verbs/, written by
// scripts/fetch_static_data.mjs from the Worker's own engine), so opening the
// verbs page or a verb in the dictionary costs no Worker request. Anything the
// files do not have (a typed form, a verb outside the list) still goes to
// /api/conjugate.
const BASE = '/papagaio/_def/verbs';
export const VERB_SHARDS = 16;
export const verbShard = (inf) => {
  let h = 0;
  for (const ch of inf) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % VERB_SHARDS;
};
const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').trim();
const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));

let list = null;
export const verbList = () => (list ??= getJson(`${BASE}/list.json`)
  .catch(() => { list = null; return getJson('/api/conjugate?list'); }));

const shards = new Map();
// The table for one verb, or null when it is not a verb we can conjugate.
export async function verbTable(v) {
  const want = String(v ?? '').trim().toLowerCase();
  try {
    const { verbs } = await verbList();
    const hit = verbs.find((x) => x.inf === want) ?? verbs.find((x) => fold(x.inf) === fold(want))
      ?? verbs.find((x) => x.inf === `${want}-se`) ?? verbs.find((x) => x.inf === want.replace(/-se$/, ''));
    if (hit) {
      const n = verbShard(hit.inf);
      if (!shards.has(n)) shards.set(n, getJson(`${BASE}/${n}.json`));
      const d = (await shards.get(n))[hit.inf];
      if (d) return d;
    }
  } catch {
    shards.clear();
  }
  const d = await getJson(`/api/conjugate?v=${encodeURIComponent(v)}`).catch(() => null);
  return d && !d.error ? d : null;
}
