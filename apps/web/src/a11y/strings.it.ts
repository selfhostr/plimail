import type { Shape } from '../i18n/core.ts';
import type { ta11y as fr } from './strings.ts';
export const ta11y: Shape<typeof fr> = {
  newMail: (added: number, total: number) =>
    `${added === 1 ? '1 nuovo messaggio' : `${added} nuovi messaggi`}, ${total} da leggere`,
};
