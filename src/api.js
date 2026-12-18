// JSON API shared by the bot, the website and the future mobile app.
// The Worker is an API first; the Telegram bot is one client of it.

import { translate } from './translate.js';
import { schedule } from './fsrs.js';
import { ensureEntry, lookupWord } from './entry.js';
import { SCENARIOS, LEVELS, coachTurn, coachRecap, scenarioList } from './coach.js';
import { chat, transcribe, availableModels, rateLimits } from './groq.js';
import { chatCF } from './cfai.js';
import { readAndTranslate } from './vision.js';
import { lookupWiki } from './wiki.js';
import { synthesize, googleVoiceList } from './tts.js';
import { analyse } from './read.js';
import { buildStats } from './stats.js';
import { GLOSS_RU } from './verbs_ru.js';
import { VERB_EXAMPLES } from './verb_examples.js';
import { MADEIRA } from './madeira.js';
import { LEVELS as WORD_LEVELS } from './levels.js';
import { FORMS } from './forms.js';
import { BR_TO_PT } from './br_pt.js';
import { searchKeys } from './search_keys.js';
import { indexSearch, ruNorm, exampleRows, randomExampleIds } from './search_index.js';
import { isBrazilian } from './brazilian.js';
import { enFirst } from './en_first.js';

// True when one substitution, insertion, deletion or swap of neighbours turns
// a into b — the app's offline rule (offline_dict.dart _oneEditApart).
function oneEditApart(a, b) {
  if (a.length === b.length) {
    const diff = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && diff.push(i) > 2) return false;
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && long[i] === short[i]) i++;
  return long.slice(i + 1) === short.slice(i);
}

// The Madeiran senses of a word (1950 dictionary), or undefined so the field
// drops out of the answer.
const madeiraOf = (term) => {
  const k = String(term ?? '').replace(/^([oa]s? |um |uma )/i, '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  return MADEIRA[k];
};

// CEFR level of a word (A1-A2 / B1 / B2), when a course book lists it.
const levelOf = (term) => WORD_LEVELS[String(term ?? '').replace(/^([oa]s? |um |uma )/i, '').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()];
import { recordMistakes } from './mistakes.js';
import { courseMap, lessonById, lessonScene, checkGoal, completeLesson } from './course.js';
import { conjugate } from './conjugate.js';
import { VERBS, findVerb, fold } from './verbs.js';
import { unitProgress } from './progress.js';
import { START_LEVELS, applyLevel } from './level.js';
import { getBulletin } from './news.js';
import { publishCommands } from './commands.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-device-token',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS },
  });
// The same, under a name a handler can wrap without shadowing it.
const jsonResp = (data, status) => json(data, status);

// Public translate endpoint powers the website, so it needs a cheap abuse guard.
// Live-translate fires on typing pauses, so the cap is per-request, not per-phrase.
const PUBLIC_DAILY_CAP = 500;
// Speech has its own allowance (16.11.2026): it shared the 500 with
// translation and the coach, so people behind one carrier or café IP ran out
// of sound because others had translated. Edge-cached replays cost nothing
// and are not counted; this caps fresh syntheses only.
const TTS_DAILY_CAP = 1000;

async function underPublicCap(env, request, kind = '') {
  const ip = (kind ? kind + ':' : '') + (request.headers.get('cf-connecting-ip') ?? 'unknown');
  const cap = kind === 'tts' ? TTS_DAILY_CAP : PUBLIC_DAILY_CAP;
  const day = new Date().toISOString().slice(0, 10);
  try {
    const row = await env.DB.prepare(
      `INSERT INTO api_usage (day, ip, n) VALUES (?, ?, 1)
       ON CONFLICT(day, ip) DO UPDATE SET n = n + 1
       RETURNING n`
    ).bind(day, ip).first();
    return (row?.n ?? 0) <= cap;
  } catch {
    // The ledger that limits a free service must not be able to switch the
    // service off. When the database refuses — its own daily quota spent, an
    // outage, anything — the honest failure is to let people through: the cap
    // exists to stop abuse, not to stop translation.
    return true;
  }
}

/**
 * The lemma a Portuguese word form belongs to, or null.
 *
 * Verbs go through the conjugation engine backwards — every form of all 439
 * verbs is generated and compared, which is how "olhare" finds olhar. Nouns
 * and adjectives get the plural rules, which are pure orthography in
 * Portuguese: -ões/-ães/-ais/-is/-ns and the plain -s/-es.
 */
// Built once per isolate, not per request: 439 verbs × a dozen tenses is a
// lot of string work to redo on every dictionary miss.
let VERB_FORMS = null;
function verbForms() {
  if (VERB_FORMS) return VERB_FORMS;
  VERB_FORMS = new Map();
  for (const v of VERBS) {
    const inf = v.inf.replace(/-se$/, '');
    const c = conjugate(inf);
    if (!c) continue;
    for (const [tense, forms] of Object.entries(c)) {
      for (const f of [forms].flat()) {
        if (typeof f !== 'string' || !f) continue;
        const k = fold(f);
        // First verb wins: the frequency-ordered list puts the common one
        // first, so "for" resolves to ser/ir the way a learner expects.
        if (!VERB_FORMS.has(k)) VERB_FORMS.set(k, { word: inf, kind: 'verb', tense, gloss: v.gloss });
      }
    }
  }
  return VERB_FORMS;
}

// Which sentences read as Brazilian: src/brazilian.js, shared with the bot
// and the word pages.

/**
 * Lemmas a Portuguese word form might belong to, best guess first.
 *
 * Verbs come from the conjugation engine run backwards — that is how "olhare"
 * finds olhar. Nouns and adjectives get the plural rules, which in Portuguese
 * are pure orthography: -ões/-ães/-ais/-éis/-is/-ns and the plain -s/-es.
 */
function lemmaCandidates(folded, course) {
  if (course !== 'pt' || !folded || folded.includes(' ')) return [];
  const out = [];
  const verb = verbForms().get(folded);
  if (verb && verb.word !== folded) out.push(verb);

  const plural = (w) => ({ word: w, kind: 'plural' });
  if (folded.endsWith('oes')) out.push(plural(`${folded.slice(0, -3)}ao`));
  if (folded.endsWith('aes')) out.push(plural(`${folded.slice(0, -3)}ao`));
  if (folded.endsWith('ais')) out.push(plural(`${folded.slice(0, -3)}al`));
  if (folded.endsWith('eis')) out.push(plural(`${folded.slice(0, -3)}el`));
  if (folded.endsWith('ois')) out.push(plural(`${folded.slice(0, -3)}ol`));
  if (folded.endsWith('uis')) out.push(plural(`${folded.slice(0, -3)}ul`));
  if (folded.endsWith('is')) out.push(plural(`${folded.slice(0, -2)}il`));
  if (folded.endsWith('ns')) out.push(plural(`${folded.slice(0, -2)}m`));
  if (folded.endsWith('es')) out.push(plural(folded.slice(0, -2)));
  if (folded.endsWith('s')) out.push(plural(folded.slice(0, -1)));
  // Last resort, a typo guard: one letter too many turns olhar into "olhare",
  // and a dictionary that answers "nothing" to that is being pedantic.
  if (folded.length >= 5) out.push({ word: folded.slice(0, -1), kind: 'spelling' });
  return out.filter((c) => c.word.length >= 2 && c.word !== folded);
}

