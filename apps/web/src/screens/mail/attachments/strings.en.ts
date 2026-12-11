import type { Shape } from '../../../i18n/core.ts';
import type { at as fr } from './strings.ts';

export const at: Shape<typeof fr> = {
  count: (n: number) => (n === 1 ? '1 attachment' : `${n} attachments`),
  jump: (n: number) => (n === 1 ? '1 attachment, go to the file' : `${n} attachments, go to the files`),
  downloadAll: 'Download all',
  download: 'Download',
  openApart: 'Open separately',
  downloadName: (name: string) => `Download ${name}`,
  openApartName: (name: string) => `Open ${name} in a new tab`,
  more: (n: number) => `+ ${n} more`,
  fewer: 'Show fewer',
  strip: 'Shortcuts to the files',
  preview: (name: string) => `Preview of ${name}`,
};
