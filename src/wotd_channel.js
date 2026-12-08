// The word of the day, posted to the public PapaGaio channel.
//
// The site shows one deck word a day (site/src/pages/wotd.json.js: a fixed
// shuffled pool, entry = days since 1970 UTC mod its length). The channel gets
// the same word on the same day, in two posts:
//   1. the native recording with the word and its Cyrillic pronunciation and a
//      link to its page — something to listen to and forward;
//   2. a Telegram quiz, "Что значит «…»?", four Russian meanings, the answer
//      and the example sentence shown once a reader has voted.
// Nothing is sent unless WOTD_CHANNEL is set (the channel's @username or id,
// with @papagaio_ebot an admin allowed to post), and a day is posted once:
// stats row 'wotd_channel' holds the Lisbon date of the last post.
import { lisbonDay } from './news.js';

const SITE = 'https://azenha.ai/papagaio';
const AUDIO = 'https://audio.azenha.ai/';

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1) + '…');

// A small deterministic generator: the same day always draws the same
// wrong answers, so a retry posts the same quiz.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Today's entry and three distractors, or null. Pure: exported for tests. */
export function pickWord(pool, dayNumber) {
  const usable = (w) => w && w.t && w.r && w.s;
  if (!Array.isArray(pool) || !pool.length) return null;
  // The site's own pick; skip forward past an entry with no Russian meaning.
  let i = dayNumber % pool.length;
  for (let k = 0; k < pool.length && !usable(pool[i]); k++) i = (i + 1) % pool.length;
  const word = pool[i];
  if (!usable(word)) return null;
  const r = rng(dayNumber);
  const same = pool.filter((w) => usable(w) && w !== word && w.r !== word.r && w.p === word.p);
  const any = pool.filter((w) => usable(w) && w !== word && w.r !== word.r);
  const from = same.length >= 3 ? same : any;
  const wrong = [];
  for (let tries = 0; wrong.length < 3 && tries < 200; tries++) {
    const w = from[Math.floor(r() * from.length)];
    if (w && !wrong.some((x) => x.r === w.r)) wrong.push(w);
  }
  if (wrong.length < 3) return null;
  const options = [word.r, ...wrong.map((w) => w.r)].map((o) => clip(o, 100));
  // Shuffle the options, remembering where the right one went.
  const order = options.map((o, k) => [r(), k]).sort((a, b) => a[0] - b[0]).map(([, k]) => k);
  return { word, options: order.map((k) => options[k]), correct: order.indexOf(0) };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'papagaio-bot' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

/** Posts today's word if it has not been posted. Never throws. */
export async function postWordOfDay(env, tg, at = new Date()) {
  const channel = env.WOTD_CHANNEL;
  if (!channel) return { skipped: 'no channel' };
  const today = lisbonDay(at);
  try {
    const last = await env.DB.prepare(`SELECT v FROM stats WHERE k = 'wotd_channel'`).first();
    if (last?.v === today) return { skipped: 'already posted' };

    const pool = await getJson(`${SITE}/wotd.json`);
    const pick = pickWord(pool, Math.floor(at.getTime() / 86_400_000));
    if (!pick) return { skipped: 'no word' };
    const { word, options, correct } = pick;
    const tr = await getJson(`${SITE}/_def/tr_ru.json`).catch(() => ({}));
    const key = String(word.t).trim().toLowerCase();
    const sound = tr[key] ?? tr[key.replace(/^([oa]s? |um |uma )/, '')] ?? '';
    const page = `${SITE}/palavra/${encodeURIComponent(word.s)}/`;

    const caption =
      `🦜 <b>Слово дня</b>\n\n<b>${esc(word.t)}</b>${sound ? ` ${esc(sound)}` : ''}\n\n` +
      `Послушайте, как это звучит в Португалии, и ответьте на вопрос ниже 👇\n\n` +
      `<a href="${page}">Страница слова</a> · <a href="https://t.me/papagaio_ebot">Учить с @papagaio_ebot</a>`;
    // tg() returns Telegram's answer rather than throwing: check it. The day
    // is recorded as soon as the first post is out, so a failed quiz is not
    // retried into a second copy of the audio every five minutes.
    let sent = word.a ? await tg(env, 'sendAudio', {
      chat_id: channel, audio: AUDIO + word.a, caption, parse_mode: 'HTML',
      title: word.t, performer: 'PapaGaio',
    }) : null;
    if (!sent?.ok) {
      sent = await tg(env, 'sendMessage', { chat_id: channel, text: caption, parse_mode: 'HTML', disable_web_page_preview: true });
    }
    if (!sent?.ok) throw new Error(`channel post refused: ${sent?.description ?? 'no answer'}`);
    await env.DB.prepare(
      `INSERT INTO stats (k, v, at) VALUES ('wotd_channel', ?, ?)
       ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at`
    ).bind(today, at.toISOString()).run();
    const quiz = await tg(env, 'sendPoll', {
      chat_id: channel,
      question: clip(`Что значит «${word.t}»?`, 300),
      options,
      type: 'quiz',
      correct_option_id: correct,
      is_anonymous: true,
      explanation: clip(`${word.t} — ${word.r}${word.x ? `\n${word.x}` : ''}`, 200),
    });
    if (!quiz?.ok) console.log('wotd channel quiz:', quiz?.description);
    return { posted: word.t };
  } catch (e) {
    console.log('wotd channel:', e.message);
    return { error: e.message };
  }
}
