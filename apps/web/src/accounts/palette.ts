// The colour an account wears everywhere (sidebar, message rows, reading pane). The server keeps it in
// `account.color`; this is the set Réglages › Comptes offers, and the guard for what comes back.

export const ACCOUNT_COLORS = [
  '#4f8cff',
  '#e0634b',
  '#2fa66a',
  '#b06be0',
  '#e0a93a',
  '#1fa8b8',
  '#d8568f',
  '#8a919c',
] as const;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A colour safe to put in a style attribute: a hex value, else the neutral grey. */
export function safeColor(color: string | null | undefined): string {
  return color && HEX.test(color.trim()) ? color.trim() : '#8a919c';
}

/** The first palette colour no account wears yet (the palette starts over once all are taken). */
export function nextFreeColor(taken: readonly string[]): string {
  const used = new Set(taken.map((c) => c.trim().toLowerCase()));
  return (
    ACCOUNT_COLORS.find((c) => !used.has(c)) ??
    ACCOUNT_COLORS[taken.length % ACCOUNT_COLORS.length] ??
    '#4f8cff'
  );
}

/**
 * The colour an account is drawn in, everywhere: its own when valid, else one picked from the palette by its id
 * (the same account always gets the same colour, in the sidebar and in the lists).
 */
export function accountColor(account: { id: string; color?: string | null }): string {
  const c = account.color?.trim();
  if (c && HEX.test(c)) return c;
  let h = 0;
  for (const ch of account.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ACCOUNT_COLORS[h % ACCOUNT_COLORS.length] ?? '#8a919c';
}
