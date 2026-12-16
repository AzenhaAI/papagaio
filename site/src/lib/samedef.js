// A word explained in its own language on the dictionary page: RU → RU and
// EN → EN. Static shards (/papagaio/_def/<ru|en>/<0..63>.json, built by
// scripts/), one fetched per word; a missing or slow shard shows nothing.
// Row format: {p, d: [], x: [examples aligned with d], s: [], of, lr, n, t}.
const BASE = String(import.meta.env?.BASE_URL ?? '/papagaio').replace(/\/$/, '');
const SHARDS = 64;
const PATIENCE = 2500;

/** The key of a row: lower case, NFC; for Russian also ё as е. */
export const sameKey = (term, lang) => {
  const k = String(term ?? '').trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
  return lang === 'ru' ? k.replace(/ё/g, 'е') : k;
};

// The same hash as shardOf in scripts/learner_pt.mjs.
const shardOf = (key) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % SHARDS;
};

const files = new Map(); // "lang/n" -> Promise of the shard (or null)
function shard(lang, n) {
  const id = `${lang}/${n}`;
  let got = files.get(id);
  if (!got) {
    got = fetch(`${BASE}/_def/${id}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => { if (!d) files.delete(id); return d; });
    if (files.size >= 6) files.delete(files.keys().next().value);
    files.set(id, got);
  }
  return got;
}

const rowsOf = async (lang, key) => {
  const d = await shard(lang, shardOf(key));
  const r = d && Object.prototype.hasOwnProperty.call(d, key) ? d[key] : null;
  return Array.isArray(r) ? r : null;
};

/**
 * {rows, formOf} for a word, or null. Never rejects, never waits longer than
 * PATIENCE. A form row (of) gives its lemma's rows instead.
 */
export function sameDef(term, lang) {
  if (lang !== 'ru' && lang !== 'en') return Promise.resolve(null);
  const key = sameKey(term, lang);
  if (!key) return Promise.resolve(null);
  const find = (async () => {
    const hit = await rowsOf(lang, key);
    if (!hit) return null;
    // A learner row may be a form and still have its own words ("left").
    const own = hit.filter((r) => r.d?.length && (!r.of || r.lr));
    if (own.length) return { rows: own, term: own[0].t ?? term, formOf: null };
    for (const f of hit.filter((r) => r.of)) {
      const lemma = (await rowsOf(lang, sameKey(f.of, lang)))?.filter((r) => !r.of && r.d?.length);
      if (lemma?.length) return { rows: lemma, term: lemma[0].t ?? f.of, formOf: lemma[0].t ?? f.of };
    }
    return null;
  })().catch(() => null);
  return Promise.race([find, new Promise((done) => setTimeout(() => done(null), PATIENCE))]);
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const POS = {
  ru: { noun: 'существительное', verb: 'глагол', adj: 'прилагательное', adv: 'наречие', pron: 'местоимение',
    num: 'числительное', prep: 'предлог', conj: 'союз', intj: 'междометие', particle: 'частица', phrase: 'выражение' },
  en: { noun: 'noun', verb: 'verb', adj: 'adjective', adv: 'adverb', pron: 'pronoun', num: 'numeral',
    prep: 'preposition', conj: 'conjunction', intj: 'interjection', particle: 'particle', phrase: 'phrase' },
};
const TXT = {
  ru: { form: 'Форма слова', more: 'Другие значения', syn: 'Синонимы', wiki: 'ru.wiktionary.org', src: 'Определения адаптированы из', wk: 'Викисловаря' },
  en: { form: 'Form of', more: 'More meanings', syn: 'Synonyms', wiki: 'en.wiktionary.org', src: 'Definitions adapted from', wk: 'Wiktionary' },
};

/**
 * The entry as HTML, in the word's own language throughout: part of speech,
 * the learner senses numbered with their examples, the older senses behind
 * "more" (shown by wireExplain's .xmore buttons), the Wiktionary credit.
 */
export function sameHtml(found, lang) {
  if (!found?.rows?.length) return '';
  const L = TXT[lang];
  const body = found.rows.map((r, bi) => {
    const d = r.d ?? [];
    const main = Math.max(1, Math.min(d.length, Number.isInteger(r.n) ? r.n : d.length));
    const shown = bi === 0 || r.lr ? main : 0;
    const items = d.map((def, i) => `<li${i >= shown ? ' class="xhid" hidden' : ''}${i >= main ? ' style="list-style:none"' : ''}>` +
      `<span class="xdef">${esc(def)}</span>` +
      (r.x?.[i] ? `<div class="xex">${esc(r.x[i])}</div>` : '') + '</li>').join('');
    const more = d.length - shown;
    return `<div class="xblock">
      <div class="xpos">${esc(POS[lang][r.p] ?? r.p ?? '')}</div>
      <ol class="xsenses">${items}</ol>
      ${more > 0 ? `<button type="button" class="xmore">▾ ${esc(L.more)} (${more})</button>` : ''}
      ${r.s?.length ? `<div class="xrel"><span>${esc(L.syn)}:</span> ${r.s.slice(0, 6).map(esc).join(', ')}</div>` : ''}
    </div>`;
  }).join('');
  const head = String(found.term ?? '');
  return `<div class="xpl panel" lang="${lang}" style="padding:12px 18px; margin:0 0 12px;">
    <div style="font-size:18px; font-weight:700; margin-bottom:6px;">${esc(head)}</div>
    ${found.formOf ? `<p class="muted" style="font-size:14px; margin:0 0 6px;">${esc(L.form)}: ${esc(found.formOf)}</p>` : ''}
    ${body}
    <p class="xsrc">${esc(L.src)} <a href="https://${L.wiki}/wiki/${encodeURIComponent(head)}" rel="nofollow noopener">${esc(L.wk)}</a> (CC BY-SA 4.0)</p>
  </div>`;
}
