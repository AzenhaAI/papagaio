// Brazilian spelling -> the European norm, for text that is shown to a
// learner of pt-PT as a model (the Portuguese definitions of the explanatory
// dictionary: scripts/build_explain_pt.mjs builds them, and the dictionary
// page runs the one-line definitions the API sends through the same rules).
// The Portuguese Wiktionary is
// written mostly by Brazilians: "econômico", "gênero", "idéia", "contato".
//
// Only changes that keep the word, its gender and its meaning: spelling, not
// vocabulary, plus the pre-1990 spellings Portugal itself has dropped (acção,
// director). "ônibus" (autocarro), "trem", "banheiro" or "fato" are left
// alone here: replacing a word changes agreement around it, and "fato" is a
// suit in Portugal. Sentences with those are judged by src/brazilian.js.

// ô/ê before m or n and a vowel is ó/é in Portugal (económico, género,
// António, ténis). The few words Portugal also writes with the circumflex,
// and Brazilian words that are a different word in Portugal, stay as they are.
const KEEP = new Set(['estômago', 'estômagos', 'sêmola', 'sêmolas', 'sêmea', 'sêmeas',
  'cômoro', 'cômoros', 'dêmos', 'pêni']);
// fêmea, fêmeo, superfêmea; cômaro; ônibus and miniônibus (another word in
// Portugal, not another spelling).
const KEEP_RX = /^(?:super)?fême[ao]s?$|^cômar[oa]s?$|ônibus$/;
const OPEN = { 'ô': 'ó', 'ê': 'é', 'Ô': 'Ó', 'Ê': 'É' };

