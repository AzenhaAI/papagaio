// PapaGaio — Telegram bot for learning pt-PT and English. Cloudflare Worker + D1.

import { schedule } from './fsrs.js';
import { unitProgress, randomDistractors } from './progress.js';
import { synthesize, configureTts } from './tts.js';
import { transcribe, chat } from './groq.js';
import { translate, formatTranslation } from './translate.js';
import { fold, findVerb } from './verbs.js';
import { recordMistakes, promoteMistakes } from './mistakes.js';
import { handleApi } from './api.js';
import { exampleRows } from './search_index.js';
import { buildStats } from './stats.js';
import { SCENARIOS, LEVELS, coachTurn, coachRecap } from './coach.js';
import { START_LEVELS, applyLevel } from './level.js';
import { buildBulletin, getBulletin, lisbonDay } from './news.js';
import { runHealthCheck, formatHealth, runFastCheck, alertOnChange } from './health.js';
import { publishCommands } from './commands.js';
import { botUi, botDirection, L, S, settingsKeyboard, UI_LANGS } from './bot_lang.js';
import { MADEIRA } from './madeira.js';
import { LEVELS as WORD_LEVELS } from './levels.js';
import { FORMS } from './forms.js';
import { courseMap, lessonById, lessonScene, checkGoal, completeLesson } from './course.js';

// The studio's social accounts, as one row of buttons (/follow, /help, /apps).
const SOCIAL_ROW = [
  { text: '📸 Instagram', url: 'https://www.instagram.com/azenha.ai/' },
  { text: '👍 Facebook', url: 'https://www.facebook.com/Azenha.AI' },
];

const COURSES = {
  pt: { flag: '🇵🇹', name: 'Português' },
  en: { flag: '🇬🇧', name: 'English' },
};


// Units unlock in order: the next opens once the previous is ≥70% started.
const UNIT_ORDER = {
  pt: [
    { key: 'basics',     label: '👋 Basics' },
    // Chunks before inventory: "dá para pagar aqui?" gets you further on day one
    // than the months of the year do.
    { key: 'frases',     label: '💬 Ready-made phrases' },
    { key: 'numeros',    label: '🔢 Numbers' },
    { key: 'verbos',     label: '⚙️ Core verbs' },
    { key: 'tempo',      label: '🕐 Time & dates' },
    { key: 'comida',     label: '🍽 Food & café' },
    { key: 'adjetivos',  label: '🎨 Describing things' },
    { key: 'familia',    label: '👨‍👩‍👧 People' },
    { key: 'casa',       label: '🏠 Home' },
    { key: 'corpo',      label: '🫀 Body & health' },
    { key: 'roupa',      label: '👕 Clothes' },
    { key: 'natureza',   label: '🌿 Nature & weather' },
    { key: 'cidade',     label: '🏙 City' },
    { key: 'lugar',      label: '📍 Places & getting around' },
    { key: 'sentimentos', label: '💭 Feelings & abstract' },
    { key: 'adverbios',  label: '🧭 Adverbs & connectors' },
    { key: 'burocracia', label: '📋 Paperwork' },
    { key: 'trabalho',   label: '💼 Work & money' },
    { key: 'madeira',    label: '🌴 Madeira' },
    { key: 'fado',       label: '🎶 Fado & song' },
    { key: 'siglas',     label: '🔤 Abbreviations' },
    { key: 'referencia', label: '📚 Grammar reference' },
    { key: 'gramatica',  label: '📐 Grammar' },
  ],
  en: [
    { key: 'glue',     label: '🧩 Conversational glue' },
    { key: 'work',     label: '💼 Work' },
    { key: 'meetings', label: '🗓 Meetings & calls' },
    { key: 'writing',  label: '✍️ Written English' },
    { key: 'social',   label: '🗣 Small talk' },
    { key: 'data',     label: '📊 Data & analysis' },
    { key: 'money',    label: '💷 Money & admin' },
    { key: 'life',     label: '🏠 Living abroad' },
  ],
};


export default {
  async fetch(request, env) {
    configureTts(env);
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === `/tg/${env.WEBHOOK_SECRET}`) {
      const update = await request.json();
      try {
        await handleUpdate(update, env);
      } catch (e) {
        console.log('update error:', e.message);
      }
      return new Response('ok');
    }
    // /packs/ rides the same handler: it is the offline dictionary download,
    // proxied so the app never holds a URL pointing at a personal account.
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/packs/') ||
        url.pathname.startsWith('/dl/')) {
      return handleApi(request, env, url.pathname).catch((e) => quotaAware(e, env));
    }
    return new Response('PapaGaio 🦜');
  },

  async scheduled(event, env) {
    configureTts(env);
    await tick(env);
    // The abuse counter keys on IP addresses (api_usage, see underPublicCap
    // in api.js). It only ever needs today's row, so anything older than 30
    // days is deleted, once a day, in the 03:00 UTC run of the 5-minute cron.
    const at = new Date(event?.scheduledTime ?? Date.now());
    if (at.getUTCHours() === 3 && at.getUTCMinutes() < 5) {
      const cutoff = new Date(at.getTime() - 30 * 86400000).toISOString().slice(0, 10);
      await env.DB.prepare(`DELETE FROM api_usage WHERE day < ?1`).bind(cutoff).run().catch(() => {});
    }
  },
};

// ---------- Telegram ----------

/**
 * The one failure that takes the whole product down at once, named for what
 * it is. D1's daily read allowance ran out three days running this week, and
 * every time the product learned it from a user: the coach said HTTP 500, the
 * translator said nothing was found, and the monitor — which checks by
 * primary key precisely so as not to spend the allowance — saw a healthy
 * database. So the exhaustion itself is the alert, sent once per UTC day.
 * No Cloudflare API token is needed: the error text is the signal.
 */
async function quotaAware(e, env) {
  const msg = String(e?.message ?? e);
  if (!/row read limit/i.test(msg)) throw e;
  const today = new Date().toISOString().slice(0, 10);
  try {
    const last = await env.DB.prepare(`SELECT v FROM stats WHERE k = 'quota_alert'`).first();
    if (last?.v !== today && env.BRIEF_BOT) {
      await env.DB.prepare(
        `INSERT INTO stats (k, v, at) VALUES ('quota_alert', ?1, datetime('now'))
           ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at`
      ).bind(today).run();
      await alertOwner(env, `⚠️ *D1 read allowance exhausted* — ${today}\n` +
        'Coach, deck, progress and lexicon search are failing until 00:00 UTC. ' +
        'Check `wrangler d1 insights papagaio --sort-by=reads` for what spent it.');
    }
  } catch (_) {
    // Reads are what ran out; the alert must not depend on one succeeding.
  }
  return new Response(JSON.stringify({
    error: 'quota',
    message: 'The free database allowance is used up for today; back at 00:00 UTC.',
  }), { status: 503, headers: { 'content-type': 'application/json' } });
}

/**
 * Alerts go to the owner through the morning brief bot (Worker
 * morning-brief-bot, bound as BRIEF_BOT), never through @papagaio_ebot:
 * that chat belongs to learners, and an outage notice has no place in it.
 */
