// The explanatory dictionary, Portuguese in Portuguese: what a reader with
// the interface in Portuguese gets instead of an English or Russian
// translation. One static file set, no D1 and no Worker involved:
//
//   node scripts/build_explain_pt.mjs
//   node scripts/build_explain_pt.mjs --app   the same entries for the app only:
//     -> ../papagaio_app/assets/explain/pt/<n>.json.gz + index.json (bundled,
//        so the app's explanatory entries work with the radio off); the site's
//        files are left alone
//     -> site/public/_def/pt/<n>.json   the entries, SHARDS files by headword hash
//     -> site/src/data/explain_pt.json       { shards, count, built }
//     -> site/src/data/explain_pt_keys.json  headword -> its parts of speech
//                                            (the word pages ask at build time)
//
// Source: the Portuguese Wiktionary (CC BY-SA 4.0) as extracted by kaikki.org,
// .cache/pt_ptwiki.jsonl. The same dump scripts/build_lexicon_ptdef.mjs reads,
// but kept in its structure: senses one by one with their labels and examples,
// synonyms, antonyms and the etymology, where that script flattens the first
// four definitions into one line (the pack's "d").
//
// Headwords: only those the product can already find (the offline pack's
// terms and the teaching deck's), so nothing here answers a word the search
// does not know.
//
// Three layers, best first, per part of speech:
//   1. the teaching deck's own definitions: every meaning of every deck word
//      was written for a learner in European Portuguese, with an example;
//   2. the pack's one-line definition where it is not the dump's text: those
//      lines were rewritten for the frequent words the dump served badly;
//   3. the dump's senses. Behind a layer above they are the "more senses" of
//      the entry (marked w), not its face.
//
// The dump is written mostly by Brazilians. Spelling is brought to the
// European norm (site/src/lib/ptpt.js); senses marked Brazilian stay
// but are labelled and go last; an example sentence that reads as Brazilian
// (src/brazilian.js, the test every other surface uses) is dropped.
import { createInterface } from 'node:readline';
import { createReadStream, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBrazilian } from '../src/brazilian.js';
import { BR_TO_PT } from '../src/br_pt.js';
import { toPtPt, spellPtPt } from '../site/src/lib/ptpt.js';
import { applyLearner } from './learner_pt.mjs';
import { applyVerbForms } from './verb_forms_pt.mjs';
import { applyNounForms, nounForms } from './noun_forms_pt.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, '.cache', 'pt_ptwiki.jsonl');
const PACK = process.env.PG_PACK ?? join(ROOT, '../papagaio_app/assets/packs/pt.json.gz');
const DECK = join(ROOT, 'packs/deck-pt.json');
const OUT = join(ROOT, 'site/public/_def/pt');
const META = join(ROOT, 'site/src/data/explain_pt.json');
const KEYS = join(ROOT, 'site/src/data/explain_pt_keys.json');
// 64 files of ~250 KB (about 75 KB on the wire): one fetch per word looked
// up. Not more files: azenha.ai is one Pages project with a 20,000-file limit
// shared by every product, and it stood at 19,432 when this was written.
export const SHARDS = 64;
// The same hash as the word pages (site/scripts/pack_word_pages.mjs) and as
// site/src/lib/explain.js, which reads these files.
export const shardOf = (key, n = SHARDS) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % n;
};
const ARTICLE = /^([oa]s? |um |uma )/i;
/** The key of an entry: the headword, lower case, NFC. Accents stay: avó and
 *  avô, pára and para are different entries. The article is NOT taken off:
 *  "a pé" and "um pouco" are headwords of their own, not pé and pouco. */
export const keyOf = (term) => String(term ?? '').trim().normalize('NFC').toLowerCase();
/** A deck noun is written with its article ("a casa"); its entry is "casa".
 *  The readers (site/src/lib/explain.js, the app's lib/data/explain.dart) ask
 *  for the term as written first and without the article second. */
const deckKey = (c) => keyOf(c.pos === 'noun' ? String(c.term ?? '').replace(ARTICLE, '') : c.term);

const fold = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// The product's own list of Brazilian words (src/br_pt.js, what the search
// answers "In Portugal: ..." from). Entries that map to themselves are not
// Brazilian; neither are a few whose spelling is also a Portuguese word.
const BR_WORD = new Set(Object.entries(BR_TO_PT)
  .filter(([k, v]) => !/\s/.test(k) && fold(v) !== k)
  .map(([k]) => k)
  .filter((k) => !['calcada', 'controle', 'descarga', 'privada', 'geleia', 'biscoito', 'policial', 'pedestre', 'camera', 'cade', 'revisado', 'canto'].includes(k)));
BR_WORD.add('treinamento'); BR_WORD.add('treinar'); BR_WORD.add('time');
const hasBrWord = (t) => (fold(t).match(/[a-z]+(?:-[a-z]+)*/g) ?? []).some((w) => BR_WORD.has(w));

const POS = new Set(['noun', 'verb', 'adj', 'adv', 'phrase', 'intj', 'pron', 'num', 'abbrev', 'contraction',
  'prep', 'conj', 'det', 'article', 'prefix', 'suffix', 'proverb', 'prep_phrase', 'adv_phrase']);
