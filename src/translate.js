// Phrase translation with a European Portuguese guarantee.
// The whole point of this feature: Google and DeepL default to Brazilian
// Portuguese. We never do, and we flag every word where the two diverge —
// that gap is exactly what gets you blank stares in a Funchal bakery.

import { chatLive as chat } from './llm.js';
import { L, S } from './bot_lang.js';

// The European Portuguese guarantee, shared with the photo translator in
// vision.js so the two can never drift into different dialects.
export const PT_RULES = `Hard rules:
- Portuguese output is ALWAYS European Portuguese. Never Brazilian.
- Use pt-PT vocabulary: autocarro (not ônibus), comboio (not trem), telemóvel (not celular), casa de banho (not banheiro), pequeno-almoço (not café da manhã), fixe (not legal), rapariga (girl — harmless in Portugal).
- Two pairs are NOT dialect splits, and calling them one teaches a mistake:
  * perceber vs entender — both are European Portuguese. perceber is the everyday "catch what was said"; entender is deeper, grasping the sense ("percebi, mas não quero entender"). Prefer perceber for plain understanding, never label entender as Brazilian.
  * por favor vs se faz favor — both are European Portuguese. por favor is the neutral please and the default inside a request ("pode repetir, por favor?"); se faz favor is firmer, for calling attention or urging ("a conta, se faz favor" when time is short). Defaulting to se faz favor everywhere sounds pushy.
- Use pt-PT grammar: "estou a fazer" for the progressive, never "estou fazendo". Prefer clitic placement as used in Portugal (diz-me, não me digas).
- Detect the input language and translate into the other one. If the input is in neither expected language, translate into European Portuguese.
- In br_diff list every word in YOUR Portuguese output that a Brazilian would say differently. This is the learner's main value — be thorough but only include real divergences.
- Keep register natural for the situation: a café order is not a formal letter.
- "translation" is ONLY the translated phrase. Never commentary, never advice, never two alternatives joined by a comma, never a sentence about what you would prefer to say. If several renderings are natural, put the best one in "translation" and mention the others in "note".
- Fixed social formulas translate to the formula the other language actually uses, not word for word: "how do you do?" is "tudo bem?", not a discussion of formality.
- If the INPUT is a single word or a short phrase (up to three words), fill "senses": its distinct meanings, most common first, at most four. Each sense carries a short gloss in the helper language, the part of speech, and the synonyms and antonyms OF THE TRANSLATION, in the language you are translating into — a learner uses them to say the same thing another way, so they must be words they can actually use. For anything longer than three words, "senses" is an empty list: a sentence has no dictionary entry.
- "literal" is the word-for-word rendering of the INPUT, or an empty string. It is never a fragment of your answer, and it is written in the same language as "translation" (a Russian answer gets a Russian literal, never an English one; a Portuguese literal is European Portuguese too — autocarro, comboio, telemóvel, never ônibus, trem, celular). For input longer than one sentence it is an empty string.
- Keep the shape of the input: URLs, e-mail addresses, numbers, names and hashtags exactly as written (never translate or rewrite a link), the same line breaks, and every bullet point or list item on its own line with its own marker.`;

// The second language defaults to English; a learner who set their interface
// to another language gets the same product with that language in England's
// place. The pt-PT guarantee does not move.
const SYSTEM = (other) => `You translate between ${other.name} and EUROPEAN Portuguese (pt-PT) as spoken in Portugal and Madeira.

${PT_RULES.replaceAll('English', other.name)}

- If the INPUT contains spelling or grammar mistakes, still translate the intended meaning, but list every fix in "corrections" and give the fully corrected input in "corrected_source". This is a learning tool — never fix silently.
- "gloss" fields, "why" explanations and "note" are written in ${other.name}.

Answer strictly as JSON:
{
  "direction": "${other.code}->pt" or "pt->${other.code}",
  "translation": "the translation",
  "corrected_source": "the input with mistakes fixed, or empty string if the input was already correct",
  "corrections": [{"wrong": "cista", "right": "custa", "why": "verb custar — to cost"}],
  "literal": "a more word-for-word rendering, or empty string if it matches the translation",
  "register": "neutral" or "formal" or "informal",
  "br_diff": [{"pt": "autocarro", "br": "ônibus", "gloss": "bus"}],
  "note": "one short usage note if something is worth knowing, else empty string",
  "senses": [{"gloss": "renowned, widely admired", "pos": "adjective", "synonyms": ["famoso", "célebre"], "antonyms": ["desconhecido"]}]
}`;