async function alertOwner(env, text) {
  if (!env.BRIEF_BOT || !env.ALERT_SECRET) return;
  await env.BRIEF_BOT.fetch('https://brief.azenha.ai/alert', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.ALERT_SECRET}` },
    body: JSON.stringify({ source: 'PapaGaio', text, parse_mode: 'Markdown' }),
  });
}

async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

// ---------- Incoming updates ----------

async function handleUpdate(update, env) {
  if (update.callback_query) return handleCallback(update.callback_query, env);
  if (update.inline_query) return handleInline(update.inline_query, env);

  const msg = update.message;
  if (!msg) return;
  // A round video note is voice too — the audio track transcribes the same way.
  if (msg.video_note) {
    msg.voice = { file_id: msg.video_note.file_id, duration: msg.video_note.duration };
    return handleVoice(msg, env);
  }
  if (msg.voice) return handleVoice(msg, env);
  if (!msg.text) return;
  const text = msg.text.trim();
  const uid = msg.from.id;
  const chat = msg.chat.id;

  if (text.startsWith('/start')) {
    await env.DB.prepare(
      `INSERT INTO users (id, chat_id, name, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET chat_id = excluded.chat_id, active = 1`
    ).bind(uid, chat, msg.from.first_name ?? '', now()).run();
    await publishCommands(env);
    await tg(env, 'sendMessage', {
      chat_id: chat,
      text:
        '🦜 *PapaGaio*\n\n🎭 *Talk to the AI Coach* — /talk starts a live voice ' +
        'roleplay: the café, the bank, AIMA. It hears you, answers with a real ' +
        'pt-PT voice and corrects you gently.\n\n' +
        'A card every 15 minutes during working hours (09:00–18:00) — one tap, ' +
        'back to work. And send me any phrase for a translation that is always ' +
        '*European* Portuguese, never Brazilian.\n\n' +
        'Already speak some Portuguese? /level starts you further in.\n\n' +
        'Which languages are we learning?',
      parse_mode: 'Markdown',
      reply_markup: courseKeyboard(),
    });
    return;
  }

  // Interface language and where translations go — one message, two rows.
  if (text.startsWith('/settings') || /^\/ui(@\S+)?$/.test(text)) {
    const user = await getUser(env, uid);
    const ui = botUi(user, msg.from);
    await tg(env, 'sendMessage', {
      chat_id: chat, text: L(ui, S.settingsTitle), parse_mode: 'Markdown',
      reply_markup: settingsKeyboard(user, ui),
    });
    return;
  }

  // A word from the 1950 Madeiran dictionary: the one asked for, or any.
  if (text.startsWith('/madeira')) {
    const user = await getUser(env, uid);
    const ui = botUi(user, msg.from);
    const q = text.replace(/^\/madeira(@\S+)?\s*/, '').trim();
    await sendMadeira(env, chat, ui, q);
    return;
  }

  if (text.startsWith('/lang')) {
    await tg(env, 'sendMessage', {
      chat_id: chat, text: 'Which languages are we learning?', reply_markup: courseKeyboard(),
    });
    return;
  }

  // Sending a word plainly has always worked, but nothing in the bot ever
  // said so: a menu of commands reads as "these are the things it does".
  if (text.startsWith('/tr')) {
    const q = text.replace(/^\/tr(@\S+)?\s*/, '').trim();
    if (!q) {
      await tg(env, 'sendMessage', {
        chat_id: chat,
        parse_mode: 'Markdown',
        text: 'Send me the word or the phrase — any language — and you get it back in European Portuguese, ' +
              'never Brazilian, with the meanings and the words you could use instead.\n\n' +
              'Inside any other chat, type `@papagaio_ebot word` and pick the answer without leaving the conversation.',
      });
      return;
    }
    await handleTranslation(env, uid, chat, q, msg.from);
    return;
  }

  // The full product, from inside the chat. The bot is the door most people
  // come through, and until now it never said there was a building behind it.
  if (text.startsWith('/apps') || text.startsWith('/site')) {
    await tg(env, 'sendMessage', {
      chat_id: chat,
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      text: '🦜 *PapaGaio everywhere*\n\n' +
        'Same account across all of them — /link pairs a device and your deck follows.\n\n' +
        'The website needs nothing installed and works on a phone too; the apps keep ' +
        'your deck and its audio on the device, which is what you want on a levada.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🌍 Website', url: 'https://azenha.ai/papagaio/' },
            { text: '📱 App Store', url: 'https://apps.apple.com/app/id6802084974' },
            { text: '▶️ Google Play', url: 'https://play.google.com/store/apps/details?id=ai.azenha.papagaio' },
          ],
          [
            { text: '🤖 Android APK', url: 'https://azenha.ai/dl/PapaGaio.apk' },
            { text: '💻 macOS', url: 'https://azenha.ai/dl/PapaGaio-mac.dmg' },
            { text: '🪟 Windows', url: 'https://azenha.ai/dl/PapaGaio-windows.zip' },
          ],
          [
            { text: '🧩 Chrome extension', url: 'https://azenha.ai/dl/PapaGaio-chrome.zip' },
          ],
          [
            { text: '✨ What it does', url: 'https://azenha.ai/papagaio/features/' },
          ],
          SOCIAL_ROW,
        ],
      },
    });
    return;
  }

  // The studio's own accounts (Azenha AI publishes PapaGaio): news of new
  // features and the other apps lands there first.
  if (text.startsWith('/follow')) {
    const ui = botUi(await getUser(env, uid), msg.from);
    await tg(env, 'sendMessage', {
      chat_id: chat,
      disable_web_page_preview: true,
      text: {
        en: '📣 PapaGaio is made by Azenha AI. New features, Madeira and our other apps — follow us:',
        pt: '📣 O PapaGaio é feito pela Azenha AI. Novidades, a Madeira e as nossas outras apps — siga-nos:',
        ru: '📣 PapaGaio делает Azenha AI. Новые функции, Мадейра и другие наши приложения — подписывайтесь:',
      }[ui] ?? '📣 PapaGaio is made by Azenha AI. New features, Madeira and our other apps — follow us:',
      reply_markup: { inline_keyboard: [SOCIAL_ROW] },
    });
    return;
  }

  // The owner's only: it lists our internals and runs the two paid checks.
  if (text.startsWith('/health') && String(chat) === String(env.OWNER_CHAT)) {
    const result = await runHealthCheck(env);
    await tg(env, 'sendMessage', {
      chat_id: chat, parse_mode: 'Markdown', disable_web_page_preview: true,
      text: formatHealth(result),
    });
    return;
  }

  if (text.startsWith('/news')) {
    const ui = botUi(await getUser(env, uid), msg.from);
    await sendBulletin(env, chat, 'b1', ui === 'ru' ? 'Russian' : 'English');
    return;
  }

  if (text.startsWith('/help')) {
    // The command menu lists names; it never says what any of them is FOR.
    // A tester went through the whole bot and came out asking what the reader
    // was even for — that was this gap, not the reader.
    await tg(env, 'sendMessage', {
      chat_id: chat,
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      text:
        '🦜 *What I can do*\n\n' +
        '*Just send me anything.* A word, a phrase, a message someone sent you — ' +
        'you get it in European Portuguese, never Brazilian, with your typos fixed ' +
        'and every word a Brazilian would say differently flagged. Send one word and ' +
        'you also get the dictionary article and real sentences it appears in.\n\n' +
        '*Speak instead of typing.* A voice message works the same way, and in a ' +
        'dialog I answer with a real pt-PT voice.\n\n' +
        '🎭 /talk — a live roleplay: the café, the bank, AIMA. I stay in the role ' +
        'until the scene is actually finished, then /stop gives you every mistake you made.\n' +
        '🎓 /course — lessons with a goal, in order, each ending in a scene you can handle.\n' +
        '🃏 /now — a card right now. Cards come on their own during the day; ' +
        'the buttons under each answer keep the session going.\n' +
        '📐 /drill — grammar on demand, as much as you want.\n\n' +
        '*If you already speak some Portuguese*\n' +
        '🎚 /level — start at A2, B1 or B2 instead of "olá". Skipped words are booked ' +
        'as known and come back later so the claim gets checked.\n' +
        '⏭ /skip — drop a whole topic you know.\n' +
        '✓ Every new card has _I already know this_ on it.\n\n' +
        '*Housekeeping*\n' +
        '↩️ /undo — take back the last answer. 📊 /stats — where you are.\n' +
        '💾 /export — everything you have, as JSON. It is your data.\n' +
        '🌍 /lang — Portuguese, English or both. ⏸ /pause and /resume.\n' +
        '🗑 /delete — erase me from your life, permanently.\n\n' +
        'Everything is free and there is nothing to buy.\n\n' +
        '📱 On the App Store: apps.apple.com/app/id6802084974\n' +
        '▶️ On Google Play: play.google.com/store/apps/details?id=ai.azenha.papagaio\n' +
        'Mac, Windows and the web: azenha.ai/papagaio\n' +
        '📣 /follow — our Instagram and Facebook.',
      reply_markup: { inline_keyboard: [SOCIAL_ROW] },
    });
    return;
  }

  if (text.startsWith('/level')) {
    // Aileen, who already speaks some Portuguese, had to sit through "olá" to
    // reach anything she needed. There is no CEFR field on a card, but the deck
    // is ordered by frequency rank, and that ordering IS the level: knowing the
    // first 400 words of a language is roughly where A2 ends.
    await tg(env, 'sendMessage', {
      chat_id: chat,
      text: '*Where do we start?*\n\nI can mark the easiest words as already known, so the cards begin where you actually are. Nothing is lost — skipped words still come back in a few weeks to be checked, and _✓ I already know this_ keeps working card by card.',
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: START_LEVELS.map((l) => [
        { text: `${l.label} — ${l.hint}`, callback_data: `lv:${l.key}` },
      ]) },
    });
    return;
  }

  if (text.startsWith('/now')) {
    const user = await getUser(env, uid);
    if (user) {
      const sent = await sendExercise(env, user);
      if (!sent) await tg(env, 'sendMessage', { chat_id: chat, text: 'Nothing to review right now — all done for today 🎉' });
    }
    return;
  }

  if (text.startsWith('/drill')) {
    const user = await getUser(env, uid);
    if (user) {
      // Two drill decks now — alternate so neither starves the other.
      const drillUnit = Math.random() < 0.5 ? 'gramatica' : 'numeros_drill';
      const sent = await sendExercise(env, user, { unit: drillUnit })
        || await sendExercise(env, user, { unit: drillUnit === 'gramatica' ? 'numeros_drill' : 'gramatica' });
      if (!sent) {
        await tg(env, 'sendMessage', { chat_id: chat, text: 'No grammar drills left to practise right now 🎉' });
      }
    }
    return;
  }

  if (text.startsWith('/skip')) {
    const user = await getUser(env, uid);
    if (!user) return;
    const rows = [];
    for (const c of (user.courses ?? 'pt').split(',').filter((x) => COURSES[x])) {
      const stats = await unitStats(env, uid, c);
      for (const u of stats) {
        if (u.started >= u.total) continue;
        rows.push([{
          text: `${COURSES[c].flag} ${u.label} · ${u.total - u.started} left`,
          callback_data: `skipunit:${c}:${u.key}`,
        }]);
      }
    }
    await tg(env, 'sendMessage', {
      chat_id: chat,
      text: rows.length
        ? '⏭ *Already know a topic?*\n\nTap it and the remaining cards are marked known — ' +
          'they return in a month as a spot check rather than never.'
        : 'Nothing left to skip — every topic is already started.',
      parse_mode: 'Markdown',
      ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
    });
    return;
  }

  if (text.startsWith('/export')) {
    // Your review history is the one dataset here with no archive anywhere else.
    const [cards, ucards, events] = await Promise.all([
      env.DB.prepare(`SELECT * FROM cards WHERE owner IS NULL OR owner = ?`).bind(uid).all(),
      env.DB.prepare(`SELECT * FROM user_cards WHERE user_id = ?`).bind(uid).all(),
      env.DB.prepare(`SELECT * FROM events WHERE user_id = ? ORDER BY id`).bind(uid).all(),
    ]);
    const dump = JSON.stringify({
      exported_at: now(),
      user_id: uid,
      cards: cards.results,
      user_cards: ucards.results,
      events: events.results,
    }, null, 1);

    const fd = new FormData();
    fd.append('chat_id', String(chat));
    fd.append('caption',
      `💾 ${cards.results.length} cards, ${ucards.results.length} in progress, ${events.results.length} events.\n` +
      `Plain JSON — re-importable, and yours to keep.`);
    fd.append('document', new Blob([dump], { type: 'application/json' }),
      `papagaio-${now().slice(0, 10)}.json`);
    await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendDocument`, { method: 'POST', body: fd });
    return;
  }

  if (text.startsWith('/spread')) {
    // Back from a week away, the queue is a wall. The scheduler absorbs the
    // backlog by spreading everything overdue across the coming seven days —
    // the no-shaming rule expressed as code.
    const { results: overdue } = await env.DB.prepare(
      `SELECT card_id FROM user_cards WHERE user_id = ? AND due < ? ORDER BY due`
    ).bind(uid, now()).all();
    const n = overdue?.length ?? 0;
    if (n < 8) {
      await tg(env, 'sendMessage', { chat_id: chat,
        text: `Only ${n} card${n === 1 ? '' : 's'} waiting — no backlog to spread. 🦜` });
      return;
    }
    const updates = overdue.map((r, i) => {
      const day = Math.floor((i / n) * 7);
      const d = new Date(Date.now() + day * 86400000 + Math.floor(Math.random() * 6) * 3600000);
      return env.DB.prepare(`UPDATE user_cards SET due = ? WHERE user_id = ? AND card_id = ?`)
        .bind(d.toISOString(), uid, r.card_id);
    });
    for (let i = 0; i < updates.length; i += 50) await env.DB.batch(updates.slice(i, i + 50));
    await tg(env, 'sendMessage', { chat_id: chat,
      text: `📅 Spread ${n} overdue cards across the next 7 days. They'll come back a few at a time.` });
    return;
  }

  if (text.startsWith('/undo')) {
    // Cards arrive mid-workday; a fat-finger tap must not write a permanent
    // lapse into the history that FSRS tuning will later learn from.
    const last = await env.DB.prepare(
      `SELECT * FROM events WHERE user_id = ? AND kind = 'answer' ORDER BY id DESC LIMIT 1`
    ).bind(uid).first();
    if (!last) {
      await tg(env, 'sendMessage', { chat_id: chat, text: 'Nothing to undo yet.' });
      return;
    }
    const prev = await env.DB.prepare(
      `SELECT * FROM events WHERE user_id = ?1 AND card_id = ?2 AND kind = 'answer' AND id < ?3
       ORDER BY id DESC LIMIT 1`
    ).bind(uid, last.card_id, last.id).first();
    const card = await env.DB.prepare(`SELECT term, trans FROM cards WHERE id = ?`).bind(last.card_id).first();

    // Replay the card's history without the mistaken answer.
    const { results: history } = await env.DB.prepare(
      `SELECT rating, created_at FROM events
       WHERE user_id = ?1 AND card_id = ?2 AND kind = 'answer' AND id <> ?3 ORDER BY id`
    ).bind(uid, last.card_id, last.id).all();

    let state = null;
    for (const h of history) state = schedule(state, h.rating ?? 3, new Date(h.created_at));

    await env.DB.batch([
      env.DB.prepare(`DELETE FROM events WHERE id = ?`).bind(last.id),
      state
        ? env.DB.prepare(
            `UPDATE user_cards SET stability=?, difficulty=?, reps=?, lapses=?, state=?, due=?, last_review=?
             WHERE user_id=? AND card_id=?`
          ).bind(state.stability, state.difficulty, state.reps, state.lapses, state.state,
                 state.due, state.last_review, uid, last.card_id)
        : env.DB.prepare(`DELETE FROM user_cards WHERE user_id = ? AND card_id = ?`).bind(uid, last.card_id),
    ]);

    await tg(env, 'sendMessage', {
      chat_id: chat,
      text: `↩️ *Undone* — ${card?.term ?? last.card_id}\n\n` +
            (state
              ? `Back to where it was ${prev ? 'before that answer' : 'when introduced'}, due ${state.due.slice(0, 10)}.`
              : `The card is new again.`),
      parse_mode: 'Markdown',
    });
    return;
  }

  if (text.startsWith('/pause')) {
    await env.DB.prepare(`UPDATE users SET active = 0 WHERE id = ?`).bind(uid).run();
    await tg(env, 'sendMessage', { chat_id: chat, text: 'Paused. Come back with /resume.' });
    return;
  }

  if (text.startsWith('/resume')) {
    await env.DB.prepare(
      `UPDATE users SET active = 1, paused_until = NULL, miss_streak = 0 WHERE id = ?`
    ).bind(uid).run();
    await tg(env, 'sendMessage', { chat_id: chat, text: 'Back on track 🦜' });
    return;
  }

  if (text.startsWith('/course')) {
    const map = await courseMap(env, uid);
    let out = `🎓 *${map.title}*\n${map.done} of ${map.total} lessons done\n`;
    const rows = [];
    for (const m of map.modules) {
      out += `\n*${m.title}*\n_${m.blurb}_\n`;
      for (const l of m.lessons) {
        const mark = l.state === 'done' ? '✅' : l.state === 'open' ? '▶️' : '🔒';
        out += `${mark} ${l.title}\n`;
        if (l.state === 'open') {
          rows.push([{ text: `▶️ ${l.title}`, callback_data: `lesson:${l.id}` }]);
        }
      }
    }
    out += `\n_Each lesson is a scene with a goal. Finish the goal and the next one opens._`;
    await tg(env, 'sendMessage', {
      chat_id: chat, text: out, parse_mode: 'Markdown',
      ...(rows.length ? { reply_markup: { inline_keyboard: rows.slice(0, 6) } } : {}),
    });
    return;
  }

  if (text.startsWith('/talk')) {
    if (!env.GROQ_API_KEY) {
      await tg(env, 'sendMessage', { chat_id: chat, text: 'The voice coach is not connected yet: GROQ_API_KEY is missing.' });
      return;
    }
    const active = await env.DB.prepare(`SELECT * FROM dialog WHERE user_id = ?`).bind(uid).first();
    if (active) {
      await tg(env, 'sendMessage', { chat_id: chat, text: 'A dialog is already running — reply with a voice message. End it with /stop.' });
      return;
    }
    const user = await getUser(env, uid);
    const rows = [];
    for (const c of (user?.courses ?? 'pt').split(',').filter((c) => SCENARIOS[c])) {
      const buttons = Object.entries(SCENARIOS[c]).map(([key, s]) => ({
        text: `${COURSES[c].flag} ${s.label}`, callback_data: `t:${c}:${key}`,
      }));
      for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    }
    await tg(env, 'sendMessage', {
      chat_id: chat, text: '🎭 Pick a scene — then we talk in voice messages:',
      reply_markup: { inline_keyboard: rows },
    });
    return;
  }

  if (text.startsWith('/delete')) {
    // Two steps on purpose: one stray tap must not wipe a year of reviews.
    if (text.trim() !== '/delete confirm') {
      await tg(env, 'sendMessage', {
        chat_id: chat,
        text: '🗑 *Delete everything?*\n\nThis removes your profile, your review ' +
              'history, the cards you added and every paired device. The shared ' +
              'deck stays — it belongs to nobody.\n\nSend `/delete confirm` to go ' +
              'ahead, or `/export` first to keep a copy.',
        parse_mode: 'Markdown',
      });
      return;
    }
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM user_cards WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM events WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM dialog WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM tr_last WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM mistakes WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM course_progress WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM cards WHERE owner = ?`).bind(String(uid)),
      env.DB.prepare(`DELETE FROM devices WHERE user_id = ?`).bind(uid),
      env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(uid),
    ]);
    await tg(env, 'sendMessage', {
      chat_id: chat,
      text: 'Done — everything of yours is gone. /start begins again from zero.',
    });
    return;
  }

  if (text.startsWith('/stop')) {
    const session = await env.DB.prepare(`SELECT * FROM dialog WHERE user_id = ?`).bind(uid).first();
    if (!session) {
      await tg(env, 'sendMessage', { chat_id: chat, text: 'No active dialog. Start one with /talk.' });
      return;
    }
    await env.DB.prepare(`DELETE FROM dialog WHERE user_id = ?`).bind(uid).run();
    const history = JSON.parse(session.messages);
    if (history.filter((m) => m.role === 'user').length === 0) {
      await tg(env, 'sendMessage', { chat_id: chat, text: 'Dialog closed.' });
      return;
    }
    try {
      const { summary, mistakes } = await coachRecap(env, history);
      let out = '🏁 *Recap*';
      if (summary) out += `\n\n${summary}`;
      if (mistakes.length) {
        out += '\n\n*What to fix*';
        for (const m of mistakes) {
          out += `\n\n❌ ${m.wrong}\n✅ *${m.right}*`;
          if (m.why) out += `\n_${m.why}_`;
        }
        // The phrase you fumbled while actually speaking is the best possible
        // review candidate, so it is one tap from the queue.
        await env.DB.prepare(
          `INSERT INTO tr_last (user_id, course, term, trans, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET course = excluded.course, term = excluded.term,
             trans = excluded.trans, note = excluded.note, created_at = excluded.created_at`
        ).bind(uid, session.course, JSON.stringify(mistakes), 'coach-mistakes', '', now()).run();
      }
      await tg(env, 'sendMessage', {
        chat_id: chat, text: out, parse_mode: 'Markdown',
        ...(mistakes.length ? { reply_markup: { inline_keyboard: [[
          { text: `➕ Add ${mistakes.length} correction${mistakes.length > 1 ? 's' : ''} to deck`, callback_data: 'fixadd' },
        ]] } } : {}),
      });
    } catch (e) {
      await tg(env, 'sendMessage', { chat_id: chat, text: 'Dialog closed (recap failed: ' + e.message.slice(0, 80) + ')' });
    }
    return;
  }

  if (text.startsWith('/link')) {
    // Pairing code for the mobile app: same D1, same progress.
    const token = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO devices (token, user_id, label, created_at) VALUES (?, ?, 'mobile', ?)`
    ).bind(token, uid, now()).run();
    await tg(env, 'sendMessage', {
      chat_id: chat,
      text: `📱 *Pair your app*\n\nPaste this into PapaGaio mobile:\n\n\`${token}\`\n\n` +
            `_Your progress stays in sync: start a card on the phone, finish it here._\n` +
            `Anyone with this code can read your deck — keep it to yourself.`,
      parse_mode: 'Markdown',
    });
    return;
  }

  if (text.startsWith('/stats')) {
    const st = await buildStats(env, uid);
    const user = await getUser(env, uid);
    const t = st.totals;

    let out = `📊 *Progress*\n`;
    out += `\nLearned: *${t.learned}* of ${t.pt_words + t.en_words} words`;
    if (t.drills) out += ` (+${st.units.find((u) => u.unit === 'gramatica')?.learned ?? 0} of ${t.drills} drills)`;
    out += `\nDue now: *${t.due_now}*`;
    if (st.retention_30d !== null) out += `\nCorrect over 30 days: *${st.retention_30d}%* of ${t.answers} answers`;

    // Load ahead. Knowing Thursday is heavy is actionable.
    if (st.forecast.length) {
      const peak = Math.max(...st.forecast.map((f) => f.n));
      out += `\n\n*Coming up*`;
      for (const f of st.forecast.slice(0, 7)) {
        const d = new Date(f.day + 'T12:00:00Z');
        const label = d.toLocaleDateString('en-GB', { weekday: 'short' });
        const bar = '▰'.repeat(Math.max(1, Math.round((10 * f.n) / peak)));
        out += `\n${label} ${bar} ${f.n}`;
      }
    }

    if (st.by_exercise.length) {
      out += `\n\n*By exercise*`;
      for (const e of st.by_exercise) out += `\n${e.exercise}: ${e.pct}% of ${e.n}`;
    }

    // A proxy, and labelled as one — it is a reading of your own answers, not
    // a prediction of an exam nobody here has sat.
    const c = st.ciple;
    out += `\n\n🇵🇹 *CIPLE A2 readiness* — rough proxy`;
    out += `\nVocabulary ${bar10(c.vocabulary)} ${c.words_learned}/${c.words_target}`;
    if (c.grammar !== null) out += `\nGrammar ${bar10(c.grammar)} ${c.grammar}%`;
    if (c.listening !== null) out += `\nListening ${bar10(c.listening)} ${c.listening}%`;
    if (c.production !== null) out += `\nProduction ${bar10(c.production)} ${c.production}%`;

    if (st.weakest.length) {
      out += `\n\n*Giving you trouble*`;
      for (const w of st.weakest.slice(0, 5)) {
        out += `\n${w.term} — ${w.trans} _(${w.lapses}✗)_`;
      }
    }

    for (const co of (user?.courses ?? 'pt').split(',').filter((x) => COURSES[x])) {
      const us = await unitStats(env, uid, co);
      if (!us.length) continue;
      out += `\n\n${COURSES[co].flag} *Units*`;
      let locked = false;
      for (let i = 0; i < us.length; i++) {
        if (i > 0 && us[i - 1].key !== 'gramatica' && us[i - 1].started / us[i - 1].total < 0.7) locked = true;
        const filled = Math.round((8 * us[i].started) / us[i].total);
        out += `\n${locked ? '🔒' : ''}${us[i].label} ${'▰'.repeat(filled)}${'▱'.repeat(8 - filled)} ${us[i].started}/${us[i].total}`;
      }
    }

    out += `\n\n_Full picture: azenha.ai/papagaio/progress_`;
    await tg(env, 'sendMessage', { chat_id: chat, text: out, parse_mode: 'Markdown' });
    return;
  }

  if (text.startsWith('/')) return; // unknown command — stay quiet

  // A card waiting for a typed answer claims the message before the translator does.
  const typing = await env.DB.prepare(`SELECT * FROM pending WHERE user_id = ?`).bind(uid).first();
  if (['type', 'dictation', 'cloze', 'drill'].includes(typing?.exercise)) {
    return checkTyped(env, msg, typing);
  }

  // Anything else is a translation request. This is the point of the product:
  // a translator that never slips into Brazilian, wired straight into the deck.
  await handleTranslation(env, uid, chat, text, msg.from);
}