const POS_ORDER = ['noun', 'verb', 'adj', 'adv', 'pron', 'det', 'article', 'num', 'prep', 'conj', 'contraction',
  'intj', 'phrase', 'adv_phrase', 'prep_phrase', 'proverb', 'abbrev', 'prefix', 'suffix'];

// Labels as a Portuguese dictionary prints them. The dump's own tags are
// English (kaikki normalises them); raw_tags are the wiki's Portuguese ones.
const BRAZIL = new Set(['Brazilian', 'Brazil', 'Northeast-Brazil', 'Southern-Brazil', 'North-Brazil',
  'Southeast-Brazil', 'Rio Grande do Sul', 'Bahia', 'Minas Gerais', 'Rio de Janeiro', 'Ceará', 'Pernambuco',
  'Goias', 'Amazonas', 'Maranhão', 'Pará', 'Mato Grosso', 'Alagoas', 'Paraná', 'Paraíba', 'Piauí',
  'Mato Grosso do Sul', 'São Paulo', 'Santa Catarina', 'Sergipe', 'Tocantins', 'Acre', 'Amapá', 'Roraima',
  'Rondônia', 'Espírito Santo', 'Rio Grande do Norte', 'Distrito Federal']);
const TAG = {
  Portugal: 'Portugal', Portuguese: 'Portugal', Lusitanian: 'Portugal', Galicia: 'Galiza', Angola: 'Angola',
  Mozambique: 'Moçambique', 'Cape-Verde': 'Cabo Verde', figuratively: 'figurado', archaic: 'arcaico',
  obsolete: 'obsoleto', popular: 'popular', informal: 'informal', colloquial: 'coloquial', familiar: 'familiar',
  pejorative: 'pejorativo', derogatory: 'pejorativo', slang: 'calão', rare: 'raro', uncommon: 'raro',
  poetic: 'poético', ironic: 'irónico', dialectal: 'regional', transitive: 'transitivo',
  intransitive: 'intransitivo', reflexive: 'reflexivo', pronominal: 'pronominal', impersonal: 'impessoal',
  Internet: 'Internet', Anglicism: 'anglicismo', historical: 'histórico', collective: 'coletivo',
  demonym: 'gentílico',
};
const TOPIC = {
  geography: 'geografia', botany: 'botânica', linguistics: 'linguística', medicine: 'medicina', zoology: 'zoologia',
  law: 'direito', religion: 'religião', 'information-science': 'informática', computing: 'informática',
  food: 'culinária', chemistry: 'química', ornithology: 'ornitologia', anatomy: 'anatomia', nautical: 'náutica',
  sports: 'desporto', Christianity: 'cristianismo', ichthyology: 'ictiologia', mythology: 'mitologia',
  meteorology: 'meteorologia', entomology: 'entomologia', pathology: 'patologia', clothing: 'vestuário',
  architecture: 'arquitetura', arts: 'arte', transport: 'transportes', ethnology: 'etnologia',
  aeronautics: 'aeronáutica', 'video-games': 'videojogos', engineering: 'engenharia',
  communications: 'comunicações', veterinary: 'veterinária', pharmacology: 'farmacologia', media: 'comunicação social',
  numismatics: 'numismática', mineralogy: 'mineralogia', basketball: 'basquetebol', arithmetic: 'aritmética',
};
// The wiki's own Portuguese labels (raw_tags) are a mix of real dictionary
// labels and page categories ("árvore", "fruta", "sentimento", "constelação").
// Only the first kind is kept: a register, a field of knowledge, or a place
// where Portuguese is spoken outside Brazil. Anything not listed is dropped.
const REGISTER = {
  'gíria': 'calão', 'por extensão': 'por extensão', 'por extensão de sentido': 'por extensão',
  'extensão': 'por extensão', 'sentido extensivo': 'por extensão', 'sentido figurado': 'figurado',
  'figuradamente': 'figurado', 'figurativo': 'figurado', 'sentido figurativo': 'figurado',
  'regionalismo': 'regional', 'arcaísmo': 'arcaico', 'antigo': 'arcaico', 'antiquado': 'arcaico',
  'desusado': 'arcaico', 'datado': 'arcaico', 'neologismo': 'neologismo', 'estrangeirismo': 'estrangeirismo',
  'latinismo': 'latinismo', 'galicismo': 'galicismo', 'francesismo': 'galicismo', 'germanismo': 'germanismo',
  'italianismo': 'italianismo', 'helenismo': 'helenismo', 'coloquialismo': 'coloquial', 'coloquial': 'coloquial',
  'informal': 'informal', 'familiar': 'familiar', 'infantil': 'infantil', 'eufemismo': 'eufemismo',
  'metonímia': 'por metonímia', 'por metonímia': 'por metonímia', 'derivação por metonímia': 'por metonímia',
  'por analogia': 'por analogia', 'por metáfora': 'por metáfora', 'pouco usado': 'raro',
  'racismo': 'pejorativo', 'discriminação': 'pejorativo', 'sexismo': 'pejorativo',
  'jurídico': 'direito', 'finança': 'finanças', 'eletrônica': 'eletrónica', 'óptica': 'ótica',
  'termo de marinha': 'marinha', 'termo eclesiástico': 'religião', 'intransitivo': 'intransitivo',
};
const FIELDS = new Set(`política música gramática biologia história física matemática filosofia economia militar
  catolicismo agricultura psicologia astronomia cristianismo futebol literatura geologia geometria fonética jogo
  sociologia fisiologia metrologia teatro televisão educação heráldica psiquiatria telefonia ecologia
  cinema tipografia lógica bioquímica eletricidade paleontologia dança ciência comércio telecomunicações
  antropologia farmácia automobilismo folclore astrologia cirurgia mecânica judaísmo islamismo estatística
  retórica alquimia citologia rádio genética tecnologia diplomacia pecuária administração urbanismo xadrez
  fotografia teologia pintura carpintaria informática hinduísmo lexicologia histologia arqueologia tauromaquia
  embriologia dermatologia budismo psicanálise moda pesca álgebra micologia oceanografia publicidade acústica
  etnografia marinha ortopedia metalurgia maçonaria construção indústria semântica artesanato hidrografia
  eletromagnetismo meteorologia ginástica ética costura criminologia ciclismo zootecnia medicina natação
  imunologia turismo marketing neurologia biotecnologia contabilidade taxonomia prosódia estilística`.split(/\s+/));