// Whole words and stems. Stems end with "-": they match the start of a word.
const WORDS = {
  'contato': 'contacto', 'contatos': 'contactos', 'contatar': 'contactar',
  'registro': 'registo', 'registros': 'registos', 'registrar': 'registar', 'registrado': 'registado',
  'registrada': 'registada', 'registrados': 'registados', 'registradas': 'registadas',
  'úmido': 'húmido', 'úmida': 'húmida', 'úmidos': 'húmidos', 'úmidas': 'húmidas', 'umidade': 'humidade',
  'umedecer': 'humedecer',
  'esporte': 'desporto', 'esportes': 'desportos', 'esportivo': 'desportivo', 'esportiva': 'desportiva',
  'esportivos': 'desportivos', 'esportivas': 'desportivas', 'esportista': 'desportista', 'esportistas': 'desportistas',
  'planejar': 'planear', 'planejamento': 'planeamento', 'planejado': 'planeado', 'planejada': 'planeada',
  'equipes': 'equipas',
  'dezesseis': 'dezasseis', 'dezessete': 'dezassete', 'dezenove': 'dezanove', 'quatorze': 'catorze',
  'conceitual': 'conceptual', 'conceitualmente': 'conceptualmente', 'conceituais': 'conceptuais',
  'aspecto': 'aspeto', 'aspectos': 'aspetos', 'recepção': 'receção', 'concepção': 'conceção',
  'percepção': 'perceção', 'perspectiva': 'perspetiva', 'perspectivas': 'perspetivas',
  'respectivo': 'respetivo', 'respectiva': 'respetiva', 'respectivos': 'respetivos', 'respectivas': 'respetivas',
  'respectivamente': 'respetivamente', 'infecção': 'infeção', 'infecções': 'infeções', 'infeccioso': 'infecioso',
  'infecciosa': 'infeciosa', 'detectar': 'detetar', 'seção': 'secção', 'seções': 'secções',
  'anistia': 'amnistia', 'onipresente': 'omnipresente', 'onipotente': 'omnipotente', 'onívoro': 'omnívoro',
  'súdito': 'súbdito', 'súditos': 'súbditos', 'sutil': 'subtil', 'sutis': 'subtis', 'sutileza': 'subtileza',
  'gols': 'golos', 'terremoto': 'terramoto', 'terremotos': 'terramotos',
  'aterrissar': 'aterrar', 'aterrissagem': 'aterragem', 'decolar': 'descolar', 'decolagem': 'descolagem',
  'caminhão': 'camião', 'caminhões': 'camiões',
  'bebê': 'bebé', 'bebês': 'bebés', 'purê': 'puré', 'comitê': 'comité', 'comitês': 'comités',
  'guichê': 'guiché', 'crochê': 'croché', 'caratê': 'caraté', 'clichê': 'cliché', 'clichês': 'clichés',
  'matinê': 'matiné', 'bidê': 'bidé', 'canapê': 'canapé', 'judô': 'judo',
  'tcheco': 'checo', 'tcheca': 'checa', 'tchecos': 'checos',
  'moscou': 'Moscovo', 'irã': 'Irão', 'vietnã': 'Vietname', 'islã': 'islão',
  'nômade': 'nómada', 'nômades': 'nómadas', 'pênalti': 'penálti', 'pênaltis': 'penáltis',
  'comumente': 'comummente', 'artefato': 'artefacto', 'artefatos': 'artefactos', 'estupefato': 'estupefacto',
  'cotidiano': 'quotidiano', 'cotidiana': 'quotidiana', 'cotidianos': 'quotidianos', 'cotidianas': 'quotidianas',
  'ruptura': 'rutura', 'rupturas': 'ruturas', 'óptica': 'ótica', 'óptico': 'ótico', 'ópticos': 'óticos', 'ópticas': 'óticas',
  'elétron': 'eletrão', 'elétrons': 'eletrões', 'próton': 'protão', 'prótons': 'protões',
  'nêutron': 'neutrão', 'nêutrons': 'neutrões', 'íon': 'ião', 'íons': 'iões',
  'acepção': 'aceção', 'acepções': 'aceções', 'receptor': 'recetor', 'receptores': 'recetores',
  'excepcional': 'excecional', 'decepção': 'deceção', 'concepções': 'conceções', 'percepções': 'perceções',
  'confecção': 'confeção', 'infecciosos': 'infeciosos', 'infecciosas': 'infeciosas', 'infectar': 'infetar',
  'detectado': 'detetado', 'detecta': 'deteta', 'detector': 'detetor', 'detecção': 'deteção',
  'registrou': 'registou', 'registra': 'regista', 'registram': 'registam', 'contatou': 'contactou',
  'planejados': 'planeados', 'planejadas': 'planeadas', 'sutilmente': 'subtilmente', 'sutilezas': 'subtilezas',
  'onisciente': 'omnisciente', 'onívora': 'omnívora', 'indenização': 'indemnização', 'indenizar': 'indemnizar',
  'acção': 'ação', 'acções': 'ações', 'actividade': 'atividade', 'actividades': 'atividades', 'acto': 'ato', 'actos': 'atos',
  'director': 'diretor', 'directora': 'diretora', 'direcção': 'direção', 'objecto': 'objeto', 'objectos': 'objetos',
  'colecção': 'coleção', 'afecção': 'afeção', 'actual': 'atual', 'actualmente': 'atualmente', 'activo': 'ativo', 'activa': 'ativa',
  'eléctrico': 'elétrico', 'eléctrica': 'elétrica', 'insecto': 'inseto', 'insectos': 'insetos', 'correcto': 'correto',
  'correcta': 'correta', 'baptismo': 'batismo', 'adoptar': 'adotar', 'excepto': 'exceto', 'sector': 'setor',
  'factura': 'fatura', 'arquitecto': 'arquiteto', 'arquitectura': 'arquitetura',
  'fenômeno': 'fenómeno', // also caught by the rule; here as a self-check
};

const cap = (from, to) => (from.length > 1 && from === from.toUpperCase() ? to.toUpperCase()
  : /^\p{Lu}/u.test(from) ? to[0].toUpperCase() + to.slice(1) : to);

/** One word (letters only), Brazilian spelling -> European. words: false
 *  keeps to spelling rules and leaves the word list out (for a name inside a
 *  sentence: "Esporte Clube", the town of Registro). */
