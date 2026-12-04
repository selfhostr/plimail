// Search in the open message: the text of each body frame is wrapped in <mark data-find> as the reader types.
// The frames are same-origin (SANDBOX has allow-same-origin) and only the mark elements are added, the
// message's own markup is never rewritten, and clearing puts the text nodes back as they were.

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA']);

export function clearFind(doc: Document): void {
  const marks = [...doc.querySelectorAll('mark[data-find]')];
  for (const m of marks) {
    const parent = m.parentNode;
    if (!parent) continue;
    parent.replaceChild(doc.createTextNode(m.textContent ?? ''), m);
    parent.normalize();
  }
}

/** Marks every case-insensitive occurrence of `query` in `doc`'s text and returns the marks, in order. */
export function markFind(doc: Document, query: string): HTMLElement[] {
  clearFind(doc);
  const needle = query.toLocaleLowerCase();
  if (!needle || !doc.body) return [];
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (parent && !SKIP.has(parent.tagName)) nodes.push(n as Text);
  }
  const marks: HTMLElement[] = [];
  for (const node of nodes) {
    const text = node.data;
    const lower = text.toLocaleLowerCase();
    // A character whose lower case has another length would shift the offsets: leave that node alone.
    if (lower.length !== text.length) continue;
    const at: number[] = [];
    for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + needle.length)) at.push(i);
    const local: HTMLElement[] = [];
    // From the end, so the earlier offsets stay true while the node is cut.
    for (const start of at.reverse()) {
      const hit = node.splitText(start);
      hit.splitText(needle.length);
      const mark = doc.createElement('mark');
      mark.setAttribute('data-find', '');
      mark.style.background = '#ffd54a';
      mark.style.color = '#000';
      hit.parentNode?.replaceChild(mark, hit);
      mark.appendChild(hit);
      local.unshift(mark);
    }
    marks.push(...local);
  }
  return marks;
}

/** Makes `marks[index]` the current one (stronger colour) and scrolls it into view. */
export function focusMark(marks: readonly HTMLElement[], index: number): void {
  marks.forEach((m, i) => {
    m.style.background = i === index ? '#ff9800' : '#ffd54a';
  });
  marks[index]?.scrollIntoView?.({ block: 'center' });
}