const PLACES = { 'trás-os-montes': 'Trás-os-Montes', minho: 'Minho', alentejo: 'Alentejo', beira: 'Beira',
  'as beiras': 'Beira', 'beira alta': 'Beira Alta', algarve: 'Algarve', 'açores': 'Açores', barroso: 'Barroso',
  douro: 'Douro', bairrada: 'regional', 'bragança': 'regional', 'vila real': 'regional', ribatejo: 'Ribatejo',
  estremadura: 'Estremadura', lisboa: 'regional', porto: 'regional', aveiro: 'regional', turquel: 'regional',
  internet: 'Internet',
  'norte de portugal': 'Norte de Portugal', 'arquipélago da madeira': 'Madeira', madeira: 'Madeira',
  portugal: 'Portugal', 'moçambique': 'Moçambique', 'cabo verde': 'Cabo Verde', 'são tomé': 'São Tomé',
  'príncipe': 'São Tomé', 'guiné-bissau': 'Guiné-Bissau', 'timor-leste': 'Timor-Leste', macau: 'Macau',
  angola: 'Angola', galiza: 'Galiza' };
const BR_RAW = /brasil|nordeste|gaúch|paulist|carioc|mineir|baian|cearens|amaz[oô]n|florian[oó]polis|são paulo|rio de janeiro|rio grande|pernambuc|goiás|paraná|maranh|santa catarina|caipira|candomblé|umbanda|quimbanda|capoeira/i;
const VULGAR_RAW = /^(vulgar|chulo|obsceno|obscenidade|tabu[ií]smo|calão atenuado)$/i;

// A sense with one of these labels is real but not what a learner should meet
// first: it goes after the unmarked senses, like the Brazilian ones.
const MINOR = new Set(['Galiza', 'Trás-os-Montes', 'Minho', 'Beira', 'Beira Alta', 'Barroso', 'Alentejo', 'Algarve',
  'Açores', 'Douro', 'Ribatejo', 'Estremadura', 'Norte de Portugal', 'regional', 'arcaico', 'obsoleto', 'calão',
  'raro', 'Angola', 'Moçambique', 'Cabo Verde', 'São Tomé', 'Guiné-Bissau', 'Timor-Leste', 'Macau', 'poético']);

// Only the sense's own tags. The entry's tags are not copied down: the dump
// puts "transitive" on a whole verb, and every sense then claimed it
// ("transitivo: passar do estado vivo para a condição de morto").
function labelsOf(sense) {
  let out = [];
  let brazil = false;
  let vulgar = false;
  const add = (l) => { if (l && !out.includes(l)) out.push(l); };
  for (const t of sense.tags ?? []) {
    if (BRAZIL.has(t)) brazil = true;
    else if (t === 'vulgar') vulgar = true;
    else add(TAG[t]);
  }
  for (const t of sense.topics ?? []) add(TOPIC[t]);
  for (const raw of sense.raw_tags ?? []) {
    for (const part of String(raw).split(/,\s*/)) {
      const low = part.trim().toLowerCase();
      if (!low) continue;
      if (/^exceto brasil$/.test(low)) continue;
      if (BR_RAW.test(low)) { brazil = true; continue; }
      if (VULGAR_RAW.test(low)) { vulgar = true; continue; }
      add(REGISTER[low] ?? PLACES[low] ?? (FIELDS.has(low) ? low : null));
    }
  }
  // "Portugal" on "natural de Zibreira" says nothing: 83% of that label sat
  // on names of people from Portuguese places.
  if (out.includes('gentílico') || out.includes('geografia')) out = out.filter((l) => l !== 'Portugal');
  const portugal = out.includes('Portugal');
  if (brazil) add('Brasil');
  return { labels: out.slice(0, 4), brazil, vulgar, portugal, minor: out.some((l) => MINOR.has(l)) };
}

