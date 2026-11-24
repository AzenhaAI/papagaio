// The daily bulletin: what happened on the island, at the level you read.
//
// Everything else in this product waits for the learner to show up. This
// arrives at them, and it carries news they actually need — a strike, a road
// closed, a levada shut, an immigration rule changed. That is the whole reason
// it exists: a reason to open the app on a day when studying is the last thing
// you feel like.
//
// The feed is the one already gathered for the island's other site, so no new
// scraping and no second source to keep alive. We never republish their text:
// the bulletin is written from the headlines in our own words, at a level the
// original never had, and every item keeps a link back to who reported it.

import { chatLive } from './llm.js';

const FEED = 'https://azenha.ai/ativa/news_feed.json';

// The feed serves the island's other site and carries more than island news:
// trail-running posts in English, and on a match day more football than
// anything else. The bulletin is credited to JM-Madeira everywhere it is
// shown, so only JM-Madeira's items may go into it.
const SOURCE = 'JM Madeira';
// Sport fills a third of the feed and is the least useful part of it for
// someone who needs to know about a strike: it goes last, as filler.
const FILLER = new Set(['desporto']);

export const LEVELS = {
  a2: {
    label: 'A2',
    how: 'Very short sentences, present tense and pretérito perfeito only, the thousand most common words. ' +
         'One or two sentences per item.',
  },
  b1: {
    label: 'B1',
    how: 'Everyday sentences, past and future allowed, some subordinate clauses. ' +
         'Ordinary vocabulary, no jargon left unexplained. One to three sentences per item.',
  },
  b2: {
    label: 'B2',
    how: 'Natural adult prose, the way a newsreader would say it, including ' +
         'the conjuntivo where it belongs. Do not simplify the grammar. Up to three sentences per item.',
  },
};

/** YYYY-MM-DD of a moment, on the island's clock. */
export function lisbonDay(at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(at);
}

/**
 * "Terça-feira, 24 de novembro de 2026." — written here, not by the model:
 * left to itself it read the date off the newest headline and opened Tuesday's
 * bulletin with Monday's date.
 */