// ---------- Madeirense ----------

const MADEIRA_ALL = [...new Map(Object.values(MADEIRA).flat().map((e) => [e.i, e])).values()];

/** One Madeiran entry as a message block, in the reader's language. */
function madeiraBlock(e, ui) {
  const strip = (x) => String(x ?? '').replace(/[*_`[\]]/g, '');
  const meaning = ui === 'ru' ? e.ru : ui === 'pt' ? e.d : e.e;
  return `*${strip(e.t)}*` + (e.lo ? ` _(${L(ui, S.uncertain)})_` : '') +
    `\n${strip(meaning)}` +
    (ui !== 'pt' && e.d ? `\n_«${strip(e.d)}»_` : '');
}

async function sendMadeira(env, chatId, ui, q) {
  const hits = q ? (MADEIRA[fold(q)] ?? []) : [MADEIRA_ALL[Math.floor(Math.random() * MADEIRA_ALL.length)]];
  if (!hits.length) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: L(ui, S.madeiraNone) });
    return;
  }
  await tg(env, 'sendMessage', {
    chat_id: chatId,
    parse_mode: 'Markdown',
    text: `${L(ui, S.madeiraIntro)}\n\n` + hits.slice(0, 3).map((e) => madeiraBlock(e, ui)).join('\n\n') +
      `\n\n_${L(ui, S.madeiraSource)}_`,
    reply_markup: { inline_keyboard: [[
      { text: L(ui, S.madeiraMore), callback_data: 'mad:any' },
      { text: '🌍 azenha.ai', url: 'https://azenha.ai/papagaio/madeirense/' },
    ]] },
  });
}

async function handleTranslation(env, uid, chatId, text, from) {
  if (!env.GROQ_API_KEY) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: 'The translator needs GROQ_API_KEY to be set.' });
    return;
  }
  await tg(env, 'sendChatAction', { chat_id: chatId, action: 'typing' });

  // The app's rule: Portuguese into the reader's language, anything else into
  // Portuguese — unless /settings fixed where translations go.
  const user = await getUser(env, uid);
  const ui = botUi(user, from);
  const { direction, same } = botDirection(user);

  let t;
  try {
    t = await translate(env, text, direction, ui, { same });
  } catch (e) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: 'Translation failed: ' + e.message.slice(0, 120) });
    return;
  }

  // Corrections feed the ledger; at three sightings a mistake becomes a card.
  if (t.corrections?.length) {
    await recordMistakes(env, uid, t.corrections, 'translate').catch(() => {});
  }

  // The learner's target is always the non-English side.
  // Whichever side is Portuguese is the side worth learning; when neither is
  // (en->ru through the switcher), the output is still the answer.
  const ptIsOutput = !t.direction.startsWith('pt->');
  const term = ptIsOutput ? t.translation : t.source;
  const trans = ptIsOutput ? t.source : t.translation;

  await env.DB.prepare(
    `INSERT INTO tr_last (user_id, course, term, trans, note, created_at) VALUES (?, 'pt', ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET term = excluded.term, trans = excluded.trans,
       note = excluded.note, created_at = excluded.created_at`
  ).bind(uid, term, trans, t.note ?? '', now()).run();

  // Short queries get the dictionary riding along: the same lexicon articles
  // and real sentences the site and the app answer with — straight from D1,
  // no extra model call. A one-word ask deserves more than a one-word answer.
  let extra = '';
  try {
    const clean = term.replace(/^([oa]s? |um |uma )/i, '').trim();
    if (clean && clean.split(/\s+/).length <= 2) {
      const strip = (s) => String(s ?? '').replace(/[*_`[\]]/g, '');
      const w = fold(clean);
      const { results: hits } = await env.DB.prepare(
        `SELECT term, trans, trans_ru, pos, gender FROM cards INDEXED BY idx_cards_owner_fold
         WHERE owner = 'lex' AND fold >= ?1 AND fold < ?2 AND course = 'pt'
         ORDER BY freq LIMIT 2`
      ).bind(w, `${w}!`).all();
      for (const h of hits ?? []) {
        const lv = WORD_LEVELS[fold(h.term)];
        const fm = FORMS[h.term];
        const formsLine = fm ? [fm.pl && `pl. ${fm.pl}`, fm.f && `f. ${fm.f}`].filter(Boolean).join(' · ') : '';
        extra += `\n\n📖 *${strip(h.term)}*` + (lv ? ` · ${lv}` : '') +
          (h.gender ? ` (${h.gender})` : '') + (h.pos ? ` — _${strip(h.pos)}_` : '') +
          `\n${strip(ui === 'ru' && h.trans_ru ? h.trans_ru : h.trans).slice(0, 160)}` +
          (formsLine ? `\n_${strip(formsLine)}_` : '');
      }
      // The example index names the sentences; D1 reads just those rows. The
      // instr() scan stays only for a Worker without the index (local dev).
      const exs = await exampleRows(env, 'pt-en', [w, `${w}s`], 2).catch(() => [])
        ?? (await env.DB.prepare(
          `SELECT src, dst FROM examples WHERE pair = 'pt-en'
             AND (instr(' '||fold||' ', ?1) > 0 OR instr(' '||fold||' ', ?2) > 0)
           ORDER BY via IS NOT NULL, length(src) LIMIT 2`
        ).bind(` ${w} `, ` ${w}s `).all()).results;
      exs.splice(2);
      if (exs?.length) {
        extra += '\n';
        for (const e of exs) extra += `\n💬 ${strip(e.src)} — _${strip(e.dst)}_`;
      }
      if (findVerb(clean)) {
        extra += `\n\n${L(ui, S.everyTense)}: azenha.ai/papagaio/verbs/`;
      }
      // The island's own sense of the word, from the 1950 dictionary.
      const mad = MADEIRA[w] ?? [];
      if (mad.length) {
        extra += `\n\n${L(ui, S.onMadeira)}\n` + mad.slice(0, 2).map((e) => madeiraBlock(e, ui)).join('\n');
      }
    }
  } catch { /* the dictionary block is a bonus, never a blocker */ }

  await tg(env, 'sendMessage', {
    chat_id: chatId,
    text: formatTranslation(t, ui) + extra,
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [[{ text: L(ui, S.learn), callback_data: 'add' }, { text: L(ui, S.listen), callback_data: 'say' }]] },
  });
}

