// Search snippets: titles up to 60 characters, descriptions up to 155, the
// product name at the end. Counted in code points, as the audits count them.
export const TITLE_MAX = 60;
export const DESC_MAX = 155;

const len = (s) => [...s].length;
const cut = (s, max) => {
  const cps = [...s];
  if (cps.length <= max) return s;
  const head = cps.slice(0, max - 1).join('');
  const word = head.replace(/\s+\S*$/, '');
  return (word.length >= head.length / 2 ? word : head).replace(/[\s,;:·—–|-]+$/, '') + '…';
};

// The first candidate that fits; if none does, the last one with its part
// before the suffix shortened at a word boundary.
export const fitTitle = (candidates, suffix = ' | PapaGaio') => {
  const list = candidates.filter(Boolean);
  for (const c of list) if (len(c + suffix) <= TITLE_MAX) return c + suffix;
  return cut(list[list.length - 1] ?? '', TITLE_MAX - len(suffix)) + suffix;
};

// Whole parts in order while they fit. A part that does not fit is skipped,
// unless the text so far is still short (under 120, which Bing flags): then
// it is cut at a word boundary.
export const fitDesc = (parts, max = DESC_MAX) => {
  let out = '';
  for (const part of parts.filter(Boolean)) {
    const next = out ? `${out} ${part}` : part;
    if (len(next) <= max) { out = next; continue; }
    if (len(out) < 120) { out = cut(next, max); break; }
  }
  return out;
};