export function dateLine(day) {
  const s = new Intl.DateTimeFormat('pt-PT', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(new Date(`${day}T12:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}

/**
 * The items a bulletin may be written from: JM-Madeira only, deduplicated by
 * title, nothing older than the day before `day`, sport last.
 */
export function pickItems(feed, { day, limit = 12 } = {}) {
  const floor = day
    ? new Date(Date.parse(`${day}T00:00:00Z`) - 2 * 86400000).toISOString().slice(0, 10)
    : '';
  const seen = new Set();
  const main = [];
  const filler = [];
  for (const it of Array.isArray(feed?.items) ? feed.items : []) {
    if (it?.source !== SOURCE) continue;
    const title = String(it?.title ?? '').trim();
    const date = String(it?.date ?? '').slice(0, 10);
    if (!title || seen.has(title)) continue;
    if (floor && date && date < floor) continue;
    seen.add(title);
    const item = {
      title,
      snippet: String(it?.snippet ?? '').trim().slice(0, 400),
      link: String(it?.link ?? ''),
      date,
    };
    (FILLER.has(it?.cat) ? filler : main).push(item);
  }
  return [...main, ...filler].slice(0, limit);
}

/** Today's items, newest first. */
export async function fetchItems(env, { day, limit = 12 } = {}) {
  const r = await fetch(FEED, { cf: { cacheTtl: 1800, cacheEverything: true } });
  if (!r.ok) throw new Error('news feed unreachable');
  const out = pickItems(await r.json(), { day, limit });
  if (!out.length) throw new Error('news feed empty');
  return out;
}

const SYSTEM = (level, day) => `You write a short daily news bulletin in EUROPEAN Portuguese (pt-PT) for someone learning the language while living in Madeira.

Level: ${LEVELS[level].label}. ${LEVELS[level].how}

Today is ${day}. You get numbered items: a headline, the date it was published, and the opening lines of the report, usually cut off mid-sentence.

Hard rules:
- European Portuguese only. Never Brazilian: autocarro not ônibus, comboio not trem, "estou a fazer" not "estou fazendo".
- Report ONLY what the headline and the opening lines state. Do not add numbers, causes, consequences, plans, quotes or "what this means for residents" unless the source says so. A short bulletin that is true beats a full one that is guessed. Never finish a sentence the source leaves cut off. When the source has nothing more to say, stop: no closing remark on why the story matters.
- You may say in a few words what a place or institution is (general knowledge), never what it did.
- Your own words: never copy a sentence from the source, and never seven of its words in a row. Every paragraph ends with a complete sentence.
- Choose the four or five items that matter most to someone who lives here: transport, roads, strikes, weather, health, rules and prices, public events. Skip party statements unless something was actually decided. Skip an item you do not understand.
- One short paragraph per item, most important first.
- An item published before today happened "ontem" or on the day named, not "hoje".
- Do not write the date or a greeting; the bulletin's opening line is added for you.
- "words": eight to ten Portuguese words from YOUR text that an ${LEVELS[level].label} learner would not know. Dictionary form: nouns in the singular with their article ("a greve"), verbs in the infinitive. No proper names, no foreign words, no numbers. Gloss each in English ("en") and in Russian ("ru"), one to three words, the meaning it has in your text.

Answer strictly as JSON:
{
  "items": [{"text": "the paragraph"}],
  "words": [{"pt": "a greve", "en": "strike", "ru": "забастовка"}]
}`;

/** The words of a text that can tell one report from another. */
function tokens(text) {
  return new Set(
    String(text ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9]+/).filter((t) => t.length >= 4 || /^\d+$/.test(t))
  );
}

/**
 * Which report a paragraph was written from, or null.
 *
 * Asked to name the item it used, the model numbered its own paragraphs 1 to 5
 * instead, and the bulletin credited five reports it had not read. So the
 * credit is worked out here, from the words the paragraph shares with each
 * report; a word found in every report ("Funchal", "Câmara") counts for little,
 * and a paragraph that shares nothing distinctive with any of them is one the
 * model made up.
 */
export function matchItem(text, items, bags = items.map((i) => tokens(`${i.title} ${i.snippet}`))) {
  const df = new Map();
  for (const bag of bags) for (const t of bag) df.set(t, (df.get(t) ?? 0) + 1);
  let best = null;
  let top = 0;
  const mine = tokens(text);
  bags.forEach((bag, n) => {
    let score = 0;
    for (const t of mine) if (bag.has(t)) score += 1 / df.get(t);
    if (score > top) { top = score; best = items[n]; }
  });
  return top >= 1.5 ? best : null;
}

/**
 * True when a paragraph is the report's own text rather than ours: more than a
 * fifth of its seven-word runs are found in the report. A name such as
 * "aeroportos da Madeira e do Porto Santo" gives a run or two; a lifted
 * sentence gives dozens.
 */
export function copied(text, item) {
  const words = (t) => String(t ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const src = words(`${item.title} ${item.snippet}`);
  const runs = new Set();
  for (let i = 0; i + 7 <= src.length; i += 1) runs.add(src.slice(i, i + 7).join(' '));
  const mine = words(text);
  const total = mine.length - 6;
  if (total < 4) return false;
  let hits = 0;
  for (let i = 0; i < total; i += 1) if (runs.has(mine.slice(i, i + 7).join(' '))) hits += 1;
  return hits / total > 0.2;
}

/** Model output → the stored record. Throws when nothing usable came back. */
export function assemble(out, items, { day, level }) {
  const used = [];
  const paragraphs = [];
  const bags = items.map((i) => tokens(`${i.title} ${i.snippet}`));
  for (const p of Array.isArray(out?.items) ? out.items : []) {
    const text = String(p?.text ?? (typeof p === 'string' ? p : '')).replace(/\s+/g, ' ').trim();
    const item = text ? matchItem(text, items, bags) : null;
    // A paragraph we cannot credit to a report we do not publish, and no
    // report is told twice.
    if (!item || used.includes(item)) continue;
    // Nor one that stops mid-sentence or repeats the report word for word:
    // asked for B2, the model once handed back the opening lines themselves,
    // cut off where the feed cuts them. We write from their headlines; we do
    // not reprint them.
    if (!/[.!?»”"')]$/.test(text) || copied(text, item)) continue;
    used.push(item);
    paragraphs.push(text);
  }
  if (!paragraphs.length) throw new Error('empty bulletin');

  const seen = new Set();
  const words = [];
  for (const w of Array.isArray(out?.words) ? out.words : []) {
    const pt = String(w?.pt ?? '').trim();
    const en = String(w?.en ?? w?.gloss ?? '').trim();
    if (!pt || !en || seen.has(pt.toLowerCase())) continue;
    seen.add(pt.toLowerCase());
    words.push({ pt, gloss: en, ru: String(w?.ru ?? '').trim() });
    if (words.length >= 12) break;
  }

  return {
    day,
    level,
    text: [dateLine(day), ...paragraphs].join('\n\n'),
    words,
    // Only the reports the bulletin was actually written from, in its order.
    sources: used.map((i) => ({ title: i.title, link: i.link })),
  };
}

/** The record as one reader sees it: glosses in their helper language. */
function forReader(record, helper) {
  const ru = helper === 'Russian';
  return {
    ...record,
    words: (record.words ?? []).map((w) => ({ pt: w.pt, gloss: (ru && w.ru) || w.gloss || '' })),
  };
}

/**
 * Builds and stores one day's bulletin at one level. Stored per day so the
 * model runs three times a morning for everybody, not once per reader — which
 * is also why the words carry both glosses: the first reader of the day used
 * to decide the language of everyone else's word list.
 */
export async function buildBulletin(env, { level = 'b1', helper = 'English', day } = {}) {
  const today = day ?? lisbonDay();
  const items = await fetchItems(env, { day: today });

  // The live lane rather than Groq alone: big model, then the same 70B on
  // Workers AI, and the small models only last — an 8B model writing news is
  // where most of the invented detail came from.
  const messages = [
    { role: 'system', content: SYSTEM(level, today) },
    {
      role: 'user',
      content: items
        .map((i, n) => `${n + 1}. [${i.date || 'undated'}] ${i.title}\n${i.snippet}`)
        .join('\n\n'),
    },
  ];
  const AGAIN = 'Your last answer could not be used: it copied the source, left sentences unfinished, ' +
    'or was not the JSON asked for. Write it again: every paragraph in your own words, complete sentences only.';

  // Once more when too little of the answer is usable (not JSON, paragraphs
  // copied or uncreditable): at six in the morning nobody is there to press
  // reload. The second answer is taken with whatever survives.
  let record;
  for (let attempt = 1; !record; attempt += 1) {
    try {
      const raw = await chatLive(
        env,
        attempt === 1 ? messages : [...messages, { role: 'user', content: AGAIN }],
        { json: true, maxTokens: 1800 }
      );
      const built = assemble(JSON.parse(raw), items, { day: today, level });
      if (attempt === 1 && built.sources.length < 3) throw new Error('thin bulletin');
      record = built;
    } catch (e) {
      if (attempt >= 2) throw e;
    }
  }

  // Storing it is an optimisation, not the point: a database that refuses the
  // write must not throw away a bulletin the reader is waiting for.
  await env.DB.prepare(
    `INSERT INTO bulletins (day, level, course, text, words, sources, created_at)
     VALUES (?1, ?2, 'pt', ?3, ?4, ?5, ?6)
     ON CONFLICT(day, level, course) DO UPDATE SET
       text = excluded.text, words = excluded.words,
       sources = excluded.sources, created_at = excluded.created_at`
  ).bind(
    today, level, record.text,
    JSON.stringify(record.words), JSON.stringify(record.sources),
    new Date().toISOString()
  ).run().catch(() => {});

  return forReader(record, helper);
}

/** The stored bulletin, building it on the spot if the morning job has not. */
export async function getBulletin(env, { level = 'b1', helper = 'English' } = {}) {
  const today = lisbonDay();
  // Same on the way in: if the stored copy cannot be read, write a fresh one
  // rather than telling the reader the news is broken.
  const row = await env.DB.prepare(
    `SELECT * FROM bulletins WHERE day = ?1 AND level = ?2 AND course = 'pt'`
  ).bind(today, level).first().catch(() => null);
  if (row) {
    return forReader({
      day: row.day,
      level: row.level,
      text: row.text,
      words: JSON.parse(row.words || '[]'),
      sources: JSON.parse(row.sources || '[]'),
    }, helper);
  }
  return buildBulletin(env, { level, helper });
}