function courseKeyboard() {
  return {
    inline_keyboard: [[
      { text: '🇵🇹 Português', callback_data: 'c:pt' },
      { text: '🇬🇧 English', callback_data: 'c:en' },
      { text: '🦜 Both', callback_data: 'c:pt,en' },
    ]],
  };
}

// ---------- Voice messages ----------

async function handleVoice(msg, env) {
  const uid = msg.from.id;
  const chatId = msg.chat.id;
  if (!env.GROQ_API_KEY) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: 'Speech recognition is not connected yet: GROQ_API_KEY is missing.' });
    return;
  }
  if ((msg.voice.duration ?? 0) > 60) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: 'Too long — up to 60 seconds, se faz favor 🦜' });
    return;
  }

  const session = await env.DB.prepare(`SELECT * FROM dialog WHERE user_id = ?`).bind(uid).first();
  if (session) return dialogTurn(env, msg, session);

  const pending = await env.DB.prepare(`SELECT * FROM pending WHERE user_id = ?`).bind(uid).first();
  if (pending?.exercise === 'voice') return pronunciationCheck(env, msg, pending);

  await tg(env, 'sendMessage', {
    chat_id: chatId,
    text: 'I listen to voice messages in a dialog (/talk) or when I ask you to pronounce a word.',
  });
}

async function pronunciationCheck(env, msg, pending) {
  const uid = msg.from.id;
  const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?`).bind(pending.card_id).first();
  const bytes = await tgFile(env, msg.voice.file_id);
  const heard = await transcribe(env, bytes, card.course);

  const norm = (s) => s.toLowerCase().replace(/[.,!?;:¿¡"'«»…-]/g, ' ').replace(/\s+/g, ' ').trim();
  const said = norm(heard);
  const want = norm(card.term);
  // Substring matching used to pass anything: "sim" lives inside "assim que
  // possível", so a mis-heard sentence scored a clean hit and the learner was
  // told they nailed a word they never said. Match whole words only, and only
  // when the take is about as long as the target — a whole spoken sentence
  // that happens to contain the word is not a pronunciation of that word.
  const words = said.split(' ');
  const wantWords = want.split(' ');
  const containsWhole = wantWords.every((w) => words.includes(w));
  const exact = said === want;
  const ok = exact || (containsWhole && words.length <= wantWords.length + 2);
  // One letter off, accents included: heard as a real attempt, not a hit.
  const near = !ok && levenshtein(said, want) <= 1;
  const grade = ok ? 3 : near ? 2 : 1;

  const uc = await env.DB.prepare(`SELECT * FROM user_cards WHERE user_id = ? AND card_id = ?`).bind(uid, card.id).first();
  const ns = schedule(uc, grade);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE user_cards SET stability=?, difficulty=?, reps=?, lapses=?, state=?, due=?, last_review=? WHERE user_id=? AND card_id=?`
    ).bind(ns.stability, ns.difficulty, ns.reps, ns.lapses, ns.state, ns.due, ns.last_review, uid, card.id),
    env.DB.prepare(
      `INSERT INTO events (user_id, card_id, kind, exercise, rating, correct, created_at) VALUES (?, ?, 'answer', 'voice', ?, ?, ?)`
    ).bind(uid, card.id, grade, ok ? 1 : 0, now()),
    env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(uid),
    env.DB.prepare(`UPDATE users SET miss_streak = 0 WHERE id = ?`).bind(uid),
  ]);

  const text = ok
    ? `✅ Clean! I heard: "${heard}"`
    : near
      ? `👌 Almost — I heard: "${heard}"\nTarget: *${card.term}*\nOne sound away; it comes back soon.`
      : `🤏 I heard: "${heard}"\nTarget: *${card.term}*\nThe word comes back today — let's try again.`;
  await tg(env, 'sendMessage', { chat_id: msg.chat.id, text, parse_mode: 'Markdown', reply_markup: NEXT_ROW });
}

async function dialogTurn(env, msg, session) {
  const chatId = msg.chat.id;
  const course = session.course;
  const bytes = await tgFile(env, msg.voice.file_id);
  const heard = await transcribe(env, bytes, course);
  if (!heard) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: "Didn't catch that — say it again?" });
    return;
  }

  const { reply, note, history } = await coachTurn(env, {
    userId: session.user_id,
    course,
    scenario: session.scenario,
    level: session.level,
    history: JSON.parse(session.messages),
    said: heard,
  });

  await env.DB.batch([
    env.DB.prepare(`UPDATE dialog SET messages = ? WHERE user_id = ?`)
      .bind(JSON.stringify(history), session.user_id),
    env.DB.prepare(`INSERT INTO events (user_id, kind, exercise, created_at) VALUES (?, 'voice', 'talk', ?)`)
      .bind(session.user_id, now()),
  ]);

  let caption = `🗣 ${reply}`;
  if (note) caption += `\n\n✏️ ${note}`;

  // A lesson says what you are trying to do, so it has to say when you did it.
  let finished = null;
  const lesson = session.lesson ? lessonById(session.lesson) : null;
  if (lesson) {
    const { met, done } = await checkGoal(env, lesson, history);
    caption += '\n\n' + lesson.must
      .map((m, i) => `${met.includes(i) ? '☑' : '☐'} ${m}`)
      .join('\n');
    if (done) {
      await completeLesson(env, msg.from.id, lesson.id);
      await env.DB.prepare(`DELETE FROM dialog WHERE user_id = ?`).bind(msg.from.id).run();
      finished = lesson;
    }
  }
  try {
    const audio = await synthesize(reply, course);
    await tgVoice(env, chatId, audio, caption);
  } catch (e) {
    console.log('tts fallback:', e.message);
    await tg(env, 'sendMessage', { chat_id: chatId, text: caption });
  }

  if (finished) {
    const map = await courseMap(env, msg.from.id);
    const next = map.modules.flatMap((m) => m.lessons).find((l) => l.id === map.next);
    await tg(env, 'sendMessage', {
      chat_id: chatId,
      text: `🎓 *${finished.title}* — done.\n\n${map.done} of ${map.total} lessons complete.` +
            (next ? `\n\nNext up: *${next.title}*\n_${next.goal}_` : `\n\nThat is the whole course.`),
      parse_mode: 'Markdown',
      ...(next ? { reply_markup: { inline_keyboard: [[
        { text: `▶️ ${next.title}`, callback_data: `lesson:${next.id}` },
      ]] } } : {}),
    });
  }
}


/** Inline mode: `@papagaio_ebot obrigado` typed inside any conversation.
 *
 *  This is where a translator earns its place — mid-sentence with a Portuguese
 *  landlord, without leaving the chat to go and ask a different app. Telegram
 *  gives about ten seconds before it drops the query, which is why the answer
 *  is one article and not a dictionary. */
async function handleInline(q, env) {
  const text = (q.query ?? '').trim().slice(0, 200);
  if (text.length < 2) {
    await tg(env, 'answerInlineQuery', {
      inline_query_id: q.id,
      results: JSON.stringify([]),
      cache_time: 5,
      button: JSON.stringify({ text: 'Type a word to translate', start_parameter: 'inline' }),
    });
    return;
  }

  // The same rule as a chat message, from the Telegram app's language alone:
  // an inline query is typed fast and often, not worth a D1 read for /settings.
  const ui = botUi(null, q.from);
  let t;
  try {
    t = await translate(env, text, 'auto->pt', ui);
  } catch {
    await tg(env, 'answerInlineQuery', { inline_query_id: q.id, results: JSON.stringify([]), cache_time: 5 });
    return;
  }

  const extra = (t.senses ?? [])
    .slice(0, 2)
    .map((sn) => (sn.synonyms ?? []).join(', '))
    .filter(Boolean)
    .join(' · ');

  await tg(env, 'answerInlineQuery', {
    inline_query_id: q.id,
    // Cached per query by Telegram itself: the same word asked twice in a
    // minute costs one model call, not two.
    cache_time: 60,
    results: JSON.stringify([
      {
        type: 'article',
        id: 'tr',
        title: t.translation,
        description: [t.note, extra].filter(Boolean).join(' — ').slice(0, 120) || text,
        input_message_content: { message_text: t.translation },
      },
      {
        type: 'article',
        id: 'full',
        title: `${t.translation} — with the explanation`,
        description: 'Sends the translation plus what a Brazilian would say differently',
        input_message_content: {
          message_text: formatTranslation(t, ui),
          parse_mode: 'Markdown',
        },
      },
    ]),
  });
}