// pt-wiktionary marks inflections both structurally (form_of) and in prose.
const FORM_GLOSS = /^(plural|feminino|masculino|diminutivo|aumentativo|superlativo|grafia|forma|flexão|variante|contração)(?:\s+[\p{L}-]+){0,3}\s+d[eoa]s?\s+\S+\.?$|pessoa d[oa] (singular|plural)|\bdo verbo\b|ortografia (antiga|anterior)|^(ver|veja|vide|o mesmo que)\b.{0,3}$|\bforma verbal\b|^verbo que indica|^\d\.ª pessoa|imperativo analítico/iu;
// The older, wider test said "forma de governo em que o povo..." was a note
// about a form and dropped it: república opened with "O país assim governado."
// A cross-reference is a sense, but the last one a reader needs.
const XREF = /^(?:ver|vide|veja|o mesmo que|mesmo que)\s+/i;
// Brazilian everyday words inside a definition: the sense is then Brazilian
// in wording whatever its tags say, and goes last with the label.
const DEF_BR = /(?<!\p{L})(?:ônibus|trens?|celular(?:es)?|usuári[oa]s?|sucos?|sorvetes?|banheiros?|geladeiras?|times?|torcedor(?:es)?|torcida|goleiro|café da manhã|vocês?|mídia|aplicativos?|aluguel|maconha|cachaça|bagunça|xingar|caminhão|esporte|moça da roça)(?!\p{L})/iu;
const clean = (g) => String(g ?? '')
  .replace(/\{\{[^}]*\}\}/g, '')
  .replace(/⁽[^⁾]*⁾/g, '')          // ⁽ˡᵃ⁾ language marks after a linked word
  .replace(/\[\d+\]/g, '')
  .replace(/''+/g, '')
  .replace(/\[(?:td|tdi|ti|int|pron|símb)\.[^\]]*\]\s*/gi, '')
  .replace(/^[\s:,;.]+/, '')
  .replace(/\s+/g, ' ')
  .replace(/\s+([,;.:])/g, '$1')
  .replace(/\.([,;])/g, '$1')
  .replace(/[;,:]\s*$/, '')
  .trim();
const bad = (c) => !c || c.length < 2 || c.length > 260 || /[Ѐ-ӿ]/.test(c) || /https?:|www\.|\|/.test(c);

// An example a learner of pt-PT can copy. The dump's examples are the weakest
// part of it: most are Brazilian, many are a book reference or a headline.
// One is kept only when it is a short plain sentence or phrase that uses the
// word, passes the shared Brazilian test, has none of the Brazilian everyday
// words that test leaves alone (Portugal has them in other senses), and puts
// an article before every possessive, as Portugal does ("a sua casa"; "Sua
// casa é bonita" is Brazilian).
const BR_EXTRA = /(?<!\p{L})(?:cara|legal|pegar|peguei|pegou|pega|pegam|né|moleque|galera|grana|ônibus|trem|gente|esse ano|essa semana|esse mês|bagunça|xingar|xingou|mamãe|papai|vovó|vovô|dirigir|dirigindo|dirigia|usuári[oa]s?|arquivos?|tela|mouse|celular|time|gols?|goleiro|torcida|prefeit[oa]|prefeitura|delegacia|vereador|real|reais|cruzeiros?|sobrenome|sorvete|suco|açougue|aluguel|bravo|bateu o carro|carro|motorista|bexiga|meliantes?|marrom|garçom|esporte|ônibus|maiô|terno|geladeira|banheiro|privada|caminhão|estrada de ferro|ginásio|faculdade|vestibular|fazenda|fazendeiro|sítio|roça|bala|picolé|bolsa|planejar|registro|contato|equipe|fato|úmid[oa]|econômic[oa]|acadêmic[oa]|gênero|idéia|vôo|São Paulo|Rio de Janeiro|Brasil|brasileir[oa]s?|Bahia|Minas)(?!\p{L})/iu;
const POSS = /(?<!\p{L})(?:meus?|minhas?|teus?|tuas?|seus?|suas?|nossos?|nossas?|vossos?|vossas?)(?!\p{L})/giu;
const BEFORE_POSS = new Set(['o', 'a', 'os', 'as', 'do', 'da', 'dos', 'das', 'no', 'na', 'nos', 'nas', 'ao', 'à',
  'aos', 'às', 'pelo', 'pela', 'pelos', 'pelas', 'um', 'uma', 'uns', 'umas', 'este', 'esta', 'estes', 'estas',
  'esse', 'essa', 'esses', 'essas', 'aquele', 'aquela', 'deste', 'desta', 'neste', 'nesta', 'é', 'são', 'era',
  'eram', 'foi', 'ser', 'será', 'num', 'numa', 'dum', 'duma', 'todo', 'toda', 'todos', 'todas']);
