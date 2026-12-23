// How a typed word finds a setting: without accents or capitals, from the start of a word or inside it, with one slip
// of the keyboard (two in a long word). Every typed word must be found; the name counts more than the rest.

/** Lower case, accents dropped, apostrophes and hyphens as spaces. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’«»"“”().,:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether `a` becomes `b` with at most `max` letters added, dropped, changed or swapped with their neighbour. */
export function near(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let cost = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
      row.push(cost);
    }
    before = last;
    last = row;
  }
  return (last[b.length] ?? max + 1) <= max;
}

/** 0: a word starts with it; 1: a word holds it; 2: a slip away from a word or from its start; null: not there. */
function wordScore(typed: string, words: readonly string[]): number | null {
  if (words.some((w) => w.startsWith(typed))) return 0;
  if (typed.length >= 3 && words.some((w) => w.includes(typed))) return 1;
  const slips = typed.length >= 8 ? 2 : typed.length >= 4 ? 1 : 0;
  if (slips === 0) return null;
  // The first letter is rarely the wrong one, and « ton » is not « son ».
  const close = words.some(
    (w) =>
      w[0] === typed[0] &&
      (near(typed, w, slips) || (w.length > typed.length && near(typed, w.slice(0, typed.length), slips))),
  );
  return close ? 2 : null;
}

export type Searchable = { name: string; group: string; words: string };

/** The lower the better; null when a typed word is nowhere. */
export function score(query: string, item: Searchable): number | null {
  const q = fold(query);
  if (!q) return null;
  const name = fold(item.name);
  if (name.startsWith(q)) return 0;
  const fields = [name, fold(item.words), fold(item.group)].map((f) => f.split(' '));
  let worst = 0;
  for (const typed of q.split(' ')) {
    let best: number | null = null;
    fields.forEach((words, field) => {
      const found = wordScore(typed, words);
      // Any field without a slip comes before the best field with one.
      if (found !== null) best = Math.min(best ?? 99, found === 2 ? 10 + field : 1 + field * 2 + found);
    });
    if (best === null) return null;
    worst = Math.max(worst, best);
  }
  return worst;
}