/** Today's island news, written for a learner. */
async function sendBulletin(env, chatId, level, helper = 'English') {
  const data = await getBulletin(env, { level, helper }).catch(() => null);
  if (!data) {
    await tg(env, 'sendMessage', { chat_id: chatId, text: 'The bulletin is not ready — try again in a minute.' });
    return;
  }

  const words = (data.words ?? []).map((w) => `• *${w.pt}* — ${w.gloss}`).join('\n');
  // The sources are named, always: we write from their headlines, and a
  // bulletin that hides where the news came from is not a bulletin.
  const src = (data.sources ?? []).slice(0, 3).map((x) => x.title).join(' · ');

  await tg(env, 'sendMessage', {
    chat_id: chatId,
    parse_mode: 'Markdown',
    disable_web_page_preview: true,
    text: `📰 *${data.day}* · ${data.level.toUpperCase()}\n\n${data.text}` +
          (words ? `\n\n*Words worth keeping*\n${words}` : '') +
          (src ? `\n\n_Fonte: JM-Madeira — ${src}_` : ''),
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'A2', callback_data: 'news:a2' },
          { text: 'B1', callback_data: 'news:b1' },
          { text: 'B2', callback_data: 'news:b2' },
        ],
        [
          { text: '🔊 Listen', callback_data: `newsay:${data.level}` },
          { text: '➕ Learn these words', callback_data: `newsadd:${data.level}` },
        ],
      ],
    },
  });
}

// ---------- Button answers ----------

async function handleCallback(cb, env) {
  const uid = cb.from.id;
  const data = cb.data ?? '';

  if (data === 'noop') {
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    return;
  }

  // /settings: interface language and where translations go.
  if (data.startsWith('ui:') || data.startsWith('to:')) {
    const [kind, v] = data.split(':');
    const col = kind === 'ui' ? 'ui' : 'tr_to';
    const value = UI_LANGS.includes(v) ? v : null; // 'to:auto' clears it
    await env.DB.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).bind(value, uid).run();
    const user = await getUser(env, uid);
    const ui = botUi(user, cb.from);
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: L(ui, S.saved) });
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id, message_id: cb.message.message_id,
      text: L(ui, S.settingsTitle), parse_mode: 'Markdown',
      reply_markup: settingsKeyboard(user, ui),
    });
    return;
  }

  if (data === 'mad:any') {
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    const user = await getUser(env, uid);
    await sendMadeira(env, cb.message.chat.id, botUi(user, cb.from), '');
    return;
  }

  // Placement: everything below the chosen rank is booked as known.
  if (data.startsWith('lv:')) {
    const key = data.slice(3);
    if (!START_LEVELS.some((l) => l.key === key)) return;
    const user = await getUser(env, uid);
    const course = user ? pickCourse(user) : 'pt';
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    const { label, known } = await applyLevel(env, uid, course, key);
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id, message_id: cb.message.message_id,
      text: known
        ? `*Starting at ${label}.*\n\n${known} words booked as known — they come back over the next few weeks so I can check I believed you.\n\nNext card: /now`
        : `*Starting at ${label}* — from the top, nothing skipped.\n\nNext card: /now`,
      parse_mode: 'Markdown',
    });
    return;
  }

  // The bulletin: another level, the audio, or its words into the deck.
  if (data.startsWith('news:') || data.startsWith('newsay:') || data.startsWith('newsadd:')) {
    const [kind, level] = data.split(':');
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    // The word list in the reader's own language, as in the app.
    const helper = botUi(await getUser(env, uid), cb.from) === 'ru' ? 'Russian' : 'English';
    if (kind === 'news') {
      await sendBulletin(env, cb.message.chat.id, level, helper);
      return;
    }
    const b = await getBulletin(env, { level, helper }).catch(() => null);
    if (!b) return;

    if (kind === 'newsay') {
      // Telegram caps a voice note, and a three-minute bulletin is longer than
      // the synthesiser will return in one piece — the first item is the part
      // people actually replay anyway.
      const head = b.text.split(/\n\s*\n/).slice(0, 2).join('\n\n').slice(0, 900);
      try {
        const audio = await synthesize(head, 'pt');
        await tgVoice(env, cb.message.chat.id, audio, `📰 ${b.day} · ${b.level.toUpperCase()}`);
      } catch {
        await tg(env, 'sendMessage', { chat_id: cb.message.chat.id, text: 'No voice right now — try again shortly.' });
      }
      return;
    }

    // Its words, into the deck, with the bulletin sentence they came from.
    let added = 0;
    for (const w of (b.words ?? []).slice(0, 10)) {
      const term = w.pt.trim();
      if (!term) continue;
      const exists = await env.DB.prepare(
        `SELECT 1 FROM cards WHERE owner = ?1 AND LOWER(term) = LOWER(?2)`
      ).bind(String(uid), term).first();
      if (exists) continue;
      const id = `u${uid.toString(36)}-${Date.now().toString(36)}-${added}`;
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO cards (id, course, term, trans, note, tags, freq, owner)
           VALUES (?1, 'pt', ?2, ?3, ?4, '["news"]', 100000, ?5)`
        ).bind(id, term, w.gloss ?? '', `From the bulletin of ${b.day}`, String(uid)),
        env.DB.prepare(`INSERT INTO user_cards (user_id, card_id, due) VALUES (?1, ?2, ?3)`)
          .bind(uid, id, now()),
      ]);
      added += 1;
    }
    await tg(env, 'sendMessage', {
      chat_id: cb.message.chat.id,
      text: added
        ? `➕ ${added} word${added === 1 ? '' : 's'} added — they come back on the usual schedule.`
        : 'You already have all of those.',
    });
    return;
  }

  // Continue the session without a command.
  if (data === 'next' || data === 'stop') {
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    await tg(env, 'editMessageReplyMarkup', {
      chat_id: cb.message.chat.id, message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    if (data === 'stop') {
      await tg(env, 'sendMessage', {
        chat_id: cb.message.chat.id,
        text: 'Right — I keep the schedule. The next card comes at your usual slot, or say /now.',
      });
      return;
    }
    const user = await getUser(env, uid);
    if (user) {
      const sent = await sendExercise(env, user);
      if (!sent) {
        await tg(env, 'sendMessage', {
          chat_id: cb.message.chat.id,
          text: 'Nothing due right now — all caught up for today 🎉\nWant more anyway? /drill',
        });
      }
    }
    return;
  }

  if (data.startsWith('c:')) {
    const courses = data.slice(2);
    await env.DB.prepare(`UPDATE users SET courses = ? WHERE id = ?`).bind(courses, uid).run();
    const names = courses.split(',').map((c) => COURSES[c].flag + ' ' + COURSES[c].name).join(' + ');
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: `Learning: ${names}.\nThe first card arrives at the next slot, or hit /now.`,
    });
    return;
  }

  // Scenario picked → offer difficulty levels.
  if (data.startsWith('t:')) {
    const [, course, key] = data.split(':');
    const scen = SCENARIOS[course]?.[key];
    if (!scen) return;
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: `🎭 ${COURSES[course].flag} ${scen.label}\nHow should the coach speak?`,
      reply_markup: {
        inline_keyboard: Object.entries(LEVELS).map(([lk, l]) => [
          { text: l.label, callback_data: `l:${course}:${key}:${lk}` },
        ]),
      },
    });
    return;
  }

  // Level picked → start the dialog.
  if (data.startsWith('l:')) {
    const [, course, key, level] = data.split(':');
    const scen = SCENARIOS[course]?.[key];
    if (!scen || !LEVELS[level]) return;
    await env.DB.prepare(
      `INSERT INTO dialog (user_id, course, scenario, level, messages, started_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET course = excluded.course, scenario = excluded.scenario,
         level = excluded.level, messages = excluded.messages, started_at = excluded.started_at`
    ).bind(uid, course, key, level, JSON.stringify([{ role: 'assistant', content: scen.open }]), now()).run();
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: `🎭 ${COURSES[course].flag} ${scen.label} · ${LEVELS[level].label}\nReply with voice messages. End + get a recap: /stop`,
    });
    try {
      const audio = await synthesize(scen.open, course);
      await tgVoice(env, cb.message.chat.id, audio, `🗣 ${scen.open}`);
    } catch {
      await tg(env, 'sendMessage', { chat_id: cb.message.chat.id, text: `🗣 ${scen.open}` });
    }
    return;
  }

  // Full dictionary entry under a card.
  if (data.startsWith('d:')) {
    const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?`).bind(data.slice(2)).first();
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    if (card?.entry) {
      await tg(env, 'sendMessage', {
        chat_id: cb.message.chat.id,
        text: formatEntry(card, JSON.parse(card.entry)),
        parse_mode: 'Markdown',
      });
    }
    return;
  }

  if (data === 'fixadd') {
    const last = await env.DB.prepare(
      `SELECT * FROM tr_last WHERE user_id = ? AND trans = 'coach-mistakes'`
    ).bind(uid).first();
    if (!last) {
      await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: 'Nothing left to add' });
      return;
    }
    let mistakes = [];
    try { mistakes = JSON.parse(last.term); } catch { /* ignore */ }
    const stamp = Date.now().toString(36);
    const batch = [];
    mistakes.forEach((m, i) => {
      const id = `u${uid.toString(36)}-${stamp}-${i}`;
      batch.push(env.DB.prepare(
        `INSERT INTO cards (id, course, term, trans, note, ex_t, tags, freq, owner, unit)
         VALUES (?, ?, ?, ?, ?, ?, '["mine","coach"]', 100000, ?, 'mine')`
      ).bind(id, last.course, m.right, m.why || 'from your conversation', m.why ?? '',
             `You said: ${m.wrong}`, uid));
      batch.push(env.DB.prepare(
        `INSERT INTO user_cards (user_id, card_id, due) VALUES (?, ?, ?)`
      ).bind(uid, id, now()));
    });
    batch.push(env.DB.prepare(`DELETE FROM tr_last WHERE user_id = ?`).bind(uid));
    if (batch.length) await env.DB.batch(batch);
    await tg(env, 'answerCallbackQuery', {
      callback_query_id: cb.id, text: `➕ ${mistakes.length} in your queue`,
    });
    await tg(env, 'editMessageReplyMarkup', {
      chat_id: cb.message.chat.id, message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    return;
  }

  if (data.startsWith('lesson:')) {
    const lesson = lessonById(data.slice(7));
    const scen = lesson && lessonScene(lesson);
    if (!scen) return;
    await env.DB.prepare(
      `INSERT INTO dialog (user_id, course, scenario, level, lesson, messages, started_at)
       VALUES (?, 'pt', ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET course = 'pt', scenario = excluded.scenario,
         level = excluded.level, lesson = excluded.lesson, messages = excluded.messages,
         started_at = excluded.started_at`
    ).bind(uid, lesson.scenario, scen.level, lesson.id,
           JSON.stringify([{ role: 'assistant', content: scen.open }]), now()).run();

    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    await tg(env, 'sendMessage', {
      chat_id: cb.message.chat.id,
      text: `🎓 *${lesson.title}*\n\n🎯 ${lesson.goal}\n\n` +
            lesson.must.map((m) => `☐ ${m}`).join('\n') +
            `\n\n_Reply with voice or text. /stop ends it early._`,
      parse_mode: 'Markdown',
    });
    try {
      const audio = await synthesize(scen.open, 'pt');
      await tgVoice(env, cb.message.chat.id, audio, `🗣 ${scen.open}\n_${scen.gloss ?? ''}_`);
    } catch {
      await tg(env, 'sendMessage', { chat_id: cb.message.chat.id, text: `🗣 ${scen.open}` });
    }
    return;
  }

  if (data === 'know') {
    const pending = await env.DB.prepare(`SELECT * FROM pending WHERE user_id = ?`).bind(uid).first();
    if (!pending || pending.message_id !== cb.message.message_id) {
      await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: 'That card is no longer active' });
      return;
    }
    const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?`).bind(pending.card_id).first();
    // A month out, not gone: claiming to know a word is a hypothesis, and the
    // deck should test it once rather than take it on faith.
    const due = new Date(Date.now() + 30 * 86400000).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO user_cards (user_id, card_id, stability, difficulty, reps, lapses, state, due, last_review)
         VALUES (?, ?, 30, 4, 1, 0, 2, ?, ?)
         ON CONFLICT(user_id, card_id) DO UPDATE SET stability = 30, reps = 1, state = 2, due = excluded.due`
      ).bind(uid, pending.card_id, due, now()),
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, exercise, created_at) VALUES (?, ?, 'known', 'skip', ?)`
      ).bind(uid, pending.card_id, now()),
      env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(uid),
    ]);
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: '✓ Skipped — back in a month to check' });
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: `✓ *${card?.term ?? ''}* — noted as known.\n\n` +
            `_Skip the whole topic with /skip._`,
      parse_mode: 'Markdown',
    });
    const user = await getUser(env, uid);
    if (user) await sendExercise(env, user);
    return;
  }

  // Bulk version of the same idea, one unit at a time.
  if (data.startsWith('skipunit:')) {
    const [, course, unit] = data.split(':');
    const label = (UNIT_ORDER[course] ?? []).find((u) => u.key === unit)?.label ?? unit;
    const due = new Date(Date.now() + 30 * 86400000).toISOString();
    const { results } = await env.DB.prepare(
      `SELECT id FROM cards WHERE course = ?1 AND unit = ?2 AND owner IS NULL
       AND id NOT IN (SELECT card_id FROM user_cards WHERE user_id = ?3)`
    ).bind(course, unit, uid).all();
    if (results.length) {
      await env.DB.batch(results.map((r) => env.DB.prepare(
        `INSERT INTO user_cards (user_id, card_id, stability, difficulty, reps, lapses, state, due, last_review)
         VALUES (?, ?, 30, 4, 1, 0, 2, ?, ?)
         ON CONFLICT(user_id, card_id) DO NOTHING`
      ).bind(uid, r.id, due, now())));
    }
    await tg(env, 'answerCallbackQuery', {
      callback_query_id: cb.id, text: `✓ ${results.length} skipped`,
    });
    await tg(env, 'editMessageText', {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: `✓ ${label} — ${results.length} card${results.length === 1 ? '' : 's'} marked as known.\n\n` +
            `They come back in a month as a spot check. Run /skip again for another topic.`,
    });
    return;
  }

  if (data === 'add' || data === 'say') {
    const last = await env.DB.prepare(`SELECT * FROM tr_last WHERE user_id = ?`).bind(uid).first();
    if (!last) {
      await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: 'Nothing to add' });
      return;
    }
    if (data === 'say') {
      await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
      try {
        const audio = await synthesize(last.term, last.course);
        await tgVoice(env, cb.message.chat.id, audio, `🔊 ${last.term}`);
      } catch (e) {
        await tg(env, 'sendMessage', { chat_id: cb.message.chat.id, text: 'Audio failed: ' + e.message.slice(0, 80) });
      }
      return;
    }
    // User cards live in the same table, tagged with owner so they stay private
    // and sort after the frequency deck.
    const id = `u${uid.toString(36)}-${Date.now().toString(36)}`;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cards (id, course, term, trans, note, tags, freq, owner)
         VALUES (?, ?, ?, ?, ?, '["mine"]', 100000, ?)`
      ).bind(id, last.course, last.term, last.trans, last.note ?? '', uid),
      env.DB.prepare(
        `INSERT INTO user_cards (user_id, card_id, due) VALUES (?, ?, ?)`
      ).bind(uid, id, now()),
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, created_at) VALUES (?, ?, 'add', ?)`
      ).bind(uid, id, now()),
    ]);
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: '➕ Added — it comes back for review' });
    return;
  }

  if (!data.startsWith('a:')) return;
  const chosen = parseInt(data.slice(2), 10);

  const pending = await env.DB.prepare(`SELECT * FROM pending WHERE user_id = ?`).bind(uid).first();
  if (!pending || pending.message_id !== cb.message.message_id) {
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: 'This card is no longer active' });
    return;
  }

  const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?`).bind(pending.card_id).first();
  const correct = chosen === pending.correct_idx;
  const grade = correct ? 3 : 1;
  const latency = Date.now() - new Date(pending.sent_at).getTime();

  const uc = await env.DB.prepare(
    `SELECT * FROM user_cards WHERE user_id = ? AND card_id = ?`
  ).bind(uid, card.id).first();
  const ns = schedule(uc, grade);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO user_cards (user_id, card_id, stability, difficulty, reps, lapses, state, due, last_review)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, card_id) DO UPDATE SET
         stability = excluded.stability, difficulty = excluded.difficulty,
         reps = excluded.reps, lapses = excluded.lapses, state = excluded.state,
         due = excluded.due, last_review = excluded.last_review`
    ).bind(uid, card.id, ns.stability, ns.difficulty, ns.reps, ns.lapses, ns.state, ns.due, ns.last_review),
    env.DB.prepare(
      `INSERT INTO events (user_id, card_id, kind, exercise, rating, correct, latency_ms, created_at)
       VALUES (?, ?, 'answer', ?, ?, ?, ?, ?)`
    ).bind(uid, card.id, pending.exercise, grade, correct ? 1 : 0, latency, now()),
    env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(uid),
    env.DB.prepare(`UPDATE users SET miss_streak = 0 WHERE id = ?`).bind(uid),
  ]);

  await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: correct ? '✅' : '❌' });

  const flag = COURSES[card.course].flag;
  // Say plainly whether they were right, then the answer — not just a mark.
  let result = correct
    ? `✅ *Correct*\n\n${flag} *${card.term}* — ${card.trans}`
    : `❌ *Not quite. The answer is:*\n\n${flag} *${card.term}* — ${card.trans}`;
  if (card.ex_t) result += `\n\n💬 _${card.ex_t}_`;
  if (card.note) result += `\nℹ️ ${card.note}`;
  if (!correct) result += `\n\n_You'll see this one again soon._`;

  const isCaption = ['audio', 'listen_sent', 'minpair'].includes(pending.exercise);
  const editMethod = isCaption ? 'editMessageCaption' : 'editMessageText';
  const textField = isCaption ? 'caption' : 'text';
  await tg(env, editMethod, {
    chat_id: cb.message.chat.id,
    message_id: cb.message.message_id,
    [textField]: result,
    parse_mode: 'Markdown',
    // Rich dictionary entry available → offer it.
    ...(card.entry ? { reply_markup: { inline_keyboard: [[{ text: '📖 More', callback_data: `d:${card.id}` }]] } } : {}),
  });
}

