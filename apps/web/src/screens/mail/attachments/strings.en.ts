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
  preview: (name: string) => `Preview of ${name}`,
};