export function wordToPtPt(w, { words = true } = {}) {
  const low = w.toLowerCase();
  if (KEEP.has(low) || KEEP_RX.test(low)) return w;
  // Own properties only: "constructor" is a Portuguese etymon too.
  if (words && Object.prototype.hasOwnProperty.call(WORDS, low)) return cap(w, WORDS[low]);
  let out = w
    // Pre-2009 Brazilian spelling: lingüística, freqüente, idéia, heróico, vôo, lêem.
    .replace(/([gq])ü(?=[eiéíê])/gi, (m, g) => g + (m[1] === 'Ü' ? 'U' : 'u'))
    .replace(/éi(?=as?$)/, 'ei')
    .replace(/ói(?=(?:[ao]s?|c[ao]s?)$)/, 'oi')
    .replace(/ôo(?=s?$)/, 'oo')
    .replace(/êe(?=m$)/, 'ee');
  // jóia -> joia, but herói, dói and constrói keep the accent (not matched: the
  // rule above needs a vowel after "ói").
  out = out.replace(/[ôêÔÊ](?=[mn][aeiouáéíóúâêô])/u, (c) => OPEN[c]);
  return out;
}

/** Words only: the spelling of a sentence without touching its syntax. A
 *  capitalised word that does not open the text is taken for a name. */
export const spellPtPt = (text) => String(text ?? '').replace(/\p{L}+/gu, (w, at) =>
  wordToPtPt(w, { words: at === 0 || !/^\p{Lu}/u.test(w) }));

// Forms that end like an infinitive but are a future subjunctive after "se"
// (se quiser, se for, se vir), and words in -ar that are not verbs: there
// "se" is "if" and nothing moves.
const NOT_INF = new Set(['quer', 'der', 'fizer', 'puder', 'tiver', 'estiver', 'disser', 'souber', 'houver',
  'quiser', 'for', 'trouxer', 'couber', 'vier', 'vir', 'puser', 'mulher', 'qualquer', 'lugar', 'par', 'mar', 'ar',
  'popular', 'regular', 'particular', 'militar', 'familiar', 'singular', 'similar', 'exemplar', 'calhar', 'chover']);

/** A definition: spelling, and the word-order habits of a Brazilian
 *  definition that have one right answer in Portugal. No lookbehind in these
 *  patterns: this file also runs in browsers that do not have it (Safari
 *  before 16.4), where one would stop the whole dictionary page. */
export function toPtPt(text) {
  return spellPtPt(text)
    // "se tornar" -> "tornar-se" at the start of the definition or of one of
    // its parts. Not after a comma: there "se falar" is as likely "if he speaks".
    .replace(
      /(^|[;(]\s*|(?:^|[^\p{L}])(?:ou|e)\s+)se\s+(\p{L}+(?:ar|er|ir|por)|pôr)(?![\p{L}-])/giu,
      (m, pre, verb) => (NOT_INF.has(verb.toLowerCase()) ? m : `${pre}${verb}-se`))
    // "o fato de", "de fato": the fact, not the suit ("fato de banho" stays).
    .replace(/(^|[^\p{L}])((?:o|do|ao|no|pelo)\s+)fato(\s+(?:de|que)(?!\s+(?:banho|treino|mergulho|gala)))/giu, '$1$2facto$3')
    .replace(/(^|[^\p{L}])de fato(?=$|[\s,;.)](?!\s*(?:e gravata|de banho|de treino|completo)))/giu, '$1de facto')
    // "em um veículo" -> "num veículo": Portugal contracts. Not "de uma em uma".
    .replace(/(^|[^\p{L}])(\p{L}+\s+)?em\s+(uma?s?|uns)(?!\p{L})/giu, (m, pre, before, a) => {
      if (before && /^(?:uma?|dois|duas|três)\s+$/i.test(before)) return m;
      const em = m.slice(pre.length + (before ?? '').length);
      return `${pre}${before ?? ''}${em[0] === 'E' ? 'N' : 'n'}${a}`;
    })
    // "que deslocam-se" -> "que se deslocam": after these words the pronoun
    // goes first. Not a gerund ("que executando-se"), not "o mesmo que ir-se".
    .replace(/(^|[^\p{L}])(\p{L}+\s+)?(que|não|quem|onde|quando|qual|quais)\s+(\p{L}+)-se(?![\p{L}-])/giu,
      (m, pre, before, word, verb) => (/ndo$/i.test(verb) || /^mesmo\s+$/i.test(before ?? '') ? m
        : `${pre}${before ?? ''}${word} se ${verb}`));
}
