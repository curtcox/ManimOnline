import { isObject } from './validate.js';

/**
 * Three-way merge of line-based text, for documents where each line is an item of its own.
 *
 * It differs from a source-code merge in two ways that matter for lists. Changes to neighbouring
 * lines are separate changes, not a conflict. And when both sides add lines at the same place,
 * both additions are kept (theirs first). Only two different changes to the same line clash.
 */
const CELLS = 4_000_000; // bounds the comparison's time and memory; past it, the differing middle is one change

/** How many items two lists share at the start and, past those, at the end. */
export function commonEdges(a, b) {
  const shorter = Math.min(a.length, b.length);
  let start = 0, end = 0;
  while (start < shorter && a[start] === b[start]) start++;
  while (end < shorter - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { start, end };
}

/** The changes that turn `from` into `to`: `[{start, end, lines}]`, replacing from[start, end) with `lines`. */
function changes(from, to) {
  const { start: head, end: tail } = commonEdges(from, to);
  const a = from.slice(head, from.length - tail), b = to.slice(head, to.length - tail);
  if (!a.length && !b.length) return [];
  const width = b.length + 1;
  if ((a.length + 1) * width > CELLS) return [{ start: head, end: head + a.length, lines: b }];
  // longest[i, j]: the most lines a[i…] and b[j…] have in common, in order.
  const longest = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    longest[i * width + j] = a[i] === b[j] ? longest[(i + 1) * width + j + 1] + 1 : Math.max(longest[(i + 1) * width + j], longest[i * width + j + 1]);
  }
  const found = [];
  let i = 0, j = 0, open = null;
  const change = () => {
    if (!open) found.push(open = { start: head + i, end: head + i, lines: [] });
    return open;
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      open = null;
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && longest[(i + 1) * width + j] >= longest[i * width + j + 1])) {
      change().end++;
      i++;
    } else {
      change().lines.push(b[j]);
      j++;
    }
  }
  // Lines replaced one for one are that many separate changes.
  return found.flatMap(hunk => hunk.end - hunk.start === hunk.lines.length && hunk.lines.length > 1
    ? hunk.lines.map((line, at) => ({ start: hunk.start + at, end: hunk.start + at + 1, lines: [line] })) : [hunk]);
}

const same = (a, b) => a.length === b.length && a.every((line, i) => line === b[i]);
const isInsertion = hunk => hunk.start === hunk.end;
const overlap = (a, b) => (a.start < b.end && b.start < a.end) || (isInsertion(a) && isInsertion(b) && a.start === b.start);

/** Two additions at one place: theirs, then mine. With `once`, lines both sides added appear once. */
function additions(theirs, mine, once) {
  if (same(theirs, mine)) return theirs;
  if (!once) return [...theirs, ...mine];
  const result = [];
  let at = 0;
  for (const { start, end, lines } of changes(theirs, mine)) {
    result.push(...theirs.slice(at, end), ...lines);
    at = Math.max(at, end, start);
  }
  return [...result, ...theirs.slice(at)];
}

/**
 * Merge `mine` and `theirs`, both made from `base`.
 * @param {{prefer?: 'mine'|'theirs'|'both', once?: boolean}} options `prefer` says what the text
 *   holds where the sides clash (`both`: mine, then theirs). `once` keeps one copy of a line both added.
 * @returns {{text: string, clean: boolean, conflicts: {line: number, base: string[], mine: string[], theirs: string[]}[]}}
 *   `line` is the 1-based line in `base`.
 */
export function mergeText(base, mine, theirs, { prefer = 'mine', once = false } = {}) {
  const lines = base.split('\n');
  const left = changes(lines, mine.split('\n')), right = changes(lines, theirs.split('\n'));
  const out = [], conflicts = [];
  let at = 0, i = 0, j = 0;
  const copyTo = position => {
    for (; at < position; at++) out.push(lines[at]);
  };
  while (i < left.length || j < right.length) {
    const a = left[i], b = right[j];
    if (!b || (a && !overlap(a, b) && (a.start < b.start || (a.start === b.start && a.end <= b.end)))) {
      copyTo(a.start);
      out.push(...a.lines);
      at = a.end;
      i++;
      continue;
    }
    if (!a || !overlap(a, b)) {
      copyTo(b.start);
      out.push(...b.lines);
      at = b.end;
      j++;
      continue;
    }
    // Everything that touches these two changes, on either side, is settled together.
    const start = Math.min(a.start, b.start), ours = [], others = [];
    let end = Math.max(a.end, b.end);
    for (let grew = true; grew;) {
      grew = false;
      const within = hunk =>
        hunk && (hunk.start < end || (hunk.start === start && ours.length + others.length === 0)
          || (start === end && hunk.start === start && isInsertion(hunk)));
      if (within(left[i])) {
        ours.push(left[i]);
        end = Math.max(end, left[i].end);
        i++;
        grew = true;
      }
      if (within(right[j])) {
        others.push(right[j]);
        end = Math.max(end, right[j].end);
        j++;
        grew = true;
      }
    }
    const apply = hunks => {
      const result = [];
      let from = start;
      for (const hunk of hunks) {
        result.push(...lines.slice(from, hunk.start), ...hunk.lines);
        from = hunk.end;
      }
      return [...result, ...lines.slice(from, end)];
    };
    const m = apply(ours), t = apply(others);
    copyTo(start);
    at = end;
    if (same(m, t)) out.push(...m);
    else if (start === end) out.push(...additions(t, m, once));
    else {
      conflicts.push({ line: start + 1, base: lines.slice(start, end), mine: m, theirs: t });
      out.push(...(prefer === 'theirs' ? t : prefer === 'both' ? [...m, ...t] : m));
    }
  }
  copyTo(lines.length);
  return { text: out.join('\n'), clean: conflicts.length === 0, conflicts };
}

/** The lines `to` has that `from` does not, and those it lost, for saying what a side changed. */
export function textChanges(from, to) {
  const found = changes(from.split('\n'), to.split('\n')), lines = from.split('\n');
  return { added: found.flatMap(hunk => hunk.lines), removed: found.flatMap(hunk => lines.slice(hunk.start, hunk.end)) };
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** One value, or an object's values one by one: the side that changed it wins, and `mine` where both did. */
function mergeValue(base, mine, theirs) {
  if (equal(mine, theirs) || equal(base, theirs)) return mine;
  if (equal(base, mine)) return theirs;
  if (!isObject(mine) || !isObject(theirs)) return mine;
  const result = {};
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const value = mergeValue(isObject(base) ? base[key] : undefined, mine[key], theirs[key]);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/** Merge documents: `src` as text, everything else by value (your own choice where both sides made one). */
export function mergeDocuments({ base, mine, theirs, prefer, once }) {
  const { text, clean, conflicts } = mergeText(base.src, mine.src, theirs.src, { prefer, once });
  return { doc: { ...mergeValue(base, mine, theirs), src: text }, clean, conflicts };
}
