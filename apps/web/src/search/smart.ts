// A smart folder counts the unread mail that its search finds, unless the search already says read or unread.
export const COUNT_LIMIT = 200;

export function countQuery(q: string): string {
  return /(^|\s)is:(un)?read\b/i.test(q) ? q : `${q} is:unread`;
}
