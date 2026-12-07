// Which headwords have an entry in the Portuguese explanatory dictionary, and
// with which parts of speech (scripts/build_explain_pt.mjs writes the map).
// Build time only: the word pages mark themselves with it, so a page that has
// an entry can hide its translations before the entry arrives, and one that
// has none never does. Never import this from a page script: it is a megabyte.
import keys from '../data/explain_pt_keys.json';

const ARTICLE = /^([oa]s? |um |uma )/i;
const norm = (t) => String(t ?? '').trim().normalize('NFC').toLowerCase();
const POS = { interj: 'intj', 'verb form': 'verb' };

/** The key of the entry for this term and part of speech, or null. The term
 *  as written first ("a pé" is a headword), without its article second ("a
 *  casa" is casa). An entry counts only when it has that part of speech: the
 *  verb form "há" is not the Arabic letter of the same spelling. */
export function explainKeyFor(term, pos) {
  const want = POS[pos] ?? pos;
  for (const k of new Set([norm(term), norm(String(term ?? '').replace(ARTICLE, ''))])) {
    const has = Object.prototype.hasOwnProperty.call(keys, k) ? keys[k].split(',') : null;
    if (has && (!want || has.includes(want))) return k;
  }
  return null;
}
export const hasExplain = (term, pos) => explainKeyFor(term, pos) !== null;