const PERSONS = ['eu', 'tu', 'ele/ela', 'nós', 'eles/elas'];
const TENSES = { presente: 'Presente', pps: 'Pretérito perfeito', imperfeito: 'Imperfeito' };

/** Renders a dictionary entry as a Telegram message. */
function formatEntry(card, e) {
  let s = `📖 *${card.term}*${card.gender ? ` (${card.gender})` : ''}\n`;

  if (e.meanings?.length) {
    s += '\n' + e.meanings.map((m, i) =>
      `${i + 1}. ${m.trans}${m.note ? ` — _${m.note}_` : ''}`).join('\n');
  }
  if (e.conj) {
    for (const [tense, name] of Object.entries(TENSES)) {
      if (!e.conj[tense]) continue;
      s += `\n\n*${name}*`;
      // A person with no form (the imperative has no eu) prints a dash, not empty backticks.
      e.conj[tense].forEach((f, i) => { s += `\n${PERSONS[i]} — ${f && f.trim() ? `\`${f}\`` : '—'}`; });
    }
  }
  if (e.collocations?.length) {
    s += '\n\n*Collocations*';
    for (const c of e.collocations) s += `\n• \`${c.t}\` — ${c.trans}`;
  }
  if (e.synonyms?.length) s += `\n\n≈ ${e.synonyms.join(', ')}`;
  if (e.grammar) s += `\n\nℹ️ ${e.grammar}`;
  if (e.lit?.length) {
    s += '\n';
    for (const l of e.lit) s += `\n💬 _${l.text}_\n   — ${l.src}`;
  }
  return s.slice(0, 4000);
}


// ---------- Cron ----------

async function tick(env) {
  const nowDate = new Date();
  // Every quarter of an hour, the cheap probes — and a message the moment
  // something changes state. Waiting for tomorrow morning to learn that the
  // site is down is not monitoring, it is a diary.
  if (env.BRIEF_BOT && nowDate.getUTCMinutes() % 15 < 5) {
    try {
      const fast = await runFastCheck(env);
      const message = await alertOnChange(env, fast);
      if (message) await alertOwner(env, message);
    } catch { /* never let the watchman stop the clock */ }
  }

  // The morning self-check, before the day's first learner arrives. Silence
  // means healthy: a message only when something is broken, plus a Monday
  // report so that a monitor which itself died cannot pass for good news.
  if (nowDate.getUTCHours() === 7 && nowDate.getUTCMinutes() < 5 && env.BRIEF_BOT) {
    try {
      const result = await runHealthCheck(env);
      if (!result.ok || nowDate.getUTCDay() === 1) await alertOwner(env, formatHealth(result));
    } catch { /* the check must never take the scheduler down with it */ }
  }

  // The island's news, written for a learner, once a morning for everyone —
  // three model calls a day rather than one per reader who asks. One try in
  // the 06:00 slot was all it had: a skipped cron run or a model that did not
  // answer left no bulletin until the first reader built one, and the 07:00
  // health check reported it missing (12 Dec 2026). Now every quarter hour
  // from 06:00 to 07:45 UTC builds the levels that are still missing — at
  // most eight tries a level a day, so a model that is down cannot spend the
  // quota.
  const utcHour = nowDate.getUTCHours();
  if ((utcHour === 6 || utcHour === 7) && nowDate.getUTCMinutes() % 15 < 5) {
    const day = lisbonDay(nowDate);
    for (const level of ['a2', 'b1', 'b2']) {
      const have = await env.DB.prepare(
        `SELECT 1 FROM bulletins WHERE day = ?1 AND level = ?2 AND course = 'pt'`
      ).bind(day, level).first().catch(() => null);
      if (have) continue;
      await buildBulletin(env, { level, day }).catch((e) => console.log(`bulletin ${level}:`, e.message));
    }
  }
  // Once a day (the first cron slot after 20:00 UTC), recurring mistakes
  // graduate into cards — they arrive with tomorrow's queue, not mid-evening.
  if (nowDate.getUTCHours() === 20 && nowDate.getUTCMinutes() < 5) {
    await promoteMistakes(env).catch(() => {});
    // The command menu is registered on /start, which means everyone who
    // signed up before a new command existed never sees it. Re-publishing it
    // daily is one API call and keeps every existing chat in step.
    await publishCommands(env).catch(() => {});
  }
  // chat_id < 0 marks an app-only account created through POST /api/device —
  // there is no Telegram chat to push into, and the app schedules its own
  // reminders on the phone anyway.
  const { results: users } = await env.DB.prepare(
    `SELECT * FROM users WHERE active = 1 AND chat_id > 0`
  ).all();

  for (const user of users ?? []) {
    if (user.paused_until && new Date(user.paused_until) > nowDate) continue;

    const hour = localHour(user.tz, nowDate);
    if (hour < user.hour_start || hour >= user.hour_end) continue;

    if (user.last_push_at &&
        nowDate - new Date(user.last_push_at) < user.interval_min * 60000) continue;

    // The previous card was ignored.
    const pending = await env.DB.prepare(`SELECT * FROM pending WHERE user_id = ?`).bind(user.id).first();
    if (pending) {
      const miss = user.miss_streak + 1;
      if (miss >= 3) {
        // Go quiet until tomorrow's window — no shaming.
        const hoursToStart = ((24 - hour + user.hour_start) % 24) || 24;
        const until = new Date(nowDate.getTime() + hoursToStart * 3600000).toISOString();
        await env.DB.batch([
          env.DB.prepare(`UPDATE users SET miss_streak = 0, paused_until = ? WHERE id = ?`).bind(until, user.id),
          env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(user.id),
          env.DB.prepare(`INSERT INTO events (user_id, kind, created_at) VALUES (?, 'miss', ?)`).bind(user.id, now()),
        ]);
        await tg(env, 'sendMessage', {
          chat_id: user.chat_id,
          text: "Looks like now isn't the time for cards — going quiet until tomorrow. Bring me back sooner: /now 🦜",
        });
        continue;
      }
      await env.DB.prepare(`UPDATE users SET miss_streak = ? WHERE id = ?`).bind(miss, user.id).run();
    }

    await sendExercise(env, user);
  }
}

// ---------- Exercises ----------

async function sendExercise(env, user, opts = {}) {
  const course = opts.unit === 'gramatica' || opts.unit === 'numeros_drill' ? 'pt' : pickCourse(user);

  // Due reviews come first — within the requested unit when one is forced.
  let card = await env.DB.prepare(
    `SELECT c.*, uc.reps AS learner_reps FROM user_cards uc JOIN cards c ON c.id = uc.card_id
     WHERE uc.user_id = ?1 AND uc.due <= ?2 AND c.course = ?3
       AND (?4 IS NULL OR c.unit = ?4)
     ORDER BY uc.due LIMIT 1`
  ).bind(user.id, now(), course, opts.unit ?? null).first();

  let isNew = false;
  if (!card && opts.unit) {
    // On-demand practice ignores the daily cap and the unlock order: asking
    // for a drill is a deliberate act, not the scheduler's doing.
    card = await nextInUnit(env, user, course, opts.unit);
    isNew = true;
  }
  if (!card && !opts.unit) {
    const intro = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM events e JOIN cards c ON c.id = e.card_id
       WHERE e.user_id = ? AND e.kind = 'intro' AND c.course = ? AND date(e.created_at) = date('now')`
    ).bind(user.id, course).first();
    if (intro.n >= user.new_per_day) return false;

    card = await pickNewCard(env, user, course);
    isNew = true;
  }
  if (!card) return false;

  // Exercise type. Difficulty is graduated by how well the card is known:
  // recognition first, production only once the word has stuck a couple of times.
  let exercise;
  const cloze = clozeFrom(card);
  if (card.pos === 'drill') {
    // A grammar drill is a production exercise by definition — picking the right
    // contraction out of four teaches nothing about producing it.
    exercise = 'drill';
  } else if (isNew) {
    exercise = 't_ru';
  } else {
    const reps = card.learner_reps ?? 0;
    const pool = ['t_ru', 'ru_t'];
    if (cloze) pool.push('cloze');
    if (card.audio) pool.push('audio');
    // Connected speech: hear the whole sentence, pick what it meant. The
    // skill that fails at a Funchal counter is never the isolated word.
    if (card.audio_ex && card.ex_trans) pool.push('listen_sent');
    // A minimal-pair card exists to be confused with its twin — so the
    // exercise is exactly that: hear one, choose between the two.
    if (card.audio && card.tags?.includes('"minpair"') && card.note) pool.push('minpair');
    if (reps >= 2) pool.push('type');
    if (reps >= 2 && card.ex_t) pool.push('dictation');
    if (env.GROQ_API_KEY && reps >= 3) pool.push('voice');
    exercise = pool[Math.floor(Math.random() * pool.length)];
  }

  // A new card supersedes the previous one — kill its buttons so the chat
  // never shows two live cards at once.
  await expirePending(env, user);

  // Pronunciation: no answer options, we wait for a voice message.
  if (exercise === 'voice') {
    const sent = await tg(env, 'sendMessage', {
      chat_id: user.chat_id,
      text: `🎤 *Say it out loud*\n\n${COURSES[card.course].flag} *${card.term}* — ${card.trans}\n\n` +
            `_Hold the 🎤 button at the bottom right and say the word. I'll tell you what I heard._`,
      parse_mode: 'Markdown',
    });
    if (!sent?.ok) return false;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO pending (user_id, card_id, exercise, correct_idx, message_id, sent_at)
         VALUES (?, ?, 'voice', NULL, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET card_id = excluded.card_id, exercise = excluded.exercise,
           correct_idx = NULL, message_id = excluded.message_id, sent_at = excluded.sent_at`
      ).bind(user.id, card.id, sent.result.message_id, now()),
      env.DB.prepare(`UPDATE users SET last_push_at = ? WHERE id = ?`).bind(now(), user.id),
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, exercise, created_at) VALUES (?, ?, 'push', 'voice', ?)`
      ).bind(user.id, card.id, now()),
    ]);
    return true;
  }

  // Typed production: no options, we wait for text. Dictation hears a whole
  // sentence — connected speech is the thing single words never teach.
  if (exercise === 'type' || exercise === 'dictation' || exercise === 'cloze' || exercise === 'drill') {
    let sent;
    let extra = null;
    if (exercise === 'drill') {
      const hint = card.trans === 'ser or estar?'
        ? '_ser or estar?_'
        : `_${card.trans}_`;
      sent = await tg(env, 'sendMessage', {
        chat_id: user.chat_id,
        text: `📐 *Grammar*\n\n🇵🇹 ${card.ex_t}\n\n${hint}\n\n_Type the missing form._`,
        parse_mode: 'Markdown',
      });
    } else if (exercise === 'cloze') {
      // Half the time, a sentence somebody actually said instead of ours.
      const tat = Math.random() < 0.5 ? await tatoebaFor(env, card) : null;
      if (tat?.found) {
        extra = { kind: 'cloze', answer: tat.found, dst: tat.dst };
        const gapped = tat.src.slice(0, tat.at) + '_'.repeat(Math.max(tat.found.length, 4)) + tat.src.slice(tat.at + tat.found.length);
        sent = await tg(env, 'sendMessage', {
          chat_id: user.chat_id,
          text: `🧩 *Fill the gap*\n\n${COURSES[card.course].flag} ${gapped}\n\n_${tat.dst}_\n\n` +
                `_Type the missing word. Accents optional._`,
          parse_mode: 'Markdown',
        });
      } else {
        sent = await tg(env, 'sendMessage', {
          chat_id: user.chat_id,
          text: `🧩 *Fill the gap*\n\n${COURSES[card.course].flag} ${cloze.sentence}\n\n` +
                (card.ex_trans ? `_${card.ex_trans}_\n\n` : '') +
                `_Type the missing word. Accents optional._`,
          parse_mode: 'Markdown',
        });
      }
    } else if (exercise === 'dictation') {
      const tat = Math.random() < 0.5 ? await tatoebaFor(env, card) : null;
      const line = tat?.src ?? card.ex_t;
      try {
        const audio = await synthesize(line, card.course);
        if (tat) extra = { kind: 'dictation', src: tat.src, dst: tat.dst };
        sent = await tgVoice(env, user.chat_id, audio,
          `✍️ Dictation — type what you hear. Accents optional, spelling counts.`);
      } catch {
        return false; // no audio, no dictation
      }
    } else {
      sent = await tg(env, 'sendMessage', {
        chat_id: user.chat_id,
        text: `⌨️ *Write it in ${COURSES[card.course].name}*\n\n🔦 \`${card.trans}\`\n\n` +
              `_Type your answer as a message. Accents optional._`,
        parse_mode: 'Markdown',
      });
    }
    if (!sent?.ok) return false;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO pending (user_id, card_id, exercise, correct_idx, message_id, sent_at, extra)
         VALUES (?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET card_id = excluded.card_id, exercise = excluded.exercise,
           correct_idx = NULL, message_id = excluded.message_id, sent_at = excluded.sent_at, extra = excluded.extra`
      ).bind(user.id, card.id, exercise, sent.result.message_id, now(), extra ? JSON.stringify(extra) : null),
      env.DB.prepare(`UPDATE users SET last_push_at = ? WHERE id = ?`).bind(now(), user.id),
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, exercise, created_at) VALUES (?, ?, 'push', ?, ?)`
      ).bind(user.id, card.id, exercise, now()),
    ]);
    return true;
  }

  // Options are translations, except when the answer is the term itself —
  // and for sentence listening they are whole sentence translations.
  const askTrans = exercise === 't_ru' || exercise === 'audio';
  let options, correctIdx;
  if (exercise === 'minpair') {
    // Two buttons only: the word and its twin. The whole point is that
    // random distractors would be trivially eliminable by length or letter.
    correctIdx = Math.floor(Math.random() * 2);
    options = correctIdx === 0 ? [card.term, card.note] : [card.note, card.term];
  } else {
    const optCol = exercise === 'listen_sent' ? 'ex_trans' : askTrans ? 'trans' : 'term';
    // Three random picks off the deck index, not a shuffle of the whole deck:
    // ORDER BY RANDOM() read 111,517 rows per card sent, and was 41% of
    // everything the database did in a week.
    options = await randomDistractors(env, course, card.id, optCol, 3);
    correctIdx = Math.floor(Math.random() * 4);
    options.splice(correctIdx, 0,
      exercise === 'listen_sent' ? card.ex_trans : askTrans ? card.trans : card.term);
  }

  const keyboard = {
    inline_keyboard: [
      ...options.map((o, i) => [{ text: o, callback_data: `a:${i}` }]),
      ...(isNew ? [[{ text: '✓ I already know this', callback_data: 'know' }]] : []),
    ],
  };

  const flag = COURSES[card.course].flag;
  const lang = COURSES[card.course].name;
  let sent;
  if (exercise === 'audio') {
    sent = await tg(env, 'sendVoice', {
      chat_id: user.chat_id,
      voice: env.AUDIO_BASE + card.audio,
      caption: `🔊 *Listen* — which word is it?\n_Tap the ${lang} word you heard._`,
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });
  } else if (exercise === 'listen_sent') {
    sent = await tg(env, 'sendVoice', {
      chat_id: user.chat_id,
      voice: env.AUDIO_BASE + card.audio_ex,
      caption: `🎧 *Listen to the sentence* — what does it mean?\n_Tap the meaning you heard._`,
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });
  } else if (exercise === 'minpair') {
    sent = await tg(env, 'sendVoice', {
      chat_id: user.chat_id,
      voice: env.AUDIO_BASE + card.audio,
      caption: `👂 *Twins* — which one did you hear?\n_One vowel decides. Tap it._`,
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });
  } else {
    // Every card says what to do — a bare word with four buttons is a riddle.
    const question = exercise === 't_ru'
        ? (isNew
            ? `🆕 *New word*\n\n${flag} *${card.term}*\n\n_What does it mean? Tap your guess — the answer follows._`
            : `${flag} *${card.term}*\n\n_What does it mean?_`)
        : `_How do you say this in ${lang}?_\n\n🔦 \`${card.trans}\`\n\n_Tap the right word below._`;
    sent = await tg(env, 'sendMessage', {
      chat_id: user.chat_id,
      text: question,
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });
  }
  if (!sent?.ok) return false;

  const batch = [
    env.DB.prepare(
      `INSERT INTO pending (user_id, card_id, exercise, correct_idx, message_id, sent_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         card_id = excluded.card_id, exercise = excluded.exercise,
         correct_idx = excluded.correct_idx, message_id = excluded.message_id,
         sent_at = excluded.sent_at`
    ).bind(user.id, card.id, exercise, correctIdx, sent.result.message_id, now()),
    env.DB.prepare(`UPDATE users SET last_push_at = ? WHERE id = ?`).bind(now(), user.id),
    env.DB.prepare(
      `INSERT INTO events (user_id, card_id, kind, exercise, created_at) VALUES (?, ?, 'push', ?, ?)`
    ).bind(user.id, card.id, exercise, now()),
  ];
  if (isNew) {
    batch.push(
      env.DB.prepare(
        `INSERT INTO events (user_id, card_id, kind, created_at) VALUES (?, ?, 'intro', ?)`
      ).bind(user.id, card.id, now())
    );
  }
  await env.DB.batch(batch);
  return true;
}