const MAX_LEN = 600;

// Languages the translator speaks. Any pair works — the Lingvo-style switcher
// sends explicit directions like ru->en; 'auto' keeps the old detect-and-flip
// behaviour against Portuguese.
const LANGS = {
  pt: 'European Portuguese (pt-PT, never Brazilian)',
  en: 'English',
  ru: 'Russian',
};
const OTHER = {
  en: { code: 'en', name: 'English' },
  ru: { code: 'ru', name: 'Russian' },
};

/** System prompt for one explicit pair. The pt-PT guarantee rides along the
 *  moment Portuguese is on either side. */
const PAIR_SYSTEM = (from, to, helper) => `You translate from ${LANGS[from]} into ${LANGS[to]}.

${from === 'pt' || to === 'pt' ? PT_RULES.replaceAll('English', helper) + '\n' : ''}
- If the INPUT contains spelling or grammar mistakes, still translate the intended meaning, but list every fix in "corrections" and give the fully corrected input in "corrected_source". This is a learning tool — never fix silently.
- "gloss" fields, "why" explanations and "note" are written in ${helper} — the language the reader thinks in. Never write them in the language you translated into, unless it is the same language.
- "br_diff" is ${to === 'pt' ? 'the list of words a Brazilian would say differently' : 'always an empty list'}.

Answer strictly as JSON:
{
  "direction": "${from}->${to}",
  "translation": "the translation",
  "corrected_source": "the input with mistakes fixed, or empty string",
  "corrections": [{"wrong": "...", "right": "...", "why": "..."}],
  "literal": "a more word-for-word rendering, or empty string",
  "register": "neutral" or "formal" or "informal",
  "br_diff": [{"pt": "...", "br": "...", "gloss": "..."}],
  "note": "one short usage note, else empty string",
  "senses": [{"gloss": "...", "pos": "...", "synonyms": ["..."], "antonyms": ["..."]}]
}`;

/** Auto mode the way Yandex does it: "auto" describes the INPUT only, never
 *  the output. The target stays whatever the switcher shows, and the detected
 *  language comes back so the UI can say which one it heard. */