function barePossessive(t) {
  for (const m of t.matchAll(POSS)) {
    const before = t.slice(0, m.index).match(/(\p{L}+)[\s]*$/u)?.[1]?.toLowerCase();
    if (!before || !BEFORE_POSS.has(before)) return true;
  }
  return false;
}
const REFERENCE = /^\d|\bIn:|\bpág|\bp\.\s*\d|Editora|_{2,}|\(\.\.\.\)|\(Nova edição\)|\b(?:19|20)\d\d\b|[A-ZÁÉÍÓÚ]{4,},/;
const unquote = (t) => t.replace(/^[«"“'‘—–-]\s*/, '').replace(/\s*[»"”'’]$/, '').trim();
// Off for now. A read of 83 kept examples found 22% still Brazilian and 17%
// not sentences at all (a headline, a fragment); the filters above are not
// enough yet. The deck's own examples are not affected.
const DUMP_EXAMPLES = false;
function examplesOf(sense, term) {
  const out = [];
  if (!DUMP_EXAMPLES) return out;
  const stem = term.normalize('NFC').toLowerCase().split(/\s+/)[0].slice(0, Math.max(3, Math.min(5, term.length - 2)));
  for (const x of sense.examples ?? []) {
    let t = unquote(clean(x.text));
    if (!t || t.length < 10 || t.length > 110 || !/\s/.test(t)) continue;
    if (REFERENCE.test(t) || /[\[\]{}<>|]|\.\.\.$|…$/.test(t)) continue;
    if (!t.toLowerCase().includes(stem)) continue;
    if (isBrazilian(t) || BR_EXTRA.test(t) || hasBrWord(t) || barePossessive(t)) continue;
    if (/^(?:Tem|Tinha|Teve)\s+(?:um|uma|muit|algu|gente|que)/.test(t)) continue; // existential "ter"
    if (/(?<!\p{L})(?:em|de)\s+(?:um|uma)(?!\p{L})/i.test(t) && /(?<!\p{L})em\s+uma?(?!\p{L})/i.test(t)) continue;
    const s = spellPtPt(t[0].toUpperCase() + t.slice(1));
    if (!out.includes(s)) out.push(s);
    if (out.length >= 2) break;
  }
  return out;
}

// Synonyms and antonyms are kept only when the product's own dictionary has
// the word and does not file it as Brazilian or vulgar: the dump lists "trem"
// under comboio and "valeu", "arigatô" under obrigado. packWord is filled
// below, before the dump is read.
const packWord = new Map(); // key -> 'ok' | 'no'
const SYN_MAX_RANK = 60000; // rarer than this, a synonym explains nothing to a learner
const related = (list) => {
  const out = [];
  for (const x of list ?? []) {
    const w = clean(x.word);
    if (!w || w.length > 30 || /[:;()\[\]]/.test(w)) continue;
    if ((x.raw_tags ?? []).some((t) => BR_RAW.test(t) || /vulgar|chulo/i.test(t))) continue;
    const s = spellPtPt(w);
    if (packWord.get(keyOf(s)) !== 'ok' || BR_WORD.has(fold(s)) || BR_EXTRA.test(s) || DEF_BR.test(s)) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= 6) break;
  }
  return out;
};

// The etymology keeps its spelling: it quotes Latin, Greek and French words,
// and the spelling rules turned "khrôma" into "khróma".
function etymology(texts) {
  for (const raw of texts ?? []) {
    let t = clean(raw).replace(/^[:\s]+/, '').replace(/^\((?:Morfologia|Etimologia)\)\s*/i, '')
      .replace(/^De \d[\d, e]*:+\s*/i, '').replace(/\s*\(Datação[^)]*\)/gi, '')
      .split(/\.:|:\*|::/)[0].replace(/\.{2,}$/, '.').trim();
    if (!t || t.length < 6 || t.length > 220 || /[\[\]{}|]/.test(t)) continue;
    if (/^(?:confronte|compare|ver |veja|vide)/i.test(t) || /^De \d/.test(t)) continue;
    if (/^(?:pronome|substantivo|adjetivo|verbo|interjeição|advérbio)\.?$/i.test(t)) continue;
    if (/^D[eo]s? (?:adjetivo|substantivo|verbo|\d)/i.test(t) || /\d\.?$/.test(t)) continue; // "Do adjetivo 1."
    return (t[0].toUpperCase() + t.slice(1)).replace(/([^.!?])$/, '$1.');
  }
  return null;
}

// ---- Headwords the product knows ----
const pack = JSON.parse(gunzipSync(readFileSync(PACK)));
const wanted = new Map(); // key -> { rows: pack rows }
for (const r of pack) {
  const k = keyOf(r.t);
  if (!k) continue;
  if (!wanted.has(k)) wanted.set(k, { rows: [] });
  wanted.get(k).rows.push(r);
}
const BRAZIL_GLOSS = /\b(?:Brazil|Brazilian)\b/i;
const VULGAR_GLOSS = /\b(?:vulgar|offensive|obscene|derogatory|slur|pejorative|taboo)\b/i;
for (const [k, w] of wanted) {
  // Brazilian when the first sense of every row says so; "you (Brazil: informal)" alone does not.
  const brazil = w.rows.every((r) => BRAZIL_GLOSS.test(String(r.e ?? '').split(';')[0]));
  const vulgar = w.rows.some((r) => VULGAR_GLOSS.test(r.e ?? ''));
  // A real rank, and not a rare one (cusco, cã, arigatô are all in the pack).
  const real = w.rows.some((r) => (r.e || r.ru) && r.r != null && r.r <= SYN_MAX_RANK);
  packWord.set(k, real && !brazil && !vulgar ? 'ok' : 'no');
}
// The deck is the best layer: without it the build stops instead of quietly
// shipping the entries without their own definitions.
if (!existsSync(DECK)) throw new Error(`no ${DECK}: run scripts/export_word_pages.mjs once (it saves the deck)`);
{
  for (const c of JSON.parse(readFileSync(DECK, 'utf8')).cards ?? []) {
    if (c.pos === 'ref' || c.pos === 'drill') continue;
    const k = deckKey(c);
    if (!k) continue;
    if (!wanted.has(k)) wanted.set(k, { rows: [] });
    (wanted.get(k).cards ??= []).push(c);
  }
}