/** Resolves x-device-token to a user id, or null. */
async function authUser(env, request) {
  const token = request.headers.get('x-device-token');
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT user_id FROM devices WHERE token = ?`
  ).bind(token).first();
  return row?.user_id ?? null;
}

export async function handleApi(request, env, path) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

  // ---- public ----

  if (path === '/api/translate' && request.method === 'POST') {
    if (!env.GROQ_API_KEY) return json({ error: 'translator not configured' }, 503);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'invalid json' }, 400);
    }
    if (!String(body?.text ?? '').trim()) return json({ error: 'text is required' }, 400);
    // One word is asked again and again ("gato" is the page's own example):
    // its answer is kept at the edge for a week, free of the daily cap.
    const one = String(body.text).trim().normalize('NFC');
    const edge = one.length <= 40 && !/\s/.test(one) && typeof caches !== 'undefined' ? caches.default : null;
    const edgeKey = edge && new Request('https://papagaio.cache/translate/v1/' +
      [body.direction ?? '', body.ui ?? '', body.same === 'explain' ? 'x' : '', one].map((x) => encodeURIComponent(String(x))).join('/'));
    if (edge) {
      const hit = await edge.match(edgeKey).catch(() => null);
      if (hit) return json(await hit.json());
    }
    if (!(await underPublicCap(env, request))) return json({ error: 'daily limit reached' }, 429);
    try {
      const t = await translate(env, body.text, body.direction, body.ui, { same: body.same === 'explain' ? 'explain' : 'flip' });
      // Corrections land in the ledger — the recurring ones become cards.
      if (t.corrections?.length) {
        const who = await authUser(env, request).catch(() => null);
        if (who) await recordMistakes(env, who, t.corrections, 'translate').catch(() => {});
      }
      // Never an empty answer, and never one that corrects the writer.
      if (edge && t.translation?.trim() && !t.corrections?.length) {
        await edge.put(edgeKey, new Response(JSON.stringify(t), {
          headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=604800' },
        })).catch(() => {});
      }
      return json(t);
    } catch (e) {
      // Every failure a person actually hit, kept for fifteen minutes' worth
      // of alerting. A synthetic probe once a day cannot see an outage that
      // lasts an hour, which is how "it fails every time I translate" reached
      // us from a user rather than from the monitor.
      await env.DB.prepare(
        `INSERT INTO api_errors (at, path, why) VALUES (?1, '/api/translate', ?2)`
      ).bind(new Date().toISOString(), String(e.message ?? e).slice(0, 200)).run().catch(() => {});
      return json({ error: e.message }, 502);
    }
  }

  // Lists Google's voices for choosing GOOGLE_VOICES. Only in a local
  // `wrangler dev --var TTS_DEBUG:1` run; production never sets TTS_DEBUG.
  if (path === '/api/tts/voices' && env.TTS_DEBUG === '1') {
    const lang = new URL(request.url).searchParams.get('lang') || 'pt-PT';
    try {
      const voices = await googleVoiceList(lang);
      return json(voices.map((v) => ({ name: v.name, gender: v.ssmlGender })));
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  if (path === '/api/tts' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const text = String(body?.text ?? '').trim().slice(0, 300);
    if (!text) return json({ error: 'text is required' }, 400);
    const course = body?.course === 'en' ? 'en' : 'pt';
    // Both voices read Latin script only. Cyrillic or emoji alone came back
    // as nonsense or as an empty mp3 (cached for a week, so the button stayed
    // silent); a 422 lets the client fall back to the device voice.
    if (!/\p{Script=Latin}/u.test(text)) return json({ error: 'nothing to say in this voice' }, 422);

    // Same phrase → same audio; cache it at the edge for a week. Looked up
    // before the daily cap: a replay from the cache costs neither a D1 write
    // nor a synthesis.
    const cache = caches.default;
    const key = new Request(
      `https://papagaio.cache/tts/${course}/${encodeURIComponent(text)}`
    );
    const hit = await cache.match(key);
    if (hit) return hit;
    if (!(await underPublicCap(env, request, 'tts'))) return json({ error: 'daily limit reached' }, 429);

    try {
      const audio = await synthesize(text, course);
      const resp = new Response(audio, {
        headers: {
          'content-type': 'audio/mpeg',
          'cache-control': 'public, max-age=604800',
          ...CORS,
        },
      });
      await cache.put(key, resp.clone());
      return resp;
    } catch (e) {
      return json({ error: 'tts failed: ' + e.message }, 502);
    }
  }

  // The shared deck: the same rows for everybody, changing when content is
  // added rather than when someone opens the app. It was neither indexed nor
  // cached, and measured at 81,295 rows read to return 2,000 — sixty-one
  // syncs and a day's free allowance was gone. Two installs and a screenshot
  // run could do that between them, which is what took the coach and the
  // translator down with it this week.
  //
  // The index makes one sync cost the rows it actually returns. The cache
  // means most syncs cost nothing at all: the answer is per-datacentre and
  // holds for an hour, and /api/admin/recount is where content changes are
  // announced when they cannot wait.
  if (path === '/api/deck' && request.method === 'GET') {
    const url = new URL(request.url);
    const course = url.searchParams.get('course') ?? 'pt';
    const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '100', 10) || 100, 2000);
    const cache = caches.default;
    const key = new Request(`https://papagaio.cache/deck/v1/${course}/${limit}`);
    const hit = await cache.match(key);
    if (hit) return hit;
    const { results } = await env.DB.prepare(
      `SELECT id, course, term, trans, trans_ru, trans_pt, pos, gender, note, ex_t, ex_trans, tags, freq, audio, unit, entry
       FROM cards WHERE course = ? AND owner IS NULL AND pos IS NOT 'drill'
       ORDER BY freq LIMIT ?`
    ).bind(course, limit).all();
    const res = json({ course, count: results.length, cards: results });
    res.headers.set('cache-control', 'public, max-age=3600');
    await cache.put(key, res.clone());
    return res;
  }

  if (path.startsWith('/api/card/') && request.method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/card/'.length));
    const card = await env.DB.prepare(
      `SELECT * FROM cards WHERE id = ? AND owner IS NULL`
    ).bind(id).first();
    return card ? json(card) : json({ error: 'not found' }, 404);
  }

  // Reading mode. Public, but a device token turns it from a glossing tool into
  // a progress-aware reader: words you already know stop being highlighted.
  if (path === '/api/read' && request.method === 'POST') {
    if (!env.GROQ_API_KEY) return json({ error: 'reader not configured' }, 503);
    if (!(await underPublicCap(env, request))) return json({ error: 'daily limit reached' }, 429);
    const body = await request.json().catch(() => null);
    if (!body?.text?.trim()) return json({ error: 'text is required' }, 400);
    try {
      return json(await analyse(env, body.text, await authUser(env, request)));
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // Photo in, phrase out. One round trip does the reading and the translation,
  // which is why this is not on-device OCR.
  if (path === '/api/vision' && request.method === 'POST') {
    if (!env.GROQ_API_KEY) return json({ error: 'translator not configured' }, 503);
    if (!(await underPublicCap(env, request))) return json({ error: 'daily limit reached' }, 429);
    const body = await request.json().catch(() => null);
    const image = String(body?.image ?? '');
    if (!image) return json({ error: 'image is required' }, 400);
    try {
      const ui = ['en', 'pt', 'ru'].includes(body?.ui) ? body.ui : 'en';
      const out = await readAndTranslate(env, image, body?.direction, ui, {
        same: body?.same === 'explain' ? 'explain' : 'flip',
      });
      if (!out.source) return json({ error: 'no text found in that picture' }, 422);
      return json(out);
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // An account without Telegram. The bot is one way in, not the only one: the
  // app can create its own user and token, and everything except the chat
  // works the same. Ids are negative so they can never collide with a Telegram
  // user id, and chat_id < 0 is what keeps the cron push away from them.
  if (path === '/api/device' && request.method === 'POST') {
    if (!(await underPublicCap(env, request))) return json({ error: 'daily limit reached' }, 429);
    const body = await request.json().catch(() => ({}));
    const courses = body?.courses === 'en' || body?.courses === 'pt,en' ? body.courses : 'pt';

    // The next free negative id is taken inside the batch (one transaction),
    // not read first: two first visits in the same second used to read the
    // same MIN(id) and the second one failed with a 500.
    const token = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, chat_id, name, courses, created_at)
         SELECT m, m, 'app', ?1, ?2 FROM (SELECT min(coalesce(min(id), 0), 0) - 1 AS m FROM users WHERE id < 0)`
      ).bind(courses, now),
      env.DB.prepare(
        `INSERT INTO devices (token, user_id, label, created_at)
         SELECT ?1, MIN(id), 'app', ?2 FROM users WHERE id < 0`
      ).bind(token, now),
    ]);
    return json({ token, courses });
  }

  // The dictionary article, written on first request and kept forever, so a
  // word costs one model call in its whole life. Public like /api/translate —
  // the cap is what stops it being a free LLM endpoint for the internet.
  if (path.startsWith('/api/entry/') && request.method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/entry/'.length));
    const ui = new URL(request.url).searchParams.get('ui') === 'ru' ? 'ru' : 'en';
    const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?`).bind(id).first();
    if (!card) return json({ error: 'not found' }, 404);
    if (!card[ui === 'ru' ? 'entry_ru' : 'entry'] && !(await underPublicCap(env, request))) {
      return json({ error: 'daily limit reached' }, 429);
    }
    try {
      return json({ id, entry: await ensureEntry(env, card, ui) });
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // What Wikipedia has on the word, in both languages. Not every word has an
  // encyclopedia behind it — "levada" does, "obrigado" does not — so an empty
  // answer is a normal answer. Cached at the edge for a day: the summaries
  // barely move and this is somebody else's server.
  if (path.startsWith('/api/wiki/') && request.method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/wiki/'.length));
    const card = await env.DB.prepare(
      `SELECT term, trans, pos FROM cards WHERE id = ?`
    ).bind(id).first();
    if (!card) return json({ error: 'not found' }, 404);

    const cache = caches.default;
    // Version in the key: bumping it retires every cached answer at once.
    const key = new Request(`https://papagaio.cache/wiki/v4/${encodeURIComponent(id)}`);
    const hit = await cache.match(key);
    if (hit) return hit;

    try {
      const found = await lookupWiki(card.term, card.trans, card.pos);
      const resp = new Response(JSON.stringify({ id, ...found }), {
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=86400',
          ...CORS,
        },
      });
      await cache.put(key, resp.clone());
      return resp;
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // The product's headline numbers, computed from the data rather than typed
  // into pages that instantly go stale.
  //
  // They used to be thirteen COUNT(*)s over a 141k-row table and a 226k-row
  // one — about two million rows read PER CACHE MISS, and the edge cache is
  // per-datacentre, so a handful of visitors from a handful of cities emptied
  // a day's quota between them. Nothing here changes more than once a day, so
  // the counting moved off the request path entirely: the scan runs on demand
  // through /api/admin/recount and parks its answer in one row, and the
  // endpoint reads that row. Two million reads became one.
  if (path === '/api/counts' && request.method === 'GET') {
    const cache = caches.default;
    const key = new Request('https://papagaio.cache/counts/v4');
    const hit = await cache.match(key);
    if (hit) return hit;
    const saved = await env.DB.prepare(
      `SELECT v, at FROM stats WHERE k = 'counts'`
    ).first().catch(() => null);
    const body = saved?.v ? { ...JSON.parse(saved.v), at: saved.at } : { stale: true };
    const resp = new Response(JSON.stringify({ ...body, verbs: VERBS.length }), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=3600',
        ...CORS,
      },
    });
    await cache.put(key, resp.clone());
    return resp;
  }

  // The scan itself, on demand and behind the batch key: one deliberate two
  // million rows, not two million per visitor.
  if (path === '/api/admin/recount' && request.method === 'POST') {
    if (!env.BATCH_KEY || request.headers.get('x-batch-key') !== env.BATCH_KEY) {
      return json({ error: 'not found' }, 404);
    }
    const row = await env.DB.prepare(
      `SELECT
        (SELECT COUNT(*) FROM cards WHERE course='pt' AND owner IS NULL AND pos IS NOT 'drill') AS pt_cards,
        (SELECT COUNT(*) FROM cards WHERE course='pt' AND owner IS NULL AND pos='drill') AS pt_drills,
        (SELECT COUNT(*) FROM cards WHERE course='en' AND owner IS NULL) AS en_cards,
        (SELECT COUNT(*) FROM cards WHERE owner IS NULL AND tags LIKE '%"frase"%') AS frases,
        (SELECT COUNT(*) FROM cards WHERE owner IS NULL AND unit='fado') AS fado,
        (SELECT COUNT(*) FROM cards WHERE owner='lex') AS lexicon,
        -- The Lingvo shelf: how many entries each layer holds, shown right in
        -- the dictionary header so the shelf is visible, not folklore.
        (SELECT COUNT(*) FROM cards WHERE id LIKE 'lex:%' AND course='pt') AS lex_pt_en,
        (SELECT COUNT(*) FROM cards WHERE id LIKE 'lexpt:%') AS lex_pt_def,
        (SELECT COUNT(*) FROM cards WHERE owner='lex' AND course='pt' AND trans_ru IS NOT NULL) AS lex_pt_ru,
        (SELECT COUNT(*) FROM cards WHERE id LIKE 'lexen:%') AS lex_en,
        (SELECT COUNT(*) FROM cards WHERE owner='lex' AND course='en' AND trans_ru IS NOT NULL) AS lex_en_ru,
        (SELECT COUNT(*) FROM cards WHERE owner='lex' AND course='en' AND trans_pt IS NOT NULL) AS lex_en_pt,
        (SELECT COUNT(*) FROM examples) AS examples`
    ).first();
    await env.DB.prepare(
      `INSERT INTO stats (k, v, at) VALUES ('counts', ?1, datetime('now'))
         ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at`
    ).bind(JSON.stringify(row)).run();
    return json({ ok: true, counts: row });
  }

  // A dictionary that only answers for words it already teaches is a deck
  // browser. "gato" is not in the frequency deck and never will be at 400 words,
  // but a learner who types it deserves an answer, so unknown words are looked
  // up live and kept from then on.
  if (path === '/api/lookup' && request.method === 'GET') {
    const q = new URL(request.url).searchParams.get('q') ?? '';
    // A row tapped in the search results arrives by id: by name alone, "para"
    // opened the deck phrase "para a semana" and "house" opened a casa.
    const byId = new URL(request.url).searchParams.get('id');
    if (!q.trim() && !byId) return json({ error: 'q required' }, 400);
    const picked = byId
      ? await env.DB.prepare(`SELECT * FROM cards WHERE id = ?1 AND (owner IS NULL OR owner = 'lex')`).bind(byId).first()
      : null;
    if (byId && !picked && !q.trim()) return json({ error: 'not found' }, 404);

    // The deck first: its cards are hand-checked and carry audio. Matching runs
    // on the folded column, so cafe, café and cafe' are the same question.
    const fq = fold(q.trim());
    // A single word looked up by name is the common case, and it is an exact
    // match on the folded column — one indexed read. The five-pattern scan
    // below is for the rest, and it read the deck end to end for every
    // article; measured at two to three seconds on the Mac, which the
    // reader experienced as the dictionary not working.
    const exact = picked
      ? (picked.owner === null ? picked : null)
      : await env.DB.prepare(
        `SELECT * FROM cards WHERE owner IS NULL AND pos IS NOT 'drill'
           AND (fold = ?1 OR fold LIKE ?2)
         ORDER BY freq LIMIT 1`
      ).bind(fq, `${fq} %`).first();
    // Whole words beat prefixes: "cat" is gato (trans word "cat"), then only
    // catorze (prefix); and never estar via "loCATed". LIKE has no \b, so the
    // tiers are spelled out by hand.
    const hit = exact ?? (picked ? null : await env.DB.prepare(
      `SELECT * FROM cards WHERE owner IS NULL AND pos IS NOT 'drill'
         AND (fold LIKE ?2 OR fold LIKE ?3 OR fold LIKE ?4 OR fold LIKE ?5 OR fold LIKE ?6)
       ORDER BY CASE
           WHEN fold = ?1 OR fold LIKE ?2 THEN 0   -- the term itself
           WHEN fold LIKE ?3 OR fold LIKE ?4 THEN 1 -- exact word anywhere
           WHEN fold LIKE ?5 THEN 2                 -- term prefix
           ELSE 3 END,                              -- word-start anywhere
         freq LIMIT 1`
    ).bind(fq, `${fq} %`, `% ${fq} %`, `% ${fq}`, `${fq}%`, `% ${fq}%`).first());

    // Example sentences cost a scan of the whole examples table — no index
    // helps a word in the middle of a sentence. With ORDER BY length every
    // look-up read all ~90k rows: 45 look-ups on 11.10 read 4M rows and, with
    // the Russian search, emptied the day's allowance. Without the ORDER BY
    // the scan stops at the third match, which for a common word is within a
    // few hundred rows; a rare word (rank past 20,000, or none) seldom has a
    // Tatoeba line at all and is not scanned; and an answer is kept in the
    // edge cache for a month, so a word is scanned at most once per colo.
    const exampleLines = async (term, ui2, freq) => {
      if (!(freq > 0 && freq <= 20000)) return [];
      const pair = ui2 === 'ru' ? 'pt-ru' : 'pt-en';
      const w = fold(term.replace(/^([oa]s? |um |uma )/, ''));
      const key = new Request(`https://cache.papagaio/examples2/${pair}/${encodeURIComponent(w)}`);
      const cache = typeof caches !== 'undefined' ? caches.default : null;
      const kept = cache ? await cache.match(key).catch(() => null) : null;
      if (kept) return kept.json();
      // From the example index first: a few rows by rowid instead of a scan
      // that, for a word with no sentence, read the whole pair.
      const indexed = await exampleRows(env, pair, [w], 8).catch(() => []);
      const { results } = indexed ? { results: indexed } : await env.DB.prepare(
        `SELECT src, dst FROM examples WHERE pair = ?1
           AND (fold LIKE ?2 OR fold LIKE ?3 OR fold LIKE ?4)
         LIMIT 8`
      ).bind(pair, `${w} %`, `% ${w} %`, `% ${w}`).all().catch(() => ({ results: [] }));
      const lines = (results ?? [])
        .filter((r) => !isBrazilian(r.src))
        .slice(0, 3)
        .map((r) => ({ t: `${r.src} — ${r.dst}`, tag: 'Tatoeba CC-BY' }));
      if (cache) await cache.put(key, new Response(JSON.stringify(lines), {
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=2592000' },
      })).catch(() => {});
      return lines;
    };
    const uiLang = new URL(request.url).searchParams.get('ui') === 'ru' ? 'ru' : 'en';

    if (hit) {
      // No article yet is no reason to withhold examples: an empty shell
      // carries the Tatoeba lines just fine.
      const entry = (await ensureEntry(env, hit).catch(() => null))
        ?? { meanings: [], synonyms: [], collocations: [], grammar: '', conj: {} };
      entry.corpus = [...(entry.corpus ?? []), ...await exampleLines(hit.term, uiLang, hit.freq ?? 1)];
      return json({ source: 'deck', card: { ...hit, entry }, conj: conjugate(hit.term), examples: VERB_EXAMPLES[hit.term], madeira: madeiraOf(hit.term), level: levelOf(hit.term), forms: FORMS[String(hit.term).replace(/^([oa]s? |um |uma )/i, '')] });
    }

    // Then the lexicon: 18k Wiktionary headwords, human-written and free. A word
    // like "gato" costs nothing and answers instantly — the model is for the
    // tail this misses, not for the middle of the language.
    // The headword's own rows as one index range ("fq" up to "fq!"), the
    // same as the search's lemma step; ordered here, not by a full scan.
    const lexExact = picked?.owner === 'lex' ? picked : await env.DB.prepare(
      `SELECT * FROM cards INDEXED BY idx_cards_owner_fold
        WHERE owner = 'lex' AND fold >= ?1 AND fold < ?2
        ORDER BY CASE pos WHEN 'noun' THEN 0 WHEN 'verb' THEN 1 ELSE 2 END, freq LIMIT 1`
    ).bind(fq, `${fq}!`).first();
    const lex = lexExact ?? await env.DB.prepare(
      `SELECT * FROM cards WHERE owner = 'lex' AND (lower(term) = ?1 OR fold LIKE ?2 OR fold LIKE ?4 OR lower(trans_ru) LIKE ?3)
       ORDER BY CASE WHEN lower(term) = ?1 THEN 0 ELSE 1 END,
                CASE pos WHEN 'noun' THEN 0 WHEN 'verb' THEN 1 ELSE 2 END, freq LIMIT 1`
    ).bind(q.trim().toLowerCase(), `${fold(q.trim())} %`, `${q.trim().toLowerCase()}%`, `% ${fold(q.trim())}%`).first();

    if (lex) {
      const entry = lex.entry ? JSON.parse(lex.entry) : null;
      // The monolingual layer rides into the article: Portuguese definitions
      // after the English glosses, labelled so the client can flag them.
      if (lex.def_pt && entry && !entry.meanings?.some((m) => m.note === 'definição em português')) {
        for (const d of String(lex.def_pt).split('; ').slice(0, 4)) {
          entry.meanings.push({ trans: d, note: 'definição em português' });
        }
      }
      if (entry) entry.corpus = [...(entry.corpus ?? []), ...await exampleLines(lex.term, uiLang, lex.freq)];
      return json({ source: 'lexicon', card: { ...lex, entry }, conj: conjugate(lex.term), examples: VERB_EXAMPLES[lex.term], madeira: madeiraOf(lex.term), level: levelOf(lex.term), forms: FORMS[String(lex.term).replace(/^([oa]s? |um |uma )/i, '')] });
    }

    if (!(await underPublicCap(env, request))) return json({ error: 'daily limit reached' }, 429);
    try {
      const card = await lookupWord(env, q);
      if (!card) return json({ error: 'not found' }, 404);
      // The engine is the authority on forms — the model is not asked for them.
      const bare = card.term.replace(/^[oa]s? /, '');
      return json({ source: 'lookup', card, conj: conjugate(bare), examples: VERB_EXAMPLES[bare], madeira: madeiraOf(bare), level: levelOf(bare), forms: FORMS[String(bare).replace(/^([oa]s? |um |uma )/i, '')] });
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // Type-ahead over the lexicon. Cheap and public: it is one indexed LIKE over
  // rows we already have, no model involved.
  if (path === '/api/search' && request.method === 'GET') {
    const sp = new URL(request.url).searchParams;
    const course = sp.get('course') === 'en' ? 'en' : 'pt';
    const raw = (sp.get('q') ?? '').trim().toLowerCase();
    const s = fold(raw);
    // A Brazilian word gets the Portuguese one pinned above the answer, as in
    // the app ("ônibus" → autocarro).
    const inPt = course === 'pt' ? BR_TO_PT[s] : undefined;
    // Everyday phrases a resident types ("bus stop", «автобусная остановка»)
    // lead with the word Portugal uses, as in the app's pack; a set phrase has
    // no frequency of its own, so the ranking below let a Brazilian one-word
    // gloss win, and "tax number" found nothing.
    let keyed = [];
    const json = (body, status) => {
      if (keyed.length && body && Array.isArray(body.words)) {
        const ids = new Set(keyed.map((r) => r.id));
        body = { ...body, words: [...keyed, ...body.words.filter((r) => !ids.has(r.id))].slice(0, 25) };
      }
      return jsonResp(inPt && body && typeof body === 'object' ? { ...body, in_portugal: inPt } : body, status);
    };
    // Rows by id, in the order given (the index's ranking).
    const cardsById = async (list) => {
      if (!list.length) return [];
      const { results: got } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq, fold FROM cards WHERE id IN (${list.map((_, i) => `?${i + 1}`).join(',')})`
      ).bind(...list).all();
      const m = new Map((got ?? []).map((r) => [r.id, r]));
      return list.map((id) => m.get(id)).filter(Boolean);
    };
    const keyIds = course === 'pt' ? searchKeys().get(s) : undefined;
    if (keyIds?.length) {
      const { results } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq FROM cards WHERE id IN (${keyIds.map((_, i) => `?${i + 1}`).join(',')})`
      ).bind(...keyIds).all().catch(() => ({ results: [] }));
      keyed = keyIds.map((id) => (results ?? []).find((r) => r.id === id)).filter(Boolean);
    }
    // An English word leads with the Portuguese word it translates ("iron" →
    // ferro) — but only when no Portuguese headword is spelled like the query,
    // checked once the rows are in. Without it the prefix scan below answered
    // "iron" with ironia, irónico, ironicamente. scripts/build_en_first.py.
    const enIds = course === 'pt' && !keyed.length && !/[а-яё]/.test(raw) ? enFirst().get(s) : undefined;
    // A Portuguese headword spelled like the query keeps the lead unless it is
    // a rare loanword next to a common translation: "bus" (computing) and "go"
    // (the board game) are real rows, autocarro and ir are what was meant.
    const keyEnglish = async (rows) => {
      if (!enIds?.length) return;
      const same = rows.filter((r) => fold(r.term) === s);
      const { results } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq FROM cards WHERE id IN (${enIds.map((_, i) => `?${i + 1}`).join(',')})`
      ).bind(...enIds).all().catch(() => ({ results: [] }));
      const found = enIds.map((id) => (results ?? []).find((r) => r.id === id)).filter(Boolean);
      if (!found.length) return;
      const rank = (r) => (r.freq > 0 && r.freq < 900000 ? r.freq : 1e9);
      if (same.length && Math.min(...same.map(rank)) < Math.min(...found.map(rank)) * 10) return;
      keyed = found;
    };
    // Two letters is not a lookup, it is a keystroke on the way to one — and
    // for anything the fast path cannot answer it costs a full scan of the
    // lexicon. Three is where a query starts meaning something.
    // One letter is a keystroke — except "é", the most common verb form there is.
    if (s.length < 2 && !(course === 'pt' && verbForms().has(s))) return json({ q: raw, words: [] });
    // Russian input may arrive in any case form — «кошкой» resolves to its
    // lemma through the inflection table before the glosses are searched.
    let ruQ = raw;
    if (/[а-яё]/.test(raw)) {
      const hit = await env.DB.prepare(
        `SELECT lemma FROM ru_forms WHERE form = ?1`
      ).bind(raw).first().catch(() => null);
      if (hit?.lemma) ruQ = hit.lemma.toLowerCase();
    }
    // A form the table does not know («сдачу») gets a few cheap guesses at
    // its dictionary form, searched alongside it: the index answers only
    // whole words, so «сдачу» alone found nothing at all.
    const ruGuesses = [];
    if (/[а-яё]/.test(raw) && ruQ === raw && !raw.includes(' ') && raw.length >= 4) {
      const swap = [['ами', 'а'], ['ями', 'я'], ['ой', 'а'], ['ей', 'я'], ['ом', ''], ['ем', 'е'],
        ['ах', 'а'], ['ях', 'я'], ['ов', ''], ['у', 'а'], ['ю', 'я'], ['ы', 'а'], ['и', 'а'],
        ['и', 'я'], ['и', 'ь'], ['е', 'а'], ['е', 'о'], ['а', '']];
      for (const [end, to] of swap) {
        if (raw.endsWith(end) && raw.length - end.length >= 3) ruGuesses.push(raw.slice(0, -end.length) + to);
      }
    }
    // The index has to do the work, and it takes some coaxing. The wide query
    // below ORs a prefix pattern against two substring patterns and a function
    // over trans_ru; one unindexable branch is enough for SQLite to give up and
    // read the whole lexicon — 67,179 rows per keystroke, measured, which is
    // what emptied the daily quota twice this week. Even a plain range on fold
    // fell back to a full scan, because ORDER BY freq pulled the planner onto
    // idx_cards_course_freq instead.
    //
    // So the common case — a Latin word typed from its beginning — runs first
    // as a pure range scan on idx_cards_fold, with the ranking done here rather
    // than by the planner. Anything else (Russian input, a word looked for in
    // the middle of a phrase) falls through to the wide query below, which is
    // now rare enough to afford.
    // A conjugated form leads with its verb even when the spelling exists as a
    // headword of its own: "fui" was only Brazilian slang for "bye!", "foi"
    // was "done!", "tinha" was ringworm — real rows, so the lemma resolver
    // below never ran, and the learner took the homonym for the meaning.
    const withVerb = async (rows) => {
      const v = course === 'pt' && !s.includes(' ') ? verbForms().get(s) : null;
      if (!v || v.word === s) return { q: s, words: rows };
      const f = fold(v.word);
      // fold holds the term AND its gloss ("ir to go; …"), so the headword is
      // a range on "ir " — an index scan — narrowed here to the bare word;
      // "ir à bolina" and the other phrases share the prefix and drop out.
      const { results: near } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq
           FROM cards INDEXED BY idx_cards_fold
          WHERE fold >= ?1 AND fold < ?2 AND owner = 'lex' AND course = ?3
          LIMIT 200`
      ).bind(`${f} `, `${f}!`, course).all().catch(() => ({ results: [] }));
      const lemma = (near ?? []).filter((r) => fold(r.term) === f)
        .sort((a, b) => (a.pos === 'verb' ? 0 : 1) - (b.pos === 'verb' ? 0 : 1) || (a.freq ?? 1e9) - (b.freq ?? 1e9))
        .slice(0, 3);
      if (!lemma?.length) return { q: s, words: rows };
      // But "para" is the preposition before it is parar, and "casa" is a house
      // before it is casar. The verb leads when the spelling's own rows are a
      // letter name or an interjection, or when the verb is at least about as
      // common as they are; otherwise it comes straight after them, and the
      // page says either way that the form belongs to it.
      const seen = new Set(lemma.map((r) => r.id));
      const rest = rows.filter((r) => !seen.has(r.id));
      // The accent decides whose row is "the spelling's own": "é" is not the
      // conjunction "e", whatever the folded form says.
      const exactRaw = rest.filter((r) => r.term.toLowerCase() === raw);
      const own = exactRaw.length ? exactRaw : rest.filter((r) => fold(r.term) === s);
      const FUNCTION = /^(prep|conj|pron|adv|art|det|num|contraction)/;
      // A row with no translation (lexpt:, a Portuguese definition only) or a
      // letter's name — in either language, "nome de letras do alfabeto
      // árabe" is how há met learners — never outranks the verb.
      const minor = (r) => r.pos === 'interj' || String(r.id ?? '').startsWith('lexpt:')
        || /^(the |an? )?(arabic |greek |hebrew )?letter\b/i.test(r.trans ?? '')
        || /\bletras? d[oa] alfabeto\b|^nome d[ae] letra/i.test(r.trans ?? '');
      const best = Math.min(...own.map((r) => r.freq ?? 1e9));
      const lead = !own.length
        || own.every(minor)
        || (!own.some((r) => FUNCTION.test(r.pos ?? '')) && (lemma[0].freq ?? 1e9) <= best * 4);
      const words = lead ? [...lemma, ...rest] : [...own, ...lemma, ...rest.filter((r) => !own.includes(r))];
      return { q: s, words: words.slice(0, 25), from_form: { form: s, ...v, lead } };
    };
    if (!/[а-яё]/.test(raw)) {
      const last = s.charCodeAt(s.length - 1);
      const upper = s.slice(0, -1) + String.fromCharCode(last + 1);
      const fast = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq
           FROM cards INDEXED BY idx_cards_fold
          WHERE fold >= ?1 AND fold < ?2 AND owner = 'lex' AND course = ?3
          LIMIT 200`
      ).bind(s, upper, course).all().catch(() => ({ results: null }));
      const rows = fast.results ?? [];
      if (rows.length) {
        const tier = (r) => {
          const f = fold(r.term);
          // The word before its abbreviation: "casa" ahead of CASA, "se" ahead of SE.
          if (f === s) return r.term === r.term.toLowerCase() ? 0 : 0.5;
          return f.startsWith(`${s} `) ? 1 : 2;
        };
        rows.sort((a, b) => tier(a) - tier(b) || (a.freq ?? 1e9) - (b.freq ?? 1e9));
        await keyEnglish(rows);
        return json(await withVerb(rows.slice(0, 25)));
      }
    }

    // Everything below is the wide query: 67,179 rows, no index able to help,
    // and the reason a day's allowance disappears while somebody looks up a
    // handful of words. It runs only when it has a chance of being useful.
    //
    // Under three characters it does not: two letters match half the lexicon
    // by substring, and the reader is still typing. The apps answer from the
    // pack they ship with, so what arrives here is the tail — worth a scan,
    // but only once the query is a word.
    await keyEnglish([]);
    if (s.length < 3) return json({ q: s, words: [] });

    // The wide query reads ~140k rows; the same query answered once is kept in
    // the edge cache for a month (the lexicon changes by release, not by hour).
    // Versioned: a change to the ranking must not wait a month behind answers
    // cached before it (v2, 03.12.2026: Russian first sense, case-form guesses).
    const wideKey = new Request(`https://cache.papagaio/search2/${course}/${encodeURIComponent(raw)}`);
    const edge = typeof caches !== 'undefined' ? caches.default : null;
    const keptWide = edge ? await edge.match(wideKey).catch(() => null) : null;
    if (keptWide) return json(await keptWide.json());
    let indexFailed = false;
    const answer = async (body) => {
      if (edge && !indexFailed) await edge.put(wideKey, new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=2592000' },
      })).catch(() => {});
      return json(body);
    };

    // Matching happens on the accent-blind words of the card: "cao" must find
    // "cão", and the stored Russian keeps its stress marks (ко́шка), dropped
    // at compare time. The token index shipped with the Worker (src/search_index.js) answers
    // with the matching card ids, so D1 reads ~25 rows by primary key instead
    // of scanning the lexicon (67–112k rows a query, which emptied the free
    // daily allowance on 15.11.2026). Without the index bound (no [assets])
    // the old scan runs.
    let results;
    const cyr = /[а-яё]/.test(raw);
    // A phrase is matched word by word (src/search_index.js), so its rows are
    // checked for the whole phrase here; extra candidates cover the ones the
    // check drops. A failed index read is logged and its answer not cached:
    // an empty result kept for a month would hide the word long after.
    const phrase = (cyr ? ruQ : s).includes(' ');
    const ids = await indexSearch(env, course, cyr ? [s, ruNorm(raw), ruNorm(ruQ), ...ruGuesses.slice(0, 3).map(ruNorm)] : [s], phrase ? 75 : 25)
      .catch((e) => { console.error('search index', e?.message ?? e); indexFailed = true; return []; });
    if (ids) {
      results = await cardsById(ids);
      if (phrase) {
        const words = (x) => ` ${String(x ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
        const has = (hay, needle) => words(hay).includes(words(needle));
        results = results.filter((r) => has(r.fold, s)
          || has(ruNorm(r.trans_ru), ruNorm(ruQ)) || has(ruNorm(r.trans_ru), ruNorm(raw))).slice(0, 25);
      }
      // fold is for the check above, not for the app.
      results = results.map(({ fold: _f, ...r }) => r);
      // A Russian word as the FIRST sense of a row outranks it as a later
      // one, whatever the frequency: «сдача» is troco («сдача; мелочь…»)
      // before entrega («передача, доставка; …; сдача, капитуляция»).
      if (cyr && !phrase) {
        const keys = [ruNorm(ruQ), ruNorm(raw), ...ruGuesses.map(ruNorm)].filter(Boolean);
        const first = (r) => {
          const lead = ruNorm(String(r.trans_ru ?? '').split(';')[0]);
          return lead.split(',').some((a) => keys.some((k) => {
            const t = a.trim();
            return t === k || t.startsWith(`${k} `) || t.startsWith(`${k}(`);
          })) ? 0 : 1;
        };
        results = results.map((r, i) => [first(r), i, r]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]);
      }
    } else {
      ({ results } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq FROM cards
         WHERE owner = 'lex' AND course = ?7 AND (fold LIKE ?1 OR fold LIKE ?2 OR fold LIKE ?5
           OR replace(lower(trans_ru), '́', '') LIKE ?4
           OR replace(lower(trans_ru), '́', '') LIKE ?8)
         ORDER BY CASE WHEN fold = ?3 OR fold LIKE ?6 THEN 0
                       WHEN fold LIKE ?2 THEN 1
                       WHEN fold LIKE ?1 THEN 2 ELSE 3 END, freq
         LIMIT 25`
      ).bind(`${s}%`, `% ${s} %`, s, `%${raw}%`, `% ${s}%`, `${s} %`, course, `%${ruQ}%`).all());
    }

    // A headword is a lemma; the reader met a FORM. "gatos" used to answer
    // with gato-pingado and gatonet — real rows, so the old empty-results
    // gate never fired — while gato itself was one plural rule away. Resolve
    // the form whenever nothing matched the spelling EXACTLY, and let the
    // lemma lead; the substring neighbours keep their place underneath.
    const exact = (results ?? []).some((r) => {
      const f = fold(r.term);
      return f === s || f.startsWith(`${s} `);
    });
    if (exact) return answer(await withVerb(results));

    for (const lemma of lemmaCandidates(s, course)) {
      const f = fold(lemma.word);
      // The headword and its phrases ("f", "f …") as one range on
      // (owner, fold): "f" up to "f!" holds exactly those, since a space sorts
      // just below "!". The LIKE form read the whole lexicon every time:
      // 1.8M rows in 16 runs on 15.11.2026.
      const { results: near } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq
           FROM cards INDEXED BY idx_cards_owner_fold
          WHERE owner = 'lex' AND fold >= ?1 AND fold < ?2 AND course = ?3
          LIMIT 400`
      ).bind(f, `${f}!`, course).all();
      const byLemma = (near ?? []).sort((a, b) => (a.freq ?? 1e9) - (b.freq ?? 1e9)).slice(0, 25);
      if (byLemma?.length) {
        const seen = new Set(byLemma.map((r) => r.id));
        const rest = (results ?? []).filter((r) => !seen.has(r.id));
        return answer({
          q: s,
          words: [...byLemma, ...rest].slice(0, 25),
          // The reader's own spelling and the headword as written: "cães is the
          // plural of cão", never the folded "caes … cao".
          from_form: { ...lemma, form: raw, word: (byLemma.find((r) => fold(r.term) === f) ?? {}).term ?? lemma.word },
        });
      }
    }
    // One letter off, with nothing found: "comboyo" is comboio. Same rule as
    // the app's offline search — the headwords one substitution, insertion,
    // deletion or neighbour swap away, commonest first — over the headwords
    // that share the first three letters (one index range, read once: the
    // answer is edge-cached with the rest).
    if (!(results ?? []).length && /^[a-zà-ü]{4,}$/.test(s)) {
      const p3 = s.slice(0, 3);
      const { results: pool } = await env.DB.prepare(
        `SELECT id, term, trans, trans_ru, trans_pt, pos, gender, freq
           FROM cards INDEXED BY idx_cards_fold
          WHERE fold >= ?1 AND fold < ?2 AND owner = 'lex' AND course = ?3
          LIMIT 3000`
      ).bind(p3, p3.slice(0, 2) + String.fromCharCode(p3.charCodeAt(2) + 1), course).all()
        .catch(() => ({ results: [] }));
      const near = (pool ?? []).filter((r) => {
        const f = fold(r.term);
        return !f.includes(' ') && Math.abs(f.length - s.length) <= 1 && f !== s && oneEditApart(f, s);
      }).sort((a, b) => (a.freq ?? 1e9) - (b.freq ?? 1e9)).slice(0, 3);
      if (near.length) {
        return answer({ q: s, words: near, from_form: { form: s, word: near[0].term, kind: 'spelling' } });
      }
    }
    return answer({ q: s, words: results ?? [] });
  }

  // Real sentences containing a word, with their translation — Tatoeba pairs.
  // The dictionary's examples block: what the word looks like in the wild.
  if (path === '/api/examples' && request.method === 'GET') {
    const sp = new URL(request.url).searchParams;
    const raw = (sp.get('q') ?? '').trim();
    const w = fold(raw);
    const pair = ['pt-ru', 'pt-en', 'en-ru'].includes(sp.get('pair')) ? sp.get('pair') : 'pt-en';
    if (w.length < 2) return json({ examples: [] });

    // A dictionary headword is a lemma; sentences hold its forms. Verbs expand
    // through the conjugation engine (falar → falou, falámos…); everything
    // else gets the plural spellings. Searching all of them is what lets
    // "gato" surface a sentence about gatos.
    const forms = new Set([w]);
    const verb = findVerb(raw);
    if (verb && !pair.startsWith('en')) {
      for (const t of Object.values(conjugate(verb.inf))) {
        for (const f of [t].flat()) if (typeof f === 'string') forms.add(fold(f));
      }
    } else if (FORMS[raw.toLowerCase()]?.pl) {
      // A known plural beats the spelling rules: the generic -ãos turned cão
      // into "caos" and the examples were about chaos.
      forms.add(fold(FORMS[raw.toLowerCase()].pl));
    } else {
      if (w.endsWith('ao')) { forms.add(`${w.slice(0, -2)}oes`); forms.add(`${w.slice(0, -2)}aes`); forms.add(`${w}s`); }
      else if (w.endsWith('m')) forms.add(`${w.slice(0, -1)}ns`);
      else if (w.endsWith('l')) forms.add(`${w.slice(0, -1)}is`);
      else if (/[rzs]$/.test(w)) forms.add(`${w}es`);
      else forms.add(`${w}s`);
      if (w.endsWith('s')) forms.add(w.slice(0, -1));
    }

    const list = [...forms].slice(0, 60);
    const limit = Math.min(parseInt(sp.get('limit') ?? '4', 10) || 4, 20);
    const ptSide = pair.startsWith('pt');
    // The word index shipped with the Worker names the sentences (src/search_index.js), already
    // in the old order: direct pairs before pivoted ones, shorter first. D1
    // then reads those few rows by rowid instead of instr() over the pair.
    // A phrase ("bom dia") is found word by word, so its rows are checked for
    // the words in order here; extra candidates make up for the ones dropped.
    let results = await exampleRows(env, pair, list, limit)
      .catch((e) => { console.error('examples index', e?.message ?? e); return []; });
    if (!results) {
      const cond = list.map((_, i) => `instr(' '||fold||' ', ?${i + 2}) > 0`).join(' OR ');
      // Direct pairs outrank pivoted ones (via='en'): human beats chained.
      ({ results } = await env.DB.prepare(
        `SELECT src, dst, via FROM examples WHERE pair = ?1 AND (${cond})
         ORDER BY via IS NOT NULL, length(src)
         LIMIT ${limit * 2}`
      ).bind(pair, ...list.map((f) => ` ${f} `)).all());
    }
    return json({ examples: (results ?? []).filter((r) => !ptSide || !isBrazilian(r.src)).slice(0, limit) });
  }

  // Offline dictionary packs, served from our own hostname. GitHub releases
  // are still where they live — free, versioned, no storage bill — but the
  // app must never hold a URL with a personal account in it, so the download
  // goes through here and the origin stays behind the Worker.
  // Same idea for the app downloads the website offers: the APK and the
  // desktop zips live on releases too, and their URLs were the other place a
  // visitor could read the account name straight off a button.
  if (path.startsWith('/dl/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const name = path.slice('/dl/'.length);
    const RELEASES = {
      // The stable name: whatever version is live in the stores.
      'PapaGaio.apk': 'android-v1.1.8',
      'PapaGaio-mac.dmg': 'mac-v1.1.9',
      'PapaGaio-1.0.0.apk': 'android-v1.0.0',
      'PapaGaio-mac-1.0.0.zip': 'mac-v1.0.0',
      'PapaGaio-windows-1.0.0.zip': 'windows-v1.0.0',
    };
    const tag = RELEASES[name];
    if (!tag) return json({ error: 'not found' }, 404);
    // Streamed, not cached: these are tens of megabytes and a download is a
    // once-per-version event, so the edge would hold them for nothing.
    // Range rides through: a 56 MB APK over hotel wifi has to be resumable,
    // and swallowing the header would turn every hiccup into a fresh start.
    const range = request.headers.get('range');
    const upstream = await fetch(
      // NOT a public URL — this is the storage behind the proxy, and the
      // whole point is that visitors never see it. A blanket domain rewrite
      // once turned it into azenha.ai and the Worker started fetching from
      // itself: every download 502'd. Leave the host alone.
      `https://github.com/Azenhaai/papagaio/releases/download/${tag}/${name}`,
      { method: request.method, redirect: 'follow', headers: range ? { range } : {} });
    if (!upstream.ok && upstream.status !== 206) {
      return json({ error: 'download unavailable' }, 502);
    }
    const headers = new Headers(CORS);
    headers.set('content-type', 'application/octet-stream');
    headers.set('content-disposition', `attachment; filename="${name}"`);
    headers.set('accept-ranges', 'bytes');
    for (const h of ['content-length', 'content-range']) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  if (path.startsWith('/packs/') && request.method === 'GET') {
    const name = path.slice('/packs/'.length);
    if (!/^[a-z_]+\.json\.gz$|^manifest\.json$/.test(name)) {
      return json({ error: 'not found' }, 404);
    }
    const cache = caches.default;
    const key = new Request(`https://papagaio.cache/packs/v2/${name}`);
    const hit = await cache.match(key);
    if (hit) return hit;

    const origin =
      // Same rule as /dl/: origin, not a link. Do not rewrite the host.
      `https://github.com/Azenhaai/papagaio/releases/download/packs-v2/${name}`;
    const upstream = await fetch(origin, { redirect: 'follow' });
    if (!upstream.ok) return json({ error: 'pack unavailable' }, 502);
    const resp = new Response(upstream.body, {
      headers: {
        'content-type': name.endsWith('.gz') ? 'application/gzip' : 'application/json',
        // A pack changes when we rebuild it; a day at the edge is plenty and
        // keeps a fresh install off GitHub's rate limits.
        'cache-control': 'public, max-age=86400',
        ...CORS,
      },
    });
    await cache.put(key, resp.clone());
    return resp;
  }

  // An endless stream of real sentences for the cloze grinder — the
  // Clozemaster idea on our own corpus: 90k pt-en pairs, free forever.
  if (path === '/api/examples/random' && request.method === 'GET') {
    const sp = new URL(request.url).searchParams;
    const pair = ['pt-ru', 'pt-en', 'en-ru'].includes(sp.get('pair')) ? sp.get('pair') : 'pt-en';
    const want = Math.min(parseInt(sp.get('limit') ?? '20', 10) || 20, 50);
    // ORDER BY RANDOM() has to read and score every row in the pair before it
    // can pick twenty — ninety thousand rows to hand back a sentence. Instead
    // we drop into the table at a random rowid and walk forward until we have
    // enough. Rows are not evenly spread across pairs, so a landing near the
    // end can come up short; one wrap around from the start covers that.
    // Better still, the example index shipped with the Worker already lists
    // every sentence with its length: random rowids come from there and D1
    // reads only the rows handed back. The walk below is the fallback for a
    // Worker without the index (local dev).
    // Twice the count is drawn so Brazilian sentences can be dropped for the
    // Portuguese pairs, as /api/examples does.
    const picked = await randomExampleIds(env, pair, want * 2)
      .catch((e) => { console.error('random examples index', e?.message ?? e); return null; });
    if (picked?.length) {
      const { results } = await env.DB.prepare(
        `SELECT src, dst FROM examples WHERE rowid IN (${picked.map((_, i) => `?${i + 1}`).join(',')})`
      ).bind(...picked).all();
      const ok = (results ?? []).filter((r) => !pair.startsWith('pt') || !isBrazilian(r.src));
      return json({ examples: ok.slice(0, want) });
    }
    const span = await env.DB.prepare(`SELECT MAX(rowid) AS hi FROM examples`).first();
    const from = Math.floor(Math.random() * Math.max(1, span?.hi ?? 1));
    const draw = (start, limit) => env.DB.prepare(
      `SELECT src, dst FROM examples
        WHERE rowid >= ?3 AND pair = ?1 AND via IS NULL
          AND length(src) BETWEEN 15 AND 70
        LIMIT ?2`
    ).bind(pair, limit, start).all();
    let { results } = await draw(from, want);
    if ((results?.length ?? 0) < want) {
      const more = await draw(0, want - (results?.length ?? 0));
      results = [...(results ?? []), ...(more.results ?? [])];
    }
    return json({ examples: results });
  }

  // Which models the key can actually reach. Behind the batch key: it is a
  // debugging tool, and this outage — a retired model taking five features
  // down — is exactly the question it answers in one request.
  if (path === '/api/models' && request.method === 'GET') {
    if (!env.BATCH_KEY || request.headers.get('x-batch-key') !== env.BATCH_KEY) {
      return json({ error: 'not found' }, 404);
    }
    return json({ models: await availableModels(env, { fresh: true }) });
  }

  // How much budget is actually left, per model. The nightly batch only ever
  // sees "429", which cannot tell a spent day from a busy minute — and the two
  // call for opposite fixes: a bigger ceiling, or slower pacing. Behind the
  // batch key like /api/models: it is an instrument, not a feature.
  if (path === '/api/limits' && request.method === 'GET') {
    if (!env.BATCH_KEY || request.headers.get('x-batch-key') !== env.BATCH_KEY) {
      return json({ error: 'not found' }, 404);
    }
    if (!env.GROQ_API_KEY) return json({ error: 'not configured' }, 503);
    const [small, big] = await Promise.all([
      rateLimits(env, { small: true }),
      rateLimits(env),
    ]);
    return json({ small, big });
  }

  // Batch glossing: a list of terms in, one-line translations out. Powers the
  // hidden translation layers of the English deck (EN→PT for everyone,
  // EN→RU for the Russian mode). Public-capped like every model endpoint.
  if (path === '/api/gloss' && request.method === 'POST') {
    // Our own batch jobs authenticate past the public cap; the street stays capped.
    const isBatch = env.BATCH_KEY && request.headers.get('x-batch-key') === env.BATCH_KEY;
    if (!env.GROQ_API_KEY && !(isBatch && env.AI)) return json({ error: 'not configured' }, 503);
    if (!isBatch && !(await underPublicCap(env, request))) return json({ error: 'daily limit reached' }, 429);
    const body = await request.json().catch(() => null);
    // Entries may be plain strings or {t, pos, sense}. A bare homograph makes the
    // model merge every meaning into one line, which the caller then writes to
    // each sense's own row — "que [conj]" and "que [pron]" ended up identical.
    const terms = (Array.isArray(body?.terms) ? body.terms.slice(0, 25) : []).map((e) =>
      e && typeof e === 'object'
        ? { t: String(e.t ?? e.term ?? ''), pos: String(e.pos ?? ''), sense: String(e.sense ?? '').slice(0, 120) }
        : { t: String(e), pos: '', sense: '' });
    const to = body?.to === 'ru' ? 'Russian' : 'European Portuguese (pt-PT, never Brazilian)';
    const from = body?.from === 'pt' ? 'European Portuguese' : 'English';
    if (!terms.length || terms.some((x) => !x.t)) return json({ error: 'terms required' }, 400);
    // rich mode: a Multitran-style row instead of a one-worder — equivalents
    // separated by «;», each with an optional bracketed domain/style hint.
    // define mode: a monolingual dictionary definition rather than a translation.
    // Matches the shape of the definitions already in the table — lowercase, no
    // article, no repetition of the headword, no closing period.
    const task = body?.define
      ? `Write a dictionary definition of each ${from} term in ${to}.`
      : `Translate each ${from} term into ${to}.`;
    const style = body?.define
      ? `One definition of 3-12 words, in ${to}, starting lowercase, with no ` +
        `article, no closing period, and without repeating the term itself. ` +
        `The commonest words here are grammatical — articles, pronouns, ` +
        `prepositions, conjunctions, determiners. Describe what such a word ` +
        `DOES in a sentence ("liga duas oracoes coordenadas"); never answer ` +
        `with an example phrase using it.`
      : body?.rich
      ? `2-4 equivalents separated by "; ", each optionally followed by a short ` +
        `bracketed hint in ${to} marking domain, style or nuance — like ` +
        `"кот (самец); кошка (о животном)". No other explanations.`
      : `Short dictionary glosses, 1-4 words, no explanations.`;
    // Batch jobs run on the SMALL model as primary: one-word glosses don't
    // need 70b, and Groq budgets are per-model — so overnight batches and
    // daytime users stop competing for the same tokens entirely.
    // Only worth explaining the notation when some row actually carries it.
    const tagged = terms.some((x) => x.pos || x.sense);
    const senseRule = tagged
      ? `An entry may carry a part of speech in [brackets] and its English sense after "\u2014". ` +
        `When present, translate ONLY that sense; never fold the word's other meanings into the line. ` +
        `Output the ${to} text alone \u2014 never echo the term, its bracketed tag or the English sense. `
      : '';
    const glossMessages = [
      { role: 'system', content:
        `${task} ${senseRule}${style} ` +
        (body?.keyed
          ? `Answer strictly as JSON: {"glosses": [{"t": "<the term, copied exactly>", "g": "<your answer>"}, ...]} ` +
            `with one object per term, in the same order.`
          : `Answer strictly as JSON: {"glosses": ["...", ...]} in the same order.`) },
      { role: 'user', content: terms.map((x, i) =>
        `${i + 1}. ${x.t}${x.pos ? ` [${x.pos}]` : ''}${x.sense ? ` \u2014 ${x.sense}` : ''}`).join('\n') },
    ];
    let raw;
    try {
      if (isBatch && body?.via === 'cf') {
        // The second lane: Workers AI, whose quota is its own — a batch queue
        // routed here adds to the night's throughput instead of dividing it.
        // Batch-only: the public cap is tuned for one provider's budget.
        ({ text: raw } = await chatCF(env, glossMessages));
        // Workers AI has no JSON response mode; models often wrap the object
        // in prose or a code fence, so cut the object out before parsing.
        const start = raw.indexOf('{');
        const end = raw.lastIndexOf('}');
        if (start >= 0 && end > start) raw = raw.slice(start, end + 1);
      } else {
        raw = await chat(env, glossMessages,
          { json: true, noFallback: true, ...(isBatch ? { small: true } : {}) });
      }
    } catch (e) {
      return json({ error: String(e.message ?? e).slice(0, 140) }, 429);
    }
    try {
      const out = JSON.parse(raw);
      // keyed mode hands back the term alongside each answer so the caller can
      // prove the two still line up. A batch of six can come back six long with
      // the last two describing the previous word — the length matched, the
      // meanings did not, and the wrong rows got written.
      if (body?.keyed) {
        const g = (out.glosses ?? []).slice(0, terms.length).map((x) => (x && typeof x === 'object'
          ? { t: String(x.t ?? ''), g: String(x.g ?? '') }
          : { t: '', g: String(x ?? '') }));
        return json({ glosses: g });
      }
      return json({ glosses: (out.glosses ?? []).map(String).slice(0, terms.length) });
    } catch {
      // Batch callers get a peek at what the model actually said: "bad model
      // output" alone cannot distinguish a prose-wrapped answer from garbage,
      // and the difference decides whether the parser or the prompt is at
      // fault. The street sees only the plain error, as before.
      return json({ error: 'bad model output', ...(isBatch ? { raw: String(raw).slice(0, 300) } : {}) }, 502);
    }
  }

  // Every verb conjugates, whether or not the deck teaches it — by rule, and by
  // table where the rules break.
  if (path === '/api/conjugate' && request.method === 'GET') {
    const p = new URL(request.url).searchParams;
    if (p.get('list') !== null) {
      return json({ count: VERBS.length, verbs: VERBS.map((v) => ({ ...v, gloss_ru: GLOSS_RU[v.inf] ?? null })) });
    }

    // Reverse lookup: "era" → ser (Imperfeito, eu / ele-ela). What every real
    // dictionary does, because the form is what you actually meet in the wild.
    const form = p.get('form');
    if (form) {
      const q = fold(form).trim();
      const matches = [];
      outer: for (const v of VERBS) {
        const c = conjugate(v.inf.replace(/-se$/, ''));
        if (!c) continue;
        for (const [tense, forms] of Object.entries(c)) {
          if (!Array.isArray(forms)) {
            if (fold(String(forms)) === q) matches.push({ verb: v.inf, gloss: v.gloss, tense, person: -1 });
            continue;
          }
          forms.forEach((f, i) => {
            if (f && fold(f) === q) matches.push({ verb: v.inf, gloss: v.gloss, tense, person: i });
          });
        }
        if (matches.length >= 24) break outer;
      }
      return json({ form, matches });
    }
    const v = p.get('v') ?? '';
    const known = findVerb(v);
    const inf = (known?.inf ?? v).replace(/-se$/, '').trim().toLowerCase();
    const forms = conjugate(inf);
    if (!forms) return json({ error: 'not a verb' }, 404);
    const name = known?.inf ?? inf;
    return json({
      verb: name, gloss: known?.gloss ?? '', gloss_ru: GLOSS_RU[name] ?? null, conj: forms,
      examples: VERB_EXAMPLES[name] ?? VERB_EXAMPLES[inf] ?? null,
    });
  }

  if (path === '/api/coach/scenarios' && request.method === 'GET') {
    const course = new URL(request.url).searchParams.get('course') ?? 'pt';
    return json({
      course,
      scenarios: scenarioList(course),
      levels: Object.entries(LEVELS).map(([key, l]) => ({ key, label: l.label })),
    });
  }

  // Republish the bot's command menu. Telegram caches it per client and we
  // publish it on /start and once a night, so a command added at noon was
  // invisible all afternoon to everyone who had already started the bot.
  if (path === '/api/admin/commands' && request.method === 'POST') {
    if (!env.BATCH_KEY || request.headers.get('x-batch-key') !== env.BATCH_KEY) {
      return json({ error: 'not found' }, 404);
    }
    await publishCommands(env);
    return json({ ok: true });
  }

  // Today's bulletin. Public on purpose — a reason to open the app should not
  // be behind a pairing step — but capped like every other public model call.
  if (path === '/api/news' && request.method === 'GET') {
    const sp = new URL(request.url).searchParams;
    const level = ['a2', 'b1', 'b2'].includes(sp.get('level')) ? sp.get('level') : 'b1';
    const helper = sp.get('ui') === 'ru' ? 'Russian' : 'English';
    // The stored bulletin is free to serve, but the path that builds one calls
    // the model — and this endpoint is public. The cap is what keeps a public
    // reason-to-open-the-app from being a public way to spend the day's quota.
    if (!(await underPublicCap(env, request))) {
      return json({ error: 'daily limit reached' }, 429);
    }
    try {
      return json(await getBulletin(env, { level, helper }));
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // ---- authenticated ----

  const uid = await authUser(env, request);
  if (path.startsWith('/api/') && !uid) return json({ error: 'device token required' }, 401);

  // Browser microphone → text. Sits behind the device token like the coach
  // itself: transcription costs Groq minutes, and the page that records is
  // token-gated anyway.
  if (path === '/api/transcribe' && request.method === 'POST') {
    if (!env.GROQ_API_KEY) return json({ error: 'transcription not configured' }, 503);
    const form = await request.formData().catch(() => null);
    const f = form?.get('audio');
    if (!f || typeof f === 'string') return json({ error: 'audio file is required' }, 400);
    if (f.size > 2_000_000) return json({ error: 'recording too long' }, 413);
    const language = form.get('language') === 'en' ? 'en' : 'pt';
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const text = await transcribe(env, bytes, language, f.name || 'voice.webm', f.type || 'audio/webm');
      return json({ text });
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // Starting level. GET lists the choices so the app never hardcodes a table
  // the bot could change under it; POST books the frequency head as known.
  if (path === '/api/level' && request.method === 'GET') {
    return json({ levels: START_LEVELS });
  }
  if (path === '/api/level' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const course = b.course === 'en' ? 'en' : 'pt';
    try {
      return json(await applyLevel(env, uid, course, b.level));
    } catch (e) {
      return json({ error: e.message }, 400);
    }
  }

  // A taught card, into your queue. Distinct from POST /api/cards: that makes
  // a card of your own, this schedules one that already exists — copying a
  // deck word into a private duplicate would split its history in two.
  if (path === '/api/deck/learn' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const id = String(b?.id ?? '').trim();
    if (!id) return json({ error: 'id is required' }, 400);
    const card = await env.DB.prepare(
      `SELECT id FROM cards WHERE id = ?1 AND (owner IS NULL OR owner = ?2)`
    ).bind(id, String(uid)).first();
    if (!card) return json({ error: 'no such card' }, 404);

    const had = await env.DB.prepare(
      `SELECT 1 FROM user_cards WHERE user_id = ?1 AND card_id = ?2`
    ).bind(uid, id).first();
    if (had) return json({ added: false, already: true });

    await env.DB.batch([
      env.DB.prepare(`INSERT INTO user_cards (user_id, card_id, due) VALUES (?1, ?2, ?3)`)
        .bind(uid, id, new Date().toISOString()),
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, created_at) VALUES (?1, ?2, 'add', ?3)`
      ).bind(uid, id, new Date().toISOString()),
    ]);
    return json({ added: true, already: false });
  }

  if (path === '/api/course' && request.method === 'GET') {
    return json(await courseMap(env, uid));
  }

  if (path === '/api/stats' && request.method === 'GET') {
    return json(await buildStats(env, uid));
  }

  if (path === '/api/progress' && request.method === 'GET') {
    const s = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM user_cards WHERE user_id = ?1 AND reps > 0) AS learned,
         (SELECT COUNT(*) FROM user_cards WHERE user_id = ?1 AND due <= ?2) AS due_now,
         (SELECT COUNT(*) FROM events WHERE user_id = ?1 AND kind = 'answer') AS answers,
         (SELECT COUNT(*) FROM events WHERE user_id = ?1 AND kind = 'answer' AND correct = 1) AS correct`
    ).bind(uid, new Date().toISOString()).first();
    return json(s);
  }

  if (path === '/api/next' && request.method === 'GET') {
    const url = new URL(request.url);
    const course = url.searchParams.get('course') ?? 'pt';
    // Studying one set at a time. Without this the scheduler decides entirely,
    // which is right for a daily habit and wrong for the evening before a
    // doctor's appointment, when only the health words matter. 'mine' is the
    // set of words you added yourself — they carry an owner instead of a unit.
    const unit = url.searchParams.get('unit');
    const mine = unit === 'mine';
    const unitFilter = unit && !mine ? unit : null;
    // "Mine" means everything you chose deliberately, which is not the same as
    // everything you own: pressing "learn this word" on a taught card schedules
    // that card rather than making you a copy of it, so an owner test alone
    // returned nothing and the set looked broken. The add event is the record
    // of the decision, wherever the card came from.

    const card = await env.DB.prepare(
      `SELECT c.* FROM user_cards uc JOIN cards c ON c.id = uc.card_id
       WHERE uc.user_id = ?1 AND uc.due <= ?2 AND c.course = ?3
         AND (?4 IS NULL OR c.unit = ?4)
         AND (?5 = 0 OR c.owner = ?6 OR c.id IN (
               SELECT card_id FROM events WHERE user_id = ?1 AND kind = 'add'))
       ORDER BY uc.due LIMIT 1`
    ).bind(uid, new Date().toISOString(), course, unitFilter, mine ? 1 : 0, String(uid)).first();
    if (card) return json({ card, isNew: false });
    const fresh = await env.DB.prepare(
      // Numbered placeholders throughout: mixing `?` with `?1` made D1 throw,
      // which only ever showed up for a user with no cards yet — the very
      // first card of a fresh account.
      `SELECT * FROM cards WHERE course = ?1 AND (owner IS NULL OR owner = ?2)
       AND id NOT IN (SELECT card_id FROM user_cards WHERE user_id = ?2)
       AND (?3 IS NULL OR unit = ?3)
       AND (?4 = 0 OR owner = ?5)
       ORDER BY freq LIMIT 1`
    ).bind(course, uid, unitFilter, mine ? 1 : 0, String(uid)).first();
    return fresh ? json({ card: fresh, isNew: true }) : json({ card: null });
  }

  if (path === '/api/units' && request.method === 'GET') {
    const course = new URL(request.url).searchParams.get('course') ?? 'pt';
    // Totals are the deck's shape and are kept in stats; the user's part
    // reads only the user's rows. This was a join across every card in the
    // course — 111,395 rows per open of the progress screen.
    const results = await unitProgress(env, uid, course);
    return json({ course, units: results });
  }

  // ---- coach ----
  //
  // The bot talks to it in voice; the app talks in text and asks /api/tts when
  // it wants to hear the line. Both go through coachTurn, so there is one
  // personality, not two. The session lives in `dialog`, one row per user, so a
  // conversation started in the app can be continued in Telegram.

  if (path === '/api/coach' && request.method === 'GET') {
    const s = await env.DB.prepare(`SELECT * FROM dialog WHERE user_id = ?`).bind(uid).first();
    if (!s) return json({ session: null });
    return json({
      session: {
        course: s.course,
        scenario: s.scenario,
        level: s.level,
        messages: JSON.parse(s.messages ?? '[]'),
      },
    });
  }

  if (path === '/api/coach' && request.method === 'POST') {
    if (!env.GROQ_API_KEY) return json({ error: 'coach not configured' }, 503);
    const body = await request.json().catch(() => null);

    // Leaving the scene: close the session and hand back the error recap.
    if (body?.stop) {
      const s = await env.DB.prepare(`SELECT * FROM dialog WHERE user_id = ?`).bind(uid).first();
      await env.DB.prepare(`DELETE FROM dialog WHERE user_id = ?`).bind(uid).run();
      const history = JSON.parse(s?.messages ?? '[]');
      if (!history.some((m) => m.role === 'user')) return json({ recap: '' });
      try {
        // Structured, so a client can offer the corrections as cards instead of
        // leaving them as prose to be read once and forgotten.
        const { summary, mistakes } = await coachRecap(env, history, body?.ui);
        const recap = [summary, ...mistakes.map((m) => `❌ ${m.wrong} → ✅ ${m.right}`)]
          .filter(Boolean).join('\n');
        return json({ recap, summary, mistakes, course: s?.course ?? 'pt' });
      } catch (e) {
        return json({ recap: '', mistakes: [], error: e.message });
      }
    }

    // A lesson carries its own scene and pace, so the client sends one id.
    const lesson = body?.lesson ? lessonById(String(body.lesson)) : null;
    if (body?.lesson && !lesson) return json({ error: 'unknown lesson' }, 400);

    const course = lesson ? 'pt' : (body?.course === 'en' ? 'en' : 'pt');
    const scenario = lesson ? lesson.scenario : String(body?.scenario ?? '');
    const level = lesson
      ? (LEVELS[lesson.level] ? lesson.level : 'normal')
      : (LEVELS[body?.level] ? body.level : 'normal');
    const scen = lesson ? lessonScene(lesson) : SCENARIOS[course]?.[scenario];
    if (!scen) return json({ error: 'unknown scenario' }, 400);

    // Opening the scene: no model call, just the scripted first line.
    if (body?.start) {
      const opening = [{ role: 'assistant', content: scen.open }];
      await env.DB.prepare(
        `INSERT INTO dialog (user_id, course, scenario, level, lesson, messages, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET course = excluded.course, scenario = excluded.scenario,
           level = excluded.level, lesson = excluded.lesson, messages = excluded.messages,
           started_at = excluded.started_at`
      ).bind(uid, course, scenario, level, lesson?.id ?? null,
             JSON.stringify(opening), new Date().toISOString()).run();
      return json({
        reply: scen.open,
        gloss: scen.gloss ?? '',
        note: '',
        hints: lesson?.phrases?.length
          ? lesson.phrases.map((p) => ({ pt: p, en: '' }))
          : scen.hints ?? [],
        messages: opening,
        lesson: lesson && {
          id: lesson.id, title: lesson.title, goal: lesson.goal,
          must: lesson.must, met: [], done: false,
        },
      });
    }

    const said = String(body?.message ?? '').trim().slice(0, 600);
    if (!said) return json({ error: 'message is required' }, 400);

    const s = await env.DB.prepare(`SELECT * FROM dialog WHERE user_id = ?`).bind(uid).first();
    const history = JSON.parse(s?.messages ?? '[]');

    try {
      const turn = await coachTurn(env, {
        userId: uid,
        course,
        scenario,
        level,
        history,
        said,
        ui: body?.ui,
      });
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO dialog (user_id, course, scenario, level, messages, started_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET messages = excluded.messages`
        ).bind(uid, course, scenario, level, JSON.stringify(turn.history), new Date().toISOString()),
        env.DB.prepare(
          `INSERT INTO events (user_id, kind, exercise, created_at) VALUES (?, 'coach', 'app_talk', ?)`
        ).bind(uid, new Date().toISOString()),
      ]);

      // Inside a lesson every turn also updates the checklist, and completing
      // it is announced the moment it happens — not on /stop.
      const activeLesson = s?.lesson ? lessonById(s.lesson) : null;
      let lessonState = null;
      if (activeLesson) {
        const { met, done } = await checkGoal(env, activeLesson, turn.history);
        lessonState = {
          id: activeLesson.id, title: activeLesson.title, goal: activeLesson.goal,
          must: activeLesson.must, met, done,
        };
        if (done) await completeLesson(env, uid, activeLesson.id);
      }
      return json({
        reply: turn.reply, gloss: turn.gloss, note: turn.note, hints: turn.hints,
        you_gloss: turn.youGloss, you_fixed: turn.youFixed,
        done: turn.done,
        messages: turn.history, lesson: lessonState,
      });
    } catch (e) {
      return json({ error: e.message }, 502);
    }
  }

  // Deleting the account, from inside the app. Apple requires this of anything
  // that can create one (5.1.1(v)), and it is the right thing anyway: the
  // account was made with one tap, so it has to be undone with one.
  //
  // Everything keyed to this user goes: the profile, the schedule, the review
  // history, the cards they wrote, the mistakes ledger, every paired device.
  // The shared deck is untouched — it belongs to no one.
  if (path === '/api/account' && request.method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM user_cards WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM events WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM dialog WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM tr_last WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM mistakes WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM course_progress WHERE user_id = ?`).bind(uid),
      // Cards the user wrote themselves — owner holds their id.
      env.DB.prepare(`DELETE FROM cards WHERE owner = ?`).bind(String(uid)),
      // Devices last: this is the row that authenticated the request.
      env.DB.prepare(`DELETE FROM devices WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(uid),
    ]);
    return json({ ok: true });
  }

  // The bridge between reading and remembering: hand back a text, get every
  // word in it you do not know yet as cards, each carrying the sentence it was
  // met in. Until now the reader could tell you what you did not know and the
  // deck could drill what somebody else chose — the two never spoke, so the
  // word you tripped over this morning was gone by lunchtime.
  if (path === '/api/read/collect' && request.method === 'POST') {
    if (!env.GROQ_API_KEY) return json({ error: 'reader not configured' }, 503);
    const body = await request.json().catch(() => null);
    const text = String(body?.text ?? '').trim();
    if (!text) return json({ error: 'text is required' }, 400);

    // Analysed here rather than trusted from the client: the status of a word
    // depends on this user's deck, which only the server can see.
    let read;
    try {
      read = await analyse(env, text, uid);
    } catch (e) {
      return json({ error: e.message }, 502);
    }

    // Only what is genuinely new, and only real words: the model marks
    // punctuation and numbers too, and a deck full of "e" teaches nothing.
    const seen = new Set();
    const fresh = (read.words ?? []).filter((w) => {
      const lemma = String(w.lemma ?? '').trim().toLowerCase();
      if (w.status !== 'new' || lemma.length < 2 || !w.gloss) return false;
      if (!/^[\p{L}][\p{L}\p{M}'’ -]*$/u.test(lemma) || seen.has(lemma)) return false;
      seen.add(lemma);
      return true;
    }).slice(0, 60);

    if (!fresh.length) return json({ added: 0, words: [] });

    // The sentence the word was met in travels with the card — that is the
    // whole difference between a word list and something you can actually
    // learn, and it is what the future cloze exercise lands on.
    const sentences = text.split(/(?<=[.!?…])\s+/);
    const sentenceFor = (surface) =>
      sentences.find((s) => s.toLowerCase().includes(String(surface).toLowerCase()))
        ?.trim().replace(/\s+/g, ' ').slice(0, 200) ?? null;

    // Never twice: a word already in this user's own cards is left alone.
    const { results: mineRows } = await env.DB.prepare(
      `SELECT LOWER(term) AS t FROM cards WHERE owner = ?1`
    ).bind(String(uid)).all();
    const mine = new Set((mineRows ?? []).map((r) => r.t));

    const now = new Date().toISOString();
    const stmts = [];
    const added = [];
    for (const w of fresh) {
      const term = String(w.lemma).trim();
      if (mine.has(term.toLowerCase())) continue;
      const id = `u${uid.toString(36)}-${Date.now().toString(36)}-${added.length}`;
      stmts.push(env.DB.prepare(
        `INSERT INTO cards (id, course, term, trans, note, ex_t, tags, freq, owner, unit)
         VALUES (?1, 'pt', ?2, ?3, '', ?4, '["mine","read"]', 100000, ?5, 'mine')`
      ).bind(id, term, String(w.gloss).slice(0, 200), sentenceFor(w.surface), String(uid)));
      stmts.push(env.DB.prepare(
        `INSERT INTO user_cards (user_id, card_id, due) VALUES (?1, ?2, ?3)`
      ).bind(uid, id, now));
      stmts.push(env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, created_at) VALUES (?1, ?2, 'add', ?3)`
      ).bind(uid, id, now));
      added.push({ term, trans: w.gloss });
    }
    if (stmts.length) {
      for (let i = 0; i < stmts.length; i += 60) {
        await env.DB.batch(stmts.slice(i, i + 60));
      }
    }
    return json({ added: added.length, words: added, counts: read.counts });
  }

  if (path === '/api/mine' && request.method === 'GET') {
    const course = new URL(request.url).searchParams.get('course') === 'en' ? 'en' : 'pt';
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.course, c.term, c.trans, c.trans_ru, c.pos, c.gender,
              c.note, c.ex_t, c.ex_trans, c.unit, c.audio, c.tags, c.entry,
              uc.due AS due, uc.reps AS reps,
              (SELECT MAX(created_at) FROM events e
                WHERE e.user_id = ?1 AND e.card_id = c.id AND e.kind = 'add') AS added_at
         FROM user_cards uc JOIN cards c ON c.id = uc.card_id
        WHERE uc.user_id = ?1 AND c.course = ?2
          AND (c.owner = ?3 OR c.id IN (
                SELECT card_id FROM events WHERE user_id = ?1 AND kind = 'add'))
        ORDER BY added_at DESC, uc.due
        LIMIT 500`
    ).bind(uid, course, String(uid)).all();
    return json({ count: results.length, cards: results });
  }

  if (path === '/api/mine' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body?.term || !body?.trans) return json({ error: 'term and trans are required' }, 400);
    const id = `u${uid.toString(36)}-${Date.now().toString(36)}`;
    // The sentence the word was met in travels with it — a word captured from
    // a Finanças letter without its sentence is a word stripped of the one
    // thing that made it memorable (and of its future cloze exercise).
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cards (id, course, term, trans, note, ex_t, ex_trans, tags, freq, owner, unit)
         VALUES (?, ?, ?, ?, ?, ?, ?, '["mine"]', 100000, ?, 'mine')`
      ).bind(id, body.course ?? 'pt', body.term, body.trans, body.note ?? '',
             body.ex_t ?? null, body.ex_trans ?? null, uid),
      env.DB.prepare(`INSERT INTO user_cards (user_id, card_id, due) VALUES (?, ?, ?)`)
        .bind(uid, id, new Date().toISOString()),
      // The add event is what "my words" is ordered by and, for taught cards,
      // what it is defined by. Writing the card without it left a word you
      // just added sitting at the bottom of your own list.
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, created_at) VALUES (?, ?, 'add', ?)`
      ).bind(uid, id, new Date().toISOString()),
    ]);
    return json({ ok: true, id });
  }

  if (path === '/api/answer' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body?.card_id || !body?.grade) return json({ error: 'card_id and grade are required' }, 400);
    const uc = await env.DB.prepare(
      `SELECT * FROM user_cards WHERE user_id = ? AND card_id = ?`
    ).bind(uid, body.card_id).first();
    const ns = schedule(uc, body.grade);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO user_cards (user_id, card_id, stability, difficulty, reps, lapses, state, due, last_review)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, card_id) DO UPDATE SET
           stability = excluded.stability, difficulty = excluded.difficulty,
           reps = excluded.reps, lapses = excluded.lapses, state = excluded.state,
           due = excluded.due, last_review = excluded.last_review`
      ).bind(uid, body.card_id, ns.stability, ns.difficulty, ns.reps, ns.lapses, ns.state, ns.due, ns.last_review),
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, exercise, rating, correct, created_at)
         VALUES (?, ?, 'answer', ?, ?, ?, ?)`
      ).bind(uid, body.card_id, body.exercise ?? 'app', body.grade, body.grade > 1 ? 1 : 0, new Date().toISOString()),
    ]);
    return json({ ok: true, due: ns.due });
  }

  return json({ error: 'unknown endpoint' }, 404);
}