const AUTO_SYSTEM = (to, helper, same = 'flip') => {
  // Typing in the target language is not an error. In the app's translator it
  // means the user wants it the other way round: Portuguese goes to the helper
  // language, anything else goes to Portuguese — a pt-PT product before it is
  // a translator. The system translation sheet asks differently: there the
  // button IS the language the reader wants the answer in, so an English word
  // under "English" is a request for an English dictionary entry, and a
  // Portuguese one under "Português" for a Portuguese one ('explain').
  const fallback = to === 'pt' ? (helper === 'Russian' ? 'ru' : 'en') : 'pt';
  const sameRule = same === 'explain'
    ? `- If the input is ALREADY in ${LANGS[to]}, do not translate it. Explain it the way a monolingual learner's dictionary in ${LANGS[to]} would: "translation" is a short plain definition of its main sense (one line, in ${LANGS[to]}), "direction" is "${to}->${to}", every "gloss" in "senses" is a short definition in ${LANGS[to]}, and synonyms and antonyms are ${LANGS[to]} words. "literal" is an empty string.`
    : `- If the input is ALREADY in ${LANGS[to]}, translate it into ${LANGS[fallback]} instead and set "direction" to "${to}->${fallback}".`;
  return `You translate into ${LANGS[to]}.

First DETECT the language of the INPUT: Portuguese ("pt"), English ("en") or Russian ("ru"). Put that code in "detected" — it is the language of the input, never of your answer.
- Normally translate the input into ${LANGS[to]}, and set "direction" to "<detected>->${to}".
${sameRule}
- For a single word or short phrase, "senses" lists EVERY distinct common meaning, up to four — the same entry whichever language the answer is in; never fewer because the answer language changed.
- Judge the language by the words themselves. A single word is enough: "grift" is English, "engano" is Portuguese, "обман" is Russian.

${PT_RULES.replaceAll('English', helper).split('\n').filter((l) => !l.startsWith('- Detect the input language')).join('\n')}
- If the INPUT contains spelling or grammar mistakes, still translate the intended meaning, but list every fix in "corrections" and give the fully corrected input in "corrected_source". This is a learning tool — never fix silently.
- "gloss" fields, "why" explanations and "note" are written in ${helper} — the language the reader thinks in. Never write them in the language you translated into, unless it is the same language.
- "br_diff" is only ever filled when YOUR OUTPUT is Portuguese; otherwise it is an empty list.

Answer strictly as JSON:
{
  "detected": "pt" or "en" or "ru",
  "direction": "<detected>-><target>",
  "translation": "the translation",
  "corrected_source": "the input with mistakes fixed, or empty string",
  "corrections": [{"wrong": "...", "right": "...", "why": "..."}],
  "literal": "a more word-for-word rendering, or empty string",
  "register": "neutral" or "formal" or "informal",
  "br_diff": [{"pt": "...", "br": "...", "gloss": "..."}],
  "note": "one short usage note, else empty string",
  "senses": [{"gloss": "...", "pos": "...", "synonyms": ["..."], "antonyms": ["..."]}]
}`;
};

// A Russian reader asked for Portuguese → Russian and got the glosses in
// English ("passa": "to pass"), the note in Portuguese and Portuguese
// synonyms under a Russian answer (29.11.2026, a user with no English). The
// prompt says which language each field is in; the model does not always
// listen, most of all on the auto->pt path, where the answer flips to Russian.
// Script is a reliable check for Russian: these fields must be Cyrillic.
const CYR = /[\u0400-\u04FF]/;
export const offScript = (o, target) => {
  const bad = [];
  for (const [i, x] of (Array.isArray(o?.senses) ? o.senses : []).entries()) {
    if (x?.gloss && !CYR.test(x.gloss)) bad.push(`senses[${i}].gloss`);
    if (target === 'ru') {
      for (const w of [...(x?.synonyms ?? []), ...(x?.antonyms ?? [])]) {
        if (w && !CYR.test(w)) { bad.push(`senses[${i}].syn`); break; }
      }
    }
  }
  if (o?.note && !CYR.test(o.note)) bad.push('note');
  for (const c of Array.isArray(o?.corrections) ? o.corrections : []) {
    if (c?.why && !CYR.test(c.why)) { bad.push('corrections.why'); break; }
  }
  return bad;
};

// What is still in the wrong language after a second try is dropped: no
// gloss is better than an English one for someone who reads only Russian.
export const keepRussian = (o, target) => ({
  ...o,
  note: o?.note && CYR.test(o.note) ? o.note : '',
  corrections: (Array.isArray(o?.corrections) ? o.corrections : [])
    .map((c) => (c?.why && !CYR.test(c.why) ? { ...c, why: '' } : c)),
  senses: (Array.isArray(o?.senses) ? o.senses : [])
    .filter((x) => x?.gloss && CYR.test(x.gloss))
    .map((x) => (target === 'ru'
      ? {
          ...x,
          synonyms: (x.synonyms ?? []).filter((w) => w && CYR.test(w)),
          antonyms: (x.antonyms ?? []).filter((w) => w && CYR.test(w)),
        }
      : x)),
});

