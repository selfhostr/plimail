import type { Shape } from '../../../i18n/core.ts';
import type { tr as fr } from './moreStrings.ts';

export const tr: Shape<typeof fr> = {
  to: 'Replying to',
  cancel: 'Cancel the reply',
  open: (name: string, start: string) => `In reply to ${name}${start && `: ${start}`}`,
  file: 'Attachment',
  voice: 'Voice message',
  gone: 'The message you were replying to no longer exists. Your text is kept.',
};
