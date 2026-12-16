// Checks a batch of learner-layer entries before it is merged.
//   node scripts/check_learner.mjs pt|en|ru build/learner/<lang>_in_NN.json build/learner/<lang>_out_NN.json
// Input: a JSON array of headwords. Output: { word: {blocks:[{p,s:[{d,x}]}], tr?} }
// or { word: {skip: "why"} } for a name, an abbreviation or noise.
// Prints one line per problem and exits 1 when there is any.
import { readFileSync } from 'node:fs';
const [lang, inF, outF] = process.argv.slice(2);
const want = JSON.parse(readFileSync(inF, 'utf8'));
const got = JSON.parse(readFileSync(outF, 'utf8'));
const POS = new Set(['noun', 'verb', 'adj', 'adv', 'pron', 'prep', 'conj', 'det', 'article', 'num', 'intj', 'phrase', 'contraction', 'particle']);
const BR = /\b(trem|ônibus|celular|banheiro|geladeira|café da manhã|legal|você está \w+ndo|sorvete|açougue|bala|terno|xícara|grama do jardim|aeromoça|time|torcida|usuário|arquivo|tela|mouse|apartamento alugado|registro|contato|fato|ação judicial|equipe|planejar|gerenciar)\b/i;
const GER = /\b(est(ou|ás|á|amos|ão|ava|avas|avam|ávamos)) \w+(ando|endo|indo)\b/i;
const letters = { pt: /^[\p{Script=Latin}\d\s.,;:!?'’"«»()…€%º\-–—/]+$/u, en: /^[\x20-\x7E’‘“”—–…£€é]+$/, ru: /^[а-яёА-ЯЁ\d\s.,;:!?'’"«»()…%№\-–—/]+$/ }[lang];
const bad = [];
const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
for (const w of want) if (!got[w]) bad.push(`${w}: missing`);
for (const [w, e] of Object.entries(got)) {
  if (!want.includes(w)) { bad.push(`${w}: not in the list`); continue; }
  if (e.skip) continue;
  if (!Array.isArray(e.blocks) || !e.blocks.length) { bad.push(`${w}: no blocks`); continue; }
  const n = e.blocks.reduce((a, b) => a + (b.s?.length ?? 0), 0);
  if (n < 1 || n > 4) bad.push(`${w}: ${n} senses (1-4)`);
  for (const b of e.blocks) {
    if (!POS.has(b.p)) bad.push(`${w}: part of speech ${b.p}`);
    for (const s of b.s ?? []) {
      if (!s.d || !s.x) { bad.push(`${w}: a sense needs d and x`); continue; }
      if (s.d.length > 110) bad.push(`${w}: definition ${s.d.length} chars (max 110): ${s.d}`);
      if (s.x.length > 90) bad.push(`${w}: example ${s.x.length} chars (max 90)`);
      if (!/[.!?…]$/.test(s.d) || !/[.!?…»”"]$/.test(s.x)) bad.push(`${w}: d and x end with a full stop, ! or ?`);
      if (!/^[\p{Lu}«“"\d(¿]/u.test(s.d) || !/^[\p{Lu}«“"\d—–-]/u.test(s.x)) bad.push(`${w}: d and x start with a capital`);
      for (const t of [s.d, s.x]) if (!letters.test(t)) bad.push(`${w}: wrong alphabet or symbol in: ${t}`);
      const fw = fold(w);
      if (fw.length > 3 && new RegExp(`(^|[^\\p{L}])${fw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(fold(s.d)) && !/^(forma|plural|feminino|past|plural|форма)/i.test(s.d)) bad.push(`${w}: defined by itself: ${s.d}`);
      if (b.p !== 'verb' && fw.length > 4 && !fold(s.x).includes(fw.slice(0, Math.max(3, fw.length - 3)))) bad.push(`${w}: the example does not use the word: ${s.x}`);
      if (lang === 'pt' && (BR.test(s.d) || BR.test(s.x) || GER.test(s.d) || GER.test(s.x))) bad.push(`${w}: looks Brazilian: ${s.d} / ${s.x}`);
    }
  }
  if (lang === 'pt' && !(e.tr && /^\[[а-яё́\s\-]+\]$/i.test(e.tr))) bad.push(`${w}: tr must be [кири́ллица] with a stress mark, got ${e.tr}`);
}
for (const b of bad.slice(0, 60)) console.log(b);
console.log(`${lang}: ${Object.keys(got).length}/${want.length} words, ${Object.values(got).filter((e) => e.skip).length} skipped, ${bad.length} problems`);
process.exit(bad.length ? 1 : 0);