export async function translate(env, text, direction, ui, { same = 'flip' } = {}) {
  const input = String(text ?? '').trim().slice(0, MAX_LEN);
  if (!input) throw new Error('empty input');

  const other = OTHER[ui] ?? OTHER.en;
  // The language glosses and notes are written in: the reader's. Portuguese
  // is a helper too — a Portuguese speaker asking for Portuguese gets the
  // entry in Portuguese, not in English.
  const helper = ui === 'ru' ? 'Russian' : ui === 'pt' ? 'European Portuguese' : 'English';

  // Explicit pair from the switcher: any of pt/en/ru on either side.
  const m = /^(pt|en|ru)->(pt|en|ru)$/.exec(direction ?? '');
  // "auto->ru": detect the source, keep the chosen target. The switcher sends
  // this whenever its left chip says Auto.
  const a = /^auto->(pt|en|ru)$/.exec(direction ?? '');
  let system;
  let forcedDirection = null;
  if (m && m[1] !== m[2]) {
    system = PAIR_SYSTEM(m[1], m[2], helper);
    forcedDirection = direction;
  } else if (a) {
    system = AUTO_SYSTEM(a[1], helper, same);
  } else {
    const forced =
      direction === `${other.code}->pt` || direction === 'en->pt'
        ? '\nThe user explicitly requests: translate INTO European Portuguese.'
      : direction === `pt->${other.code}` || direction === 'pt->en'
        ? `\nThe user explicitly requests: translate INTO ${other.name}.`
      : '';
    system = SYSTEM(other) + forced;
  }

  const raw = await chat(
    env,
    [
      { role: 'system', content: system },
      { role: 'user', content: input },
    ],
    { json: true }
  );

  let out;
  try {
    out = JSON.parse(raw);
  } catch {
    // The model ignored the schema — still better than failing the request.
    out = { direction: 'en->pt', translation: raw, literal: '', register: 'neutral', br_diff: [], note: '' };
  }

  // "detected": ["ru"] now and then, instead of "ru".
  if (Array.isArray(out?.detected)) out.detected = out.detected[0];

  // An empty translation is no answer: on single words ("giro") the model
  // now and then took the word for English and handed back nothing. Asked
  // once more with the same prompt, it nearly always answers.
  if (!String(out?.translation ?? '').trim()) {
    try {
      const again = JSON.parse(await chat(
        env,
        [
          { role: 'system', content: system },
          { role: 'user', content: input },
        ],
        { json: true }
      ));
      if (String(again?.translation ?? '').trim()) out = again;
    } catch {
      // Keep the first answer rather than fail the request.
    }
  }

  // The default answer (auto->pt, flip): Portuguese input must land in the
  // reader's language. On a long text with bullets and a link the model once
  // answered in English for a Russian reader (Kirill, 21.10.2026), so a
  // Portuguese input that came back anywhere else is redone as an explicit
  // pair. Costs a second call only when the first one missed.
  if (a && a[1] === 'pt' && same === 'flip' && out?.detected === 'pt') {
    const fb = helper === 'Russian' ? 'ru' : 'en';
    if (!String(out.direction ?? '').endsWith('->' + fb)) {
      const again = await chat(
        env,
        [
          { role: 'system', content: PAIR_SYSTEM('pt', fb, helper) },
          { role: 'user', content: input },
        ],
        { json: true }
      );
      try {
        out = { ...JSON.parse(again), detected: 'pt' };
        forcedDirection = `pt->${fb}`;
      } catch {
        // Keep the first answer rather than fail the request.
      }
    }
  }

  // A long text must come back in its own shape: list items on their own
  // lines and links untouched. The model sometimes folds bullets into one
  // paragraph, so a lost list is asked for once more.
  const items = (x) => (String(x ?? '').match(/^\s*(?:[•\-*–]|\d+[.)])\s+/gm) ?? []).length;
  if (items(input) >= 2 && items(out.translation) < items(input)) {
    const target = /^(?:pt|en|ru)->(pt|en|ru)$/.exec(forcedDirection ?? out.direction ?? '')?.[1];
    const from = out.detected ?? /^(pt|en|ru)->/.exec(out.direction ?? '')?.[1];
    if (target && from && target !== from) {
      try {
        const again = JSON.parse(await chat(
          env,
          [
            { role: 'system', content: PAIR_SYSTEM(from, target, helper) },
            { role: 'user', content: input },
          ],
          { json: true }
        ));
        if (items(again.translation) > items(out.translation)) {
          out = { ...again, detected: from };
          forcedDirection = `${from}->${target}`;
        }
      } catch {
        // Keep the first answer rather than fail the request.
      }
    }
  }
  // Links are copied, never translated: if the answer rewrote them, put the
  // originals back in order.
  const urls = (x) => String(x ?? '').match(/https?:\/\/[^\s)\]]*[^\s)\].,;:!?]/g) ?? [];
  const inUrls = urls(input);
  if (inUrls.length && typeof out.translation === 'string') {
    const outUrls = urls(out.translation);
    if (outUrls.length === inUrls.length && outUrls.some((u, i) => u !== inUrls[i])) {
      let n = 0;
      out.translation = out.translation.replace(/https?:\/\/[^\s)\]]*[^\s)\].,;:!?]/g, () => inUrls[n++]);
    }
  }

  // The reader thinks in Russian: every explanation must be Russian. An
  // answer whose glosses came back in another language is asked once more as
  // an explicit pair (the pair prompt keeps the languages apart far better),
  // then whatever is still off is dropped. Only a requested explanation of a
  // word in its own language ('explain', pt->pt) is meant to be in that
  // language. The model can also contradict itself ("detected": "pt" with
  // "direction": "en->pt"): a same-language answer nobody asked for is
  // redone as the input language into the reader's.
  if (helper === 'Russian') {
    let target = /^(?:pt|en|ru)->(pt|en|ru)$/.exec(forcedDirection ?? out.direction ?? '')?.[1];
    const from = out.detected ?? /^(pt|en|ru)->/.exec(out.direction ?? '')?.[1];
    const meant = same === 'explain' && target === from;
    if (target && from && !meant) {
      const before = offScript(out, target);
      if (before.length) {
        if (target === from) target = from === 'ru' ? 'pt' : 'ru';
        try {
          const again = JSON.parse(await chat(
            env,
            [
              { role: 'system', content: PAIR_SYSTEM(from, target, helper) },
              { role: 'user', content: input },
            ],
            { json: true }
          ));
          if (again?.translation && offScript(again, target).length < before.length) {
            out = { ...again, detected: from };
            forcedDirection = `${from}->${target}`;
          }
        } catch {
          // Keep the first answer; the filter below still cleans it.
        }
        out = keepRussian(out, target);
      }
    }
  }

  const dir = forcedDirection ?? out.direction ?? 'en->pt';

  // 'explain' sometimes hands the word back as its own definition ("house" →
  // "house"). The first sense's gloss is already a definition in that same
  // language, so it stands in without a second call.
  const fold = (x) => String(x ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const selfDir = /^(pt|en|ru)->\1$/.test(dir);
  // U+2011 (non-breaking hyphen) shows up in "chamar‑te": it looks right and
  // breaks every search, copy and text-to-speech that follows.
  const plainHyphen = (x) => String(x ?? '').replace(/\u2011/g, '-');
  let translation = plainHyphen(out.translation);
  if (selfDir && fold(translation) === fold(input)) {
    const def = Array.isArray(out.senses) ? out.senses.find((x) => x?.gloss && fold(x.gloss) !== fold(input))?.gloss : '';
    if (def) translation = String(def);
  }
  // A Brazilian variant is only worth showing for a word that is actually in
  // the answer; the model sometimes lists its stock examples regardless.
  const answer = fold(translation);
  const brDiff = Array.isArray(out.br_diff)
    ? out.br_diff.filter((d) => d?.pt && d?.br && answer.includes(fold(d.pt)))
    : [];

  return {
    source: input,
    direction: dir,
    // What the input turned out to be — the UI shows it next to "Auto".
    // The model's own field wins; the direction's left half is the fallback.
    detected: /^(pt|en|ru)$/.test(out.detected ?? '')
      ? out.detected
      : (/^(pt|en|ru)->/.exec(dir)?.[1] ?? null),
    translation,
    corrected_source: out.corrected_source || '',
    corrections: Array.isArray(out.corrections) ? out.corrections.filter((c) => c?.wrong && c?.right) : [],
    // A literal is a word-for-word aid for a phrase. On a paragraph the model
    // renders only its opening line, and in Portuguese it slips into Brazil
    // (ônibus, pegar o trem) — both worse than no line at all.
    // A single word has no word order to show: "literally: обригадо".
    // And never into Portuguese: a word-for-word Portuguese line ("Onde a
    // mais próxima farmácia?") is wrong Portuguese under the right one, and
    // a beginner copies it. A literal helps only in the reader's language.
    literal: /->pt$/.test(dir) || /\n/.test(input) || input.length > 200 || !/\S\s+\S/.test(input.trim()) || /\b(ônibus|trem|celular|você|pegar o)\b/i.test(out.literal ?? '')
      ? '' : plainHyphen(out.literal),
    register: out.register || 'neutral',
    br_diff: brDiff,
    note: out.note || '',
    // The dictionary half of the answer: what else this word means, and how
    // else to say it. Only ever filled for a word or a short phrase.
    senses: Array.isArray(out.senses)
      ? out.senses
          .filter((x) => x?.gloss)
          .slice(0, 4)
          .map((x) => ({
            gloss: String(x.gloss),
            pos: x.pos ? String(x.pos) : '',
            synonyms: Array.isArray(x.synonyms) ? x.synonyms.filter(Boolean).slice(0, 6).map(String) : [],
            antonyms: Array.isArray(x.antonyms) ? x.antonyms.filter(Boolean).slice(0, 4).map(String) : [],
          }))
      : [],
  };
}