// ---------- Typed answers ----------

const ARTICLES = ['o ', 'a ', 'os ', 'as ', 'um ', 'uma ', 'the ', 'to '];

/** Punctuation and case out; accents kept. */
const norm = (s) =>
  String(s ?? '').toLowerCase().replace(/[.,!?;:¿¡"'«»…()\-]/g, ' ').replace(/\s+/g, ' ').trim();

/** Same, with diacritics folded away — for "right word, wrong accent". */
const bare = (s) => norm(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function levenshtein(a, b) {
  const m = Array.from({ length: b.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= a.length; j++) m[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      m[i][j] = b[i - 1] === a[j - 1]
        ? m[i - 1][j - 1]
        : 1 + Math.min(m[i - 1][j - 1], m[i][j - 1], m[i - 1][j]);
    }
  }
  return m[b.length][a.length];
}

/**
 * Builds a fill-the-gap prompt from the card's example sentence.
 * Returns null when the term does not literally appear in it — a wrong gap
 * teaches nothing, so we simply skip cloze for that card.
 */
/**
 * A random real sentence containing the card's term, for cloze and dictation.
 * Thousands of exercises for free — and sentences someone actually said beat
 * the ones we wrote for the card. pt only; short ones (the LIMIT is on length
 * upstream) so a dictation stays typable.
 */
async function tatoebaFor(env, card) {
  if (card.course !== 'pt') return null;
  const term = (card.term ?? '').replace(/^([oa]s? |um |uma )/, '').trim();
  if (term.length < 3) return null;
  const w = term.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/ +/g, ' ').trim();
  // A random one of the best few the example index names for the term; the
  // old ORDER BY RANDOM() read the whole pair (90k rows) for one sentence.
  const indexed = await exampleRows(env, 'pt-en', [w], 6).catch(() => []);
  const row = indexed
    ? indexed[Math.floor(Math.random() * indexed.length)] ?? null
    : await env.DB.prepare(
      `SELECT src, dst FROM examples WHERE pair = 'pt-en'
         AND (fold LIKE ?1 OR fold LIKE ?2 OR fold LIKE ?3)
       ORDER BY RANDOM() LIMIT 1`
    ).bind(`${w} %`, `% ${w} %`, `% ${w}`).first().catch(() => null);
  if (!row) return null;
  const idx = row.src.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .indexOf(w.split(' ')[0]);
  // Recover the surface form for the gap by matching the term loosely.
  const m = new RegExp(term.split(' ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').exec(row.src);
  return { src: row.src, dst: row.dst, found: m ? m[0] : null, at: m ? m.index : idx };
}

function clozeFrom(card) {
  if (!card.ex_t || !card.term) return null;
  const candidates = [card.term];
  for (const art of ARTICLES) {
    if (card.term.toLowerCase().startsWith(art)) candidates.push(card.term.slice(art.length));
  }
  for (const cand of candidates) {
    if (cand.length < 2) continue;
    const idx = card.ex_t.toLowerCase().indexOf(cand.toLowerCase());
    if (idx === -1) continue;
    const found = card.ex_t.slice(idx, idx + cand.length);
    return {
      sentence: card.ex_t.slice(0, idx) + '_'.repeat(Math.max(found.length, 4)) + card.ex_t.slice(idx + cand.length),
      answer: found,
    };
  }
  return null;
}

/** Grades a typed answer for the 'type' and 'dictation' exercises. */
async function checkTyped(env, msg, pending) {
  const uid = msg.from.id;
  const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?`).bind(pending.card_id).first();
  if (!card) return;
  let extra = null;
  try { extra = pending.extra ? JSON.parse(pending.extra) : null; } catch { /* legacy row */ }
  const expected =
    pending.exercise === 'dictation' ? (extra?.src ?? card.ex_t)
    : pending.exercise === 'cloze' ? (extra?.answer ?? clozeFrom(card)?.answer ?? card.term)
    : card.term; // 'type' and 'drill' both want the term itself
  const given = msg.text.trim();

  const exact = norm(given) === norm(expected);
  const accentsOnly = !exact && bare(given) === bare(expected);
  const dist = levenshtein(bare(given), bare(expected));
  const close = !exact && !accentsOnly && dist <= Math.max(1, Math.floor(bare(expected).length / 6));

  // Accents are not decoration in Portuguese — está and esta are different
  // words — so a diacritic miss is Hard, never a free pass.
  const grade = exact ? 3 : accentsOnly ? 2 : close ? 2 : 1;

  const uc = await env.DB.prepare(
    `SELECT * FROM user_cards WHERE user_id = ? AND card_id = ?`
  ).bind(uid, card.id).first();
  const ns = schedule(uc, grade);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO user_cards (user_id, card_id, stability, difficulty, reps, lapses, state, due, last_review)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, card_id) DO UPDATE SET
         stability = excluded.stability, difficulty = excluded.difficulty,
         reps = excluded.reps, lapses = excluded.lapses, state = excluded.state,
         due = excluded.due, last_review = excluded.last_review`
    ).bind(uid, card.id, ns.stability, ns.difficulty, ns.reps, ns.lapses, ns.state, ns.due, ns.last_review),
    env.DB.prepare(
      `INSERT INTO events (user_id, card_id, kind, exercise, rating, correct, created_at)
       VALUES (?, ?, 'answer', ?, ?, ?, ?)`
    ).bind(uid, card.id, pending.exercise, grade, grade > 1 ? 1 : 0, now()),
    env.DB.prepare(`DELETE FROM pending WHERE user_id = ?`).bind(uid),
    env.DB.prepare(`UPDATE users SET miss_streak = 0 WHERE id = ?`).bind(uid),
  ]);

  let text;
  if (exact) {
    text = `✅ *Exactly right*\n\n${expected}`;
  } else if (accentsOnly) {
    text = `✅ *Right word* — mind the accents:\n\n${expected}\n_You wrote: ${given}_`;
  } else if (close) {
    text = `🤏 *Almost* — a slip of the finger.\n\nCorrect: *${expected}*\nYou wrote: ${given}`;
  } else {
    text = `❌ *Not quite. The answer is:*\n\n${expected}`;
    if (pending.exercise === 'dictation') text += `\n_${extra?.dst ?? card.ex_trans ?? card.trans}_`;
    text += `\n\n_You'll see this one again soon._`;
  }
  // A drill without the rule behind it is just a fact to memorise.
  if (pending.exercise === 'drill') {
    if (card.ex_t) text += `\n\n🇵🇹 ${card.ex_t.replace('___', `*${expected}*`)}`;
    if (card.ex_trans) text += `\n_${card.ex_trans}_`;
    if (card.note) text += `\n\nℹ️ ${card.note}`;
  }
  await tg(env, 'sendMessage', { chat_id: msg.chat.id, text, parse_mode: 'Markdown', reply_markup: NEXT_ROW });
}

