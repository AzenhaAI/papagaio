# Backlog

Ideas worth building, and why. Ordered by what they would change for someone
actually learning European Portuguese here — not by how novel they are.

The list below was seeded by a set of peer projects (adapted-news podcasts,
interlinear reading, a pronunciation scorer, picture flashcards, a notes-to-
cards bot). What follows is what survives contact with this product: several
of those ideas already exist here under another name, and one of them is a
better version of something we do badly.

---

## 1. A daily bulletin, graded to your level

> Shipped 27 August 2026 (`src/news.js`, bot `/news`, site `/news/`, the app's
> News screen). Still open from the idea below: the bot does not send it
> unasked, and the site page has no audio and no "keep these words" button.

Three minutes of Madeira and Portugal news, rewritten at A2 / B1 / B2, spoken
in a pt-PT voice, with the ten words you would not know listed underneath and
one tap to put them in your deck.

Why this one first: it is the only idea here that produces a reason to open the
app on a day when you do not feel like studying. Everything else in the product
waits for you to arrive; this arrives at you, and it is news you actually need —
a strike, a road closed, a levada shut, an AIMA rule changed.

We already have every part: the voice, the level model, the reader's
unknown-word detection, the scheduler. What is missing is a source feed and a
nightly job to grade it. Peer projects do this for Spanish and hold ~100 daily
listeners with no code and no marketing, which says the format works.

Cost: a nightly Worker cron, a summariser prompt per level, TTS, and a page
plus a bot broadcast. Days, not weeks.

## 2. Reading a real book with the translation above the line

The Ilya Frank method: original text, gloss inline, no dictionary trips. Our
reader already translates on tap and collects unknown words — the missing half
is a library of texts worth reading and a parallel view that does not make you
tap at all.

Public-domain Portuguese is thin next to French or English, but Eça de Queirós,
Camilo Castelo Branco and the Madeiran chroniclers are there, and a graded
retelling of a chapter is something we can generate rather than find.

Cost: a text library (storage, not cleverness), a reading view with inline
gloss, and the same collect button we already ship.

## 3. Sentence-level pronunciation, not word-level

Today the app checks a single word: you say it, Whisper transcribes, it matches
or it does not. A peer project generates sentences from any text you give it,
reads them aloud, listens back and scores — which is the exercise that actually
transfers to speaking, because the hard part of Portuguese is what happens
between words, not inside them.

We have the pieces (TTS, Whisper, the deck). What we lack is a scoring model
kinder than string equality: word-level alignment, so "you dropped the final
vowel in _mesmo_" is possible instead of a flat wrong.

## 4. A picture on the card, for the concrete nouns

Words for things stick to images. Not for verbs, not for abstractions, not for
grammar — for the bread, the sink, the plug, the receipt. A picture per card is
a strong memory hook and a weak one everywhere else, so this is a filtered
feature: nouns with a physical referent only, drawn from an openly licensed
source rather than generated, and never blocking the card if the image is
missing.

## 5. Right-click "add to deck" in the browser

The extension already translates a selection; a peer project's whole product is
the right-click that files the word away. Ours has the translation panel — the
missing tap is the one that says "and keep it". It needs the extension bound to
the learner's account, which is the pairing code the bot already issues.

## 6. Word and phrase pages, for search

A peer project pulls 1,500 visitors a month from search with pages about one
character each. Every phrase in our phrasebook is a page someone is typing into
Google right now — "how do you say sorry in European Portuguese", "autocarro or
ônibus" — and we have 149 of them plus 1,000 words with real examples and
audio, sitting behind a search box that Google cannot use.

Cost: a page generator over the existing deck, the same shape as the trail
pages on the other site.

Checked on 10 November 2026: a shared word link (`/papagaio/dictionary/?q=olá`)
comes back with the generic title "Dictionary — PapaGaio", a canonical pointing
at `/papagaio/dictionary/`, and none of the entry's text in the HTML — the card
is drawn in the browser from `/api/lookup`. The sitemap lists 16 URLs. To
Google, 110,000 entries are one page.

Plan agreed with the owner:

1. At site build, fetch `/api/lookup` for the first 1,000 deck words and the
   149 phrasebook phrases (once per build, not per visit).
2. Render the same card as static HTML at `/papagaio/palavra/<word>/`: a title
   and description per word, a self-canonical, og tags for messenger previews,
   meanings, examples, collocations, synonyms, grammar, "On Madeira", audio.
3. Every page in `sitemap.xml`; synonyms and collocations link to their own
   pages; the card's Share button hands out the new URL.
4. The apps and the existing `/dictionary/` search stay exactly as they are.
   Ship through azenha main (the nightly deploy publishes it); widen past
   1,000 words only if search traffic shows up.

---

## Deliberately not doing

**Subscriptions, paywalls, a free tier that runs out.** The peer with the most
revenue in that list says plainly that the money came from onboarding, pricing
and paywall work rather than from the product. That is true, and it is the
reason not to: this exists so that someone who has just moved here and is
paying for everything else does not also pay to be understood at the pharmacy.

**Streaks and shame mechanics.** They work. They are also why people quit.

**Mnemonic tags aimed at Russian speakers.** One peer builds this and it is a
good idea for a Russian-language product. Here it would push the interface
towards a language this app has decided is the exception, not the default.

---

## Waiting on review, and what goes into 1.0.1

Build 3 has been in the queue since 20 August; build 4 is uploaded and cannot
replace it — Apple locks the build to the submission, and swapping means
cancelling and starting the queue again. So build 4 becomes 1.0.1, submitted
the moment the current one is decided either way.

Already in build 4: the system default translator, the Safari extension, island
news, the phrasebook, hand-written cards, the starting level, text size, the
coach reading your own line back, voice sent on release.

Everything shipped from here until that verdict lands is 1.0.1 too — the
server-side half reaches people the day it deploys regardless, which is why
waiting costs so little.

## Sign the Mac build properly

The desktop app is signed ad-hoc, and a sandboxed app signed that way is
refused by the keychain — `-34018` on every write. The token falls back to a
file today, which works and is weaker than it should be. Signing with the
development identity (team ARY46X758B) and adding the keychain-access-groups
entitlement puts it back where it belongs, and is also the step a notarised
download would need anyway.

## Benchmark cheaper glossing models against the Sonnet gate

Run DeepSeek, Kimi K2 and Llama 3.3 70B through OpenRouter on the same 200
single-word lexical glosses, and compare each model's pass rate and cost per
1,000 words against the Sonnet gate we use today. The question is whether any
of them clears the quality bar at a fraction of the cost.

Key lives in `.openrouter_key` (gitignored).