const FLAG = { pt: '🇵🇹', en: '🇬🇧', ru: '🇷🇺' };

/** Renders a translation for Telegram (Markdown), self-explanatory card. */
export function formatTranslation(t, ui = 'en') {
  const l = (k) => L(ui, S[k]);
  // Read the flags off the direction itself: hardcoding en->pt drew a Union
  // Jack over Russian input the moment auto learned a third language.
  const [from, to] = String(t.direction ?? 'en->pt').split('->');
  // Direction header makes the scenario obvious at a glance.
  let s = `${FLAG[from] ?? '🏳️'} → ${FLAG[to] ?? '🏳️'}\n*${t.translation}*`;

  if (t.corrections.length) {
    s += `\n\n${l('slip')}`;
    for (const c of t.corrections) {
      s += `\n• \`${c.wrong}\` → \`${c.right}\`${c.why ? ` — ${c.why}` : ''}`;
    }
    if (t.corrected_source) s += `\n${l('correctVersion')}: _${t.corrected_source}_`;
  }

  if (t.literal && t.literal !== t.translation) s += `\n📐 ${l('literally')}: _${t.literal}_`;
  if (t.register !== 'neutral') s += `\n🗣 ${l('register')}: ${t.register}`;

  if (t.br_diff.length) {
    s += `\n\n${l('notBrazilian')}`;
    for (const d of t.br_diff) {
      s += `\n• \`${d.pt}\` — ${l('inBrazil')} \`${d.br}\`${d.gloss ? ` (${d.gloss})` : ''}`;
    }
  }
  if (t.note) s += `\n\nℹ️ ${t.note}`;
  return s;
}
