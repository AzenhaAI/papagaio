// The explanatory dictionary on the site: Portuguese words explained in
// Portuguese, for a reader whose interface is Portuguese. The entries are
// static files (/papagaio/_def/pt/<n>.json, scripts/build_explain_pt.mjs), so
// showing one costs a small fetch and nothing on the server.
//
// Used by the dictionary page and the word pages. Both keep what they showed
// before whenever a word has no entry or the file does not arrive: this layer
// only ever adds.
import meta from '../data/explain_pt.json';

const BASE = String(import.meta.env?.BASE_URL ?? '/papagaio').replace(/\/$/, '');
const ARTICLE = /^([oa]s? |um |uma )/i;
const norm = (term) => String(term ?? '').trim().normalize('NFC').toLowerCase();

/** The key of an entry: the headword, lower case, NFC; the build's keyOf. */
export const explainKey = norm;

// The same hash as the build's shardOf.
const shardOf = (key, n) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % n;
};

// The few files asked for most recently: one is 250 KB of JSON.
const KEEP = 8;
const files = new Map(); // file number -> Promise of its entries (or null)
function file(n) {
  let got = files.get(n);
  if (got) files.delete(n); // most recent last
  else {
    got = fetch(`${BASE}/_def/pt/${n}.json?v=${meta.built}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => { if (!d) files.delete(n); return d; }); // a failed fetch may be tried again
    while (files.size >= KEEP) files.delete(files.keys().next().value);
  }
  files.set(n, got);
  return got;
}

// Word pages call a leading verb reading "verb form" (export_word_pages.mjs).
const POS_KEY = { interj: 'intj', 'verb form': 'verb' };
// A reader does not wait for a definition: past this the old view is shown.
const PATIENCE = 2500;

/**
 * The entry for a Portuguese headword, or null. Never rejects, and never
 * takes longer than PATIENCE.
 *
 * The term as written first ("a pé" is a headword of its own), without its
 * article second ("a casa" is casa). With pos, the entry counts only when it
 * has that part of speech, and that group comes first: the verb form "há" is
 * not the Arabic letter of the same spelling, and fixe the adjective does not
 * open with fixe the noun.
 */
export function explainPt(term, pos) {
  const keys = [...new Set([norm(term), norm(String(term ?? '').replace(ARTICLE, ''))])].filter(Boolean);
  if (!keys.length) return Promise.resolve(null);
  const want = POS_KEY[pos] ?? pos ?? null;
  const find = (async () => {
    for (const key of keys) {
      const d = await file(shardOf(key, meta.shards));
      const blocks = d && Object.prototype.hasOwnProperty.call(d, key) && Array.isArray(d[key]) ? d[key] : null;
      if (!blocks || !blocks.length) continue;
      if (!want) return blocks;
      const mine = blocks.filter((b) => b.p === want);
      // The learner layer (scripts/learner_pt.mjs, senses marked lr). Where
      // the dictionary has no row for the word's main use (ld: "há" only as
      // an Arabic letter, "está" only as the telephone's "Está?"), its entry
      // leads whatever row asked. Otherwise the row's own part of speech
      // still comes first ("são" the saint), and a row whose part of speech
      // the entry lacks gets the learner entry rather than nothing.
      const learner = blocks.filter((b) => b.s?.[0]?.lr);
      if (learner.length && (blocks[0].ld || !mine.length)) {
        return [...learner, ...blocks.filter((b) => !learner.includes(b))];
      }
      if (mine.length) return [...mine, ...blocks.filter((b) => b.p !== want)];
    }
    return null;
  })().catch(() => null);
  return Promise.race([find, new Promise((done) => setTimeout(() => done(null), PATIENCE))]);
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const POS = {
  // The site's own terms (src/lib/i18n.js): "nome", as Portuguese schools and dictionaries now say.
  noun: 'nome', verb: 'verbo', adj: 'adjetivo', adv: 'advérbio', phrase: 'expressão', intj: 'interjeição',
  interj: 'interjeição', pron: 'pronome', num: 'numeral', abbrev: 'abreviatura', contraction: 'contração',
  prep: 'preposição', conj: 'conjunção', det: 'determinante', article: 'artigo', prefix: 'prefixo',
  suffix: 'sufixo', proverb: 'provérbio', prep_phrase: 'locução prepositiva', adv_phrase: 'locução adverbial',
  particle: 'partícula',
};
const GENDER = { m: 'masculino', f: 'feminino', 'm/f': 'masculino e feminino' };

// Every word of a definition is a door to its own entry: reading a
// definition in the language you are learning only works if the word you do
// not know in it is one tap away. Spans, not links: a link on every word made
// 150 tab stops of one entry and took over the long press that selects text.
const STOP = new Set(['que', 'para', 'por', 'com', 'sem', 'uma', 'uns', 'umas', 'dos', 'das', 'nos', 'nas',
  'aos', 'num', 'numa', 'pelo', 'pela', 'pelos', 'pelas', 'the', 'etc', 'não', 'mais', 'como', 'seu', 'sua',
  'seus', 'suas', 'este', 'esta', 'esse', 'essa', 'isso', 'isto', 'entre', 'sobre', 'quando', 'onde', 'ser',
  'são', 'foi', 'tem', 'muito', 'muita', 'algo', 'alguém', 'algum', 'alguma', 'outro', 'outra', 'outros', 'outras']);
const ENCLITIC = /-(?:se|me|te|lhe|lhes|nos|vos|[ln]?[oa]s?)$/;
function words(text, self) {
  const src = String(text ?? '');
  const rx = /\p{L}+(?:-\p{L}+)*/gu;
  let out = '';
  let last = 0;
  let m;
  while ((m = rx.exec(src))) {
    out += esc(src.slice(last, m.index));
    const w = m[0];
    const low = w.toLowerCase();
    // "diz-se" is looked up as "diz".
    const ask = low.replace(ENCLITIC, '');
    out += (w.length < 3 || STOP.has(low) || low === self)
      ? esc(w)
      : `<span class="xw" data-w="${esc(ask)}">${esc(w)}</span>`;
    last = m.index + w.length;
  }
  return out + esc(src.slice(last));
}

// Senses of one part of speech before "mais N significados". When the entry
// leads with the product's own definitions, the Wiktionary's senses (marked
// w by the build) all wait behind that button: they repeat the first ones in
// other words before they add anything.
const SHOW = 5;

/** The first definition of an entry, for a one-line row. */
export function firstDef(blocks) {
  return blocks?.[0]?.s?.[0]?.d ?? '';
}

/**
 * An entry as HTML, in Portuguese throughout (labels included): parts of
 * speech, numbered senses with their labels and examples, synonyms, antonyms,
 * etymology and the source line. related: false leaves the synonyms and
 * antonyms out, for a page that already shows its own hand-checked ones.
 * term is the headword as the page prints it (the source link uses it).
 */
export function explainHtml(blocks, { term = '', related = true } = {}) {
  if (!blocks?.length) return '';
  const shownTerm = String(term ?? '').replace(ARTICLE, '').trim();
  const self = norm(shownTerm);
  const link = (w) => `<a class="xsyn" href="${BASE}/dictionary/?q=${encodeURIComponent(w)}" data-w="${esc(w)}">${esc(w)}</a>`;
  // Several parts of speech: three senses each on the face, not five.
  const face = blocks.length > 1 ? 3 : SHOW;
  const etys = [];
  const body = blocks.map((b) => {
    const list = b.s ?? [];
    const lead = list.some((s) => s.w) ? list.findIndex((s) => s.w) : -1;
    const shown = lead > 0 ? lead : Math.min(face, list.length);
    let before = '';
    const senses = list.map((s, i) => {
      // A grammar label repeated on every sense is printed once.
      const labels = (s.l ?? []).join(', ');
      const print = labels && labels !== before;
      before = labels;
      return `<li${i >= shown ? ' class="xhid" hidden' : ''}>` +
        (print ? `<span class="xlab${/Brasil/.test(labels) ? ' xbr' : ''}">${esc(labels)}</span> ` : '') +
        `<span class="xdef">${words(s.d, self)}</span>` +
        (s.x?.length ? s.x.map((x) => `<div class="xex">${esc(x)}</div>`).join('') : '') +
        '</li>';
    }).join('');
    const more = list.length - shown;
    if (b.ety) etys.push(b.ety);
    return `<div class="xblock">
      <div class="xpos">${esc(POS[b.p] ?? b.p ?? '')}${b.g ? ` <span>${esc(GENDER[b.g] ?? b.g)}</span>` : ''}</div>
      <ol class="xsenses">${senses}</ol>
      ${more > 0 ? `<button type="button" class="xmore">▾ mais ${more} ${more === 1 ? 'significado' : 'significados'}</button>` : ''}
      ${related && b.syn?.length ? `<div class="xrel"><span>Sinónimos:</span> ${b.syn.map(link).join(', ')}</div>` : ''}
      ${related && b.ant?.length ? `<div class="xrel"><span>Antónimos:</span> ${b.ant.map(link).join(', ')}</div>` : ''}
    </div>`;
  }).join('');
  // The Wiktionary is credited wherever any of its text is in the entry.
  const wiki = blocks.some((b) => b.wk);
  return `<div class="xpl" lang="pt-PT">
    <p class="xhint"><span class="xtouch">Toque</span><span class="xmouse">Clique</span> numa palavra para ver o que significa.</p>
    ${body}
    ${etys.length ? `<p class="xety"><span>Etimologia:</span> ${esc(etys[0])}</p>` : ''}
    ${wiki ? `<p class="xsrc">Definições adaptadas do
      <a href="https://pt.wiktionary.org/wiki/${encodeURIComponent(shownTerm)}" rel="nofollow noopener">Wikcionário</a> (CC BY-SA 4.0)</p>` : ''}
  </div>`;
}

/**
 * Wires the "mais N significados" buttons of every entry inside root, and a
 * tap on a word: onWord when the page can answer it in place (the
 * dictionary); without it the word opens in the dictionary.
 */
export function wireExplain(root, onWord) {
  root.querySelectorAll('.xmore').forEach((b) => {
    b.addEventListener('click', () => {
      const hidden = [...b.parentElement.querySelectorAll('.xhid')];
      hidden.forEach((li) => { li.hidden = false; li.classList.remove('xhid'); });
      // Focus follows the content the button revealed, not the page top.
      if (hidden[0]) { hidden[0].tabIndex = -1; hidden[0].focus({ preventScroll: true }); }
      b.remove();
    });
  });
  root.querySelectorAll('.xpl').forEach((entry) => {
    entry.addEventListener('click', (e) => {
      const el = e.target.closest('.xw, a.xsyn');
      if (!el || !entry.contains(el)) return;
      if (String(getSelection?.() ?? '').length) return; // the reader is selecting text
      const w = el.dataset.w;
      if (onWord) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; // a new tab is the reader's choice
        e.preventDefault();
        onWord(w);
      } else if (el.classList.contains('xw')) {
        location.href = `${BASE}/dictionary/?q=${encodeURIComponent(w)}`;
      }
    });
  });
}