// ---- The dump ----
const groups = new Map(); // key -> Map(pos -> block)
const dumpGloss = new Map(); // "key|pos" and "key|" -> the dump's definitions, to tell a rewritten pack line from a copy
const norm = (d) => toPtPt(clean(d)).toLowerCase().replace(/[.:;]$/, '').trim();
let read = 0;
const stats = { senses: 0, vulgar: 0, brazil: 0, examples: 0, exDropped: 0 };
const rl = createInterface({ input: createReadStream(SRC), crlfDelay: Infinity });
for await (const line of rl) {
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  if (e.lang_code !== 'pt' || !POS.has(e.pos)) continue;
  read++;
  if ((e.tags ?? []).includes('form-of')) continue;
  const k = keyOf(e.word);
  if (!wanted.has(k)) continue;
  // "Casa" (a surname) and "CASA" (an aviation authority) are not the entry
  // for "casa": a differently capitalised word joins only when the product
  // has no lower-case headword of that spelling (ONU, Lisboa).
  const spelled = String(e.word).normalize('NFC');
  if (spelled !== k) {
    const rows = wanted.get(k).rows;
    if (!rows.some((r) => r.t === spelled) || rows.some((r) => r.t === k)) continue;
  }

  const g = (e.tags ?? []).includes('masculine') && (e.tags ?? []).includes('feminine') ? 'm/f'
    : (e.tags ?? []).includes('masculine') ? 'm' : (e.tags ?? []).includes('feminine') ? 'f'
    : (e.tags ?? []).includes('common') ? 'm/f' : null;
  // A Brazilian headword (equipe, registro, ônibus): every sense is marked.
  const brHead = spellPtPt(k) !== k || BR_WORD.has(fold(k));
  const senses = [];
  for (const s of e.senses ?? []) {
    if (s.form_of?.length || (s.tags ?? []).includes('form-of') || (s.tags ?? []).includes('no-gloss')) continue;
    const { labels, brazil, vulgar, portugal, minor } = labelsOf(s);
    if (vulgar) { stats.vulgar++; continue; }
    for (const g of s.glosses ?? []) {
      const c = clean(g);
      for (const gk of [`${k}|${e.pos}`, `${k}|`]) {
        if (!dumpGloss.has(gk)) dumpGloss.set(gk, []);
        dumpGloss.get(gk).push(norm(c));
      }
      if (bad(c) || FORM_GLOSS.test(c)) continue;
      const d = toPtPt(c).replace(/\.$/, '');
      // "Vide pénico." under pénico: the spelling rules turned a pointer to
      // the Brazilian form into a pointer to itself.
      if (d.replace(XREF, '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase() === k) continue;
      const had = (s.examples ?? []).length;
      const x = examplesOf(s, e.word);
      stats.exDropped += Math.max(0, Math.min(had, 2) - x.length);
      stats.examples += x.length;
      const sense = { d };
      if (labels.length) sense.l = labels;
      if (x.length) sense.x = x;
      const br = brazil || brHead || (!portugal && (DEF_BR.test(c) || hasBrWord(c)));
      if (br && !labels.includes('Brasil')) sense.l = [...labels, 'Brasil'].slice(-4);
      if (br) { sense.br = 1; stats.brazil++; }
      // Order inside a block: plain senses, then regional/archaic/slang, then
      // cross-references, then Brazilian.
      sense.o = br ? 3 : XREF.test(d) ? 2 : minor ? 1 : 0;
      if (g === 'm' || g === 'f') sense.sg = g;
      senses.push(sense);
    }
  }
  if (!senses.length) continue;

  if (!groups.has(k)) groups.set(k, new Map());
  const byPos = groups.get(k);
  let b = byPos.get(e.pos);
  if (!b) { b = { p: e.pos, g, s: [], syn: [], ant: [], ety: null }; byPos.set(e.pos, b); }
  // o capital and a capital under one "noun": the gender then goes on each
  // sense, not on the block ("masculino e feminino" was true of neither).
  else if (b.g !== g) b.mixed = 1;
  for (const s of senses) if (!b.s.some((y) => y.d.toLowerCase() === s.d.toLowerCase())) b.s.push(s);
  for (const w of related(e.synonyms)) if (!b.syn.includes(w) && w.toLowerCase() !== k) b.syn.push(w);
  for (const w of related(e.antonyms)) if (!b.ant.includes(w) && w.toLowerCase() !== k) b.ant.push(w);
  b.ety = b.ety ?? etymology(e.etymology_texts);
}

// ---- Entries ----
const MAX_SENSES = 12;
const posOf = (p) => (p === 'interj' ? 'intj' : p);
// One style for every definition, whatever its source: a capital and a full
// stop, as Portuguese dictionaries print them.
const sentence = (d) => {
  const t = String(d).trim().replace(/[:;,]$/, '');
  return t[0].toUpperCase() + t.slice(1) + (/[.!?…»")\]]$/.test(t) ? '' : '.');
};
const parse = (x) => { try { return JSON.parse(x); } catch { return null; } };
const entries = new Map();
const count = { deck: 0, rewritten: 0, dump: 0, packOnly: 0 };
for (const [k, w] of wanted) {
  const byPos = new Map();
  for (const [p, b] of groups.get(k) ?? []) {
    const GEN = { m: 'masculino', f: 'feminino' };
    const ordered = [...b.s].sort((x, y) => x.o - y.o).map(({ br, o, sg, ...rest }) => (b.mixed && sg
      ? { ...rest, l: [GEN[sg], ...(rest.l ?? [])].slice(0, 4) } : rest));
    byPos.set(p, { ...b, g: b.mixed ? null : b.g, s: ordered, wk: 1 });
  }
  const lead = new Map(); // pos -> senses that go first

  // 2. A pack line that is not the dump's text. As with the dump, "CASA" does
  // not join "casa": rows of another capitalisation count only when the
  // product has no row spelled like the key.
  const sameCase = w.rows.filter((r) => String(r.t).normalize('NFC') === k);
  for (const r of sameCase.length ? sameCase : w.rows) {
    if (!r.d) continue;
    const p = posOf(r.p);
    const parts = String(r.d).split(/;\s*/)
      .map((x) => clean(x).replace(/\s*\(=[^)]*\bno Brasil\)/i, '')).filter((x) => !bad(x));
    if (!parts.length) continue;
    // A rewritten line may open with its own label, "(Brasil) fato de banho":
    // it becomes a label, and a Brazilian sense goes last here too.
    const PACK_LABEL = { brasil: 'Brasil', 'fig.': 'figurado', figurado: 'figurado', informal: 'informal',
      coloquial: 'coloquial', depreciativo: 'pejorativo', pejorativo: 'pejorativo', popular: 'popular',
      regional: 'regional', antigo: 'arcaico', 'gíria': 'calão' };
    const packSense = (x) => {
      const m = x.match(/^\(([^)]{2,14})\)\s*(.+)$/);
      const label = m ? PACK_LABEL[m[1].toLowerCase()] : null;
      const text = label ? m[2] : x;
      const br = label === 'Brasil' || DEF_BR.test(text) || hasBrWord(text);
      const l = [label && label !== 'Brasil' ? label : null, br ? 'Brasil' : null].filter(Boolean);
      return { d: toPtPt(text), ...(l.length ? { l } : {}), br };
    };
    const packSenses = () => { const all = parts.map(packSense); return [...all.filter((x) => !x.br), ...all.filter((x) => x.br)].map(({ br, ...rest }) => rest); };
    const known = dumpGloss.get(`${k}|${p}`) ?? [];
    const has = (list) => parts.every((x) => { const n = norm(x); return list.some((g) => g === n || g.includes(n)); });
    const copied = has(known);
    if (!byPos.has(p)) {
      // The pack repeats some noun rows as "phrase": the same senses under a
      // second part of speech would be printed twice (dia útil, bom dia).
      if (has(dumpGloss.get(`${k}|`) ?? [])) continue;
      byPos.set(p, { p, g: r.g ?? null, s: packSenses(), syn: [], ant: [], ety: null, wk: 1 });
      count.packOnly++;
    } else if (!copied && !lead.has(p)) {
      lead.set(p, packSenses());
      count.rewritten++;
    }
  }

  // 1. The deck's own definitions.
  let own = false;
  for (const c of w.cards ?? []) {
    const p = posOf(c.pos);
    const senses = (parse(c.entry)?.meanings ?? []).filter((m) => m.trans_pt)
      .map((m) => (m.note ? { d: m.trans_pt, x: [m.note] } : { d: m.trans_pt }));
    if (!senses.length) continue;
    if (!byPos.has(p)) byPos.set(p, { p, g: c.gender ?? null, s: [], syn: [], ant: [], ety: null });
    const b = byPos.get(p);
    if (!b.g && c.gender) b.g = c.gender;
    // Two deck cards of one word and part of speech (mau): all their senses.
    lead.set(p, b.own ? [...lead.get(p), ...senses.filter((x) => !lead.get(p).some((y) => y.d === x.d))] : senses);
    b.own = 1;
    own = true;
  }
  if (own) count.deck++;

  // The deck's part of speech leads (bom dia is taught as a phrase), then the
  // usual order; "a letter of the alphabet" never leads a function word.
  const LETTER = /letra do alfabeto|nome da letra|nota musical/i;
  // Then the part of speech the product's own dictionary lists first for the
  // word (fixe is an adjective before it is a noun), and abbreviations last.
  const packOrder = [...new Set((sameCase.length ? sameCase : w.rows).map((r) => posOf(r.p)))];
  const weight = (b) => (b.own ? -1000 : 0)
    + (LETTER.test(b.s[0]?.d ?? '') && !lead.has(b.p) ? 500 : 0)
    + (b.p === 'abbrev' ? 400 : 0)
    + (packOrder.includes(b.p) ? packOrder.indexOf(b.p) * 20 : 200)
    + POS_ORDER.indexOf(b.p);
  const blocks = [...byPos.values()].sort((a, b) => weight(a) - weight(b)).map((b) => {
    const first = lead.get(b.p) ?? [];
    const firstText = new Set(first.map((x) => norm(x.d)));
    const rest = b.s.filter((x) => !firstText.has(norm(x.d))).map((x) => (first.length ? { ...x, w: 1 } : x));
    const out = { p: b.p, s: [...first, ...rest].slice(0, MAX_SENSES).map((x) => ({ ...x, d: sentence(x.d) })) };
    // Gender is a noun's: the dump also hangs it on verbs and contractions
    // ("verbo masculino", "contração feminino").
    if (b.g && b.p === 'noun') out.g = b.g;
    // The dump lists synonyms per word, not per sense: next to many senses,
    // or under the deck's own definitions, they read as synonyms of the wrong
    // one (mala: "traseiro"). Kept only where the block is small and plain.
    const both = new Set(b.syn.filter((x) => b.ant.includes(x)));
    const twin = (x) => fold(spellPtPt(x)).replace(/[cp](?=[tcç])/g, '') === fold(k).replace(/[cp](?=[tcç])/g, '');
    const syn = b.own || out.s.length > 3 ? [] : b.syn.filter((x) => !both.has(x) && !twin(x));
    const ant = b.own || out.s.length > 3 ? [] : b.ant.filter((x) => !both.has(x) && !twin(x));
    if (syn.length) out.syn = syn.slice(0, 6);
    if (ant.length) out.ant = ant.slice(0, 6);
    if (b.ety) out.ety = b.ety;
    // wk: something in this group comes from the Wiktionary (the source line).
    if (b.wk && (rest.length || !b.own || b.ety || syn.length || ant.length)) out.wk = 1;
    return out;
  }).filter((b) => b.s.length);
  // The same origin under the noun and the verb is printed once.
  blocks.forEach((b, i) => { if (b.ety && blocks.slice(0, i).some((y) => y.ety === b.ety)) delete b.ety; });
  if (!blocks.length) continue;
  if (groups.has(k)) count.dump++;
  entries.set(k, blocks);
}

// The learner layer (data/learner_pt.json, scripts/learner_pt.mjs): plain
// senses written for the frequent words the deck does not teach lead their
// entries; what the dump gave becomes their folded senses.
const learnerCount = applyLearner(entries);
console.log(`learner layer: ${learnerCount} headwords`);
// Then every simple-tense form of the product's verbs (scripts/verb_forms_pt.mjs):
// added after an entry's own blocks, never in front of them.
const vf = applyVerbForms(entries);
console.log(`verb forms: ${vf.added} (${vf.created} new entries)`);
// Last, plurals, feminines and forms of the other verbs that still have no
// entry (scripts/noun_forms_pt.mjs).
const nf = applyNounForms(entries, await nounForms());
console.log(`other forms: ${nf.nominal} nominal, ${nf.verb} verbal`);

// ---- Files ----
// The app: fewer, gzipped files inside the bundle (lib/data/explain.dart).
if (process.argv.includes('--app')) {
  const APP = join(ROOT, '../papagaio_app/assets/explain/pt');
  const N = 64;
  if (existsSync(APP)) for (const f of readdirSync(APP)) rmSync(join(APP, f));
  mkdirSync(APP, { recursive: true });
  const parts = Array.from({ length: N }, () => ({}));
  for (const [k, v] of entries) parts[shardOf(k, N)][k] = v;
  let total = 0;
  parts.forEach((part, i) => {
    const gz = gzipSync(Buffer.from(JSON.stringify(part)), { level: 9 });
    total += gz.length;
    writeFileSync(join(APP, `${i}.json.gz`), gz);
  });
  writeFileSync(join(APP, 'index.json'), JSON.stringify({ shards: N, count: entries.size, built: new Date().toISOString().slice(0, 10) }));
  console.log(`explanatory pt for the app: ${entries.size} headwords, ${(total / 1e6).toFixed(1)} MB in ${N} files -> ${APP}`);
  process.exit(0);
}

if (existsSync(OUT)) for (const f of readdirSync(OUT)) rmSync(join(OUT, f));
mkdirSync(OUT, { recursive: true });
const shards = Array.from({ length: SHARDS }, () => ({}));
for (const [k, v] of entries) shards[shardOf(k)][k] = v;
let bytes = 0, biggest = 0;
shards.forEach((s, i) => {
  const body = JSON.stringify(s);
  bytes += body.length; biggest = Math.max(biggest, body.length);
  writeFileSync(join(OUT, `${i}.json`), body);
});
// Two files: the small one travels to the browser inside the page scripts,
// the list of headwords stays with the build (the word pages ask it which of
// them have an entry).
mkdirSync(dirname(META), { recursive: true });
writeFileSync(META, JSON.stringify({ built: new Date().toISOString().slice(0, 10), shards: SHARDS, count: entries.size }));
// Each headword with its parts of speech: a reader shows an entry only when
// it has the part of speech of the word asked for ("há" the verb form must
// not be answered with the Arabic letter of the same spelling).
writeFileSync(KEYS, JSON.stringify(Object.fromEntries([...entries.keys()].sort()
  .map((k) => [k, entries.get(k).map((b) => b.p).join(',')]))));
const senses = [...entries.values()].reduce((n, b) => n + b.reduce((m, x) => m + x.s.length, 0), 0);
console.log(`explanatory pt: ${entries.size} of ${wanted.size} headwords; ${senses} senses. ` +
  `Led by the deck's own definitions: ${count.deck}; by a rewritten pack line: ${count.rewritten}; ` +
  `with dump senses: ${count.dump}; pack line only: ${count.packOnly}. ` +
  `${stats.brazil} senses marked Brasil, ${stats.vulgar} vulgar left out, dump examples kept ${stats.examples} / dropped ${stats.exDropped}. ` +
  `${(bytes / 1e6).toFixed(1)} MB in ${SHARDS} files, largest ${(biggest / 1e3).toFixed(0)} KB (dump entries read: ${read})`);