/** Buttons under every graded answer. Reviewing used to dead-end on the
 *  result: the next card only came from typing /now, so a keen learner had to
 *  keep issuing a command to keep going. One tap continues the session. */
const NEXT_ROW = {
  inline_keyboard: [[
    { text: '▶️ Next card', callback_data: 'next' },
    { text: '😴 Enough for now', callback_data: 'stop' },
  ]],
};

/** Strips buttons off the previous unanswered card so only one is ever live. */
async function expirePending(env, user) {
  const prev = await env.DB.prepare(`SELECT * FROM pending WHERE user_id = ?`).bind(user.id).first();
  if (!prev?.message_id) return;
  const voiceBased = prev.exercise === 'audio' || prev.exercise === 'dictation';
  const method = voiceBased ? 'editMessageCaption' : 'editMessageText';
  const field = voiceBased ? 'caption' : 'text';
  const card = await env.DB.prepare(`SELECT term, trans FROM cards WHERE id = ?`).bind(prev.card_id).first();
  await tg(env, method, {
    chat_id: user.chat_id,
    message_id: prev.message_id,
    [field]: card ? `⏭ _Skipped_ — ${card.term} — ${card.trans}` : '⏭ _Skipped_',
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [] },
  });
}

/** Per-unit progress for a user: [{unit, total, started}] in course order. */
async function unitStats(env, userId, course) {
  const results = await unitProgress(env, userId, course);
  const map = Object.fromEntries(results.map((s) => [s.unit, s]));
  return (UNIT_ORDER[course] ?? []).filter((u) => map[u.key]).map((u) => ({ ...u, ...map[u.key] }));
}

/**
 * Next new card. Vocabulary units unlock in sequence, but grammar is a parallel
 * track: constructions are needed alongside words, not after all of them, so
 * drills open once the core verbs are underway and then take a quarter of the
 * new-card budget.
 */
async function pickNewCard(env, user, course) {
  const units = await unitStats(env, user.id, course);
  const byKey = Object.fromEntries(units.map((u) => [u.key, u]));

  const verbs = byKey.verbos;
  const gram = byKey.gramatica;
  const grammarOpen = course === 'pt' && verbs && verbs.started / verbs.total >= 0.5;
  if (grammarOpen && gram && gram.started < gram.total && Math.random() < 0.25) {
    const drill = await nextInUnit(env, user, course, 'gramatica');
    if (drill) return drill;
  }

  let target = null;
  for (const u of units) {
    if (u.key === 'gramatica') continue; // not part of the sequential chain
    if (target === null && u.started < u.total) { target = u.key; break; }
    if (u.started / u.total < 0.7) break; // gate the rest behind this one
  }
  return target ? nextInUnit(env, user, course, target) : null;
}

function nextInUnit(env, user, course, unit) {
  return env.DB.prepare(
    `SELECT * FROM cards WHERE course = ?1 AND unit = ?2 AND owner IS NULL
     AND id NOT IN (SELECT card_id FROM user_cards WHERE user_id = ?3)
     ORDER BY freq LIMIT 1`
  ).bind(course, unit, user.id).first();
}

// ---------- Helpers ----------

async function getUser(env, id) {
  return env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first();
}

async function tgFile(env, fileId) {
  const info = await tg(env, 'getFile', { file_id: fileId });
  if (!info.ok) throw new Error('getFile failed');
  const r = await fetch(`https://api.telegram.org/file/bot${env.TG_TOKEN}/${info.result.file_path}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function tgVoice(env, chatId, bytes, caption) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  fd.append('caption', caption.slice(0, 1024));
  fd.append('voice', new Blob([bytes], { type: 'audio/mpeg' }), 'reply.mp3');
  const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendVoice`, {
    method: 'POST',
    body: fd,
  });
  const j = await r.json();
  // Thrown, not just logged: every caller has a text fallback in its catch,
  // and a refused voice used to skip it and lose the reply altogether.
  if (!j.ok) throw new Error('sendVoice: ' + String(j.description ?? 'refused').slice(0, 200));
  return j;
}

function pickCourse(user) {
  const list = user.courses.split(',').filter((c) => COURSES[c]);
  if (list.length === 0) return 'pt';
  return list[Math.floor(Math.random() * list.length)];
}

function localHour(tz, date) {
  return parseInt(
    new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(date),
    10
  );
}

/** A ten-cell meter for a percentage. */
function bar10(p) {
  const f = Math.max(0, Math.min(10, Math.round((p ?? 0) / 10)));
  return '▰'.repeat(f) + '▱'.repeat(10 - f);
}

function now() {
  return new Date().toISOString();
}
