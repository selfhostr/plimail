import type { Shape } from '../../../i18n/core.ts';
import type { cm as fr } from './strings.ts';

const mails = (n: number) => (n === 1 ? '1 message' : `${n} messages`);

export const cm: Shape<typeof fr> = {
  where: (account: string, folder: string) => `${account} › ${folder}`,
  progress: (done: number, total: number, where: string) => `Moving to ${where}… ${done}/${total}`,
  done: (n: number, where: string) =>
    n === 1 ? `Message moved to ${where}.` : `${n} messages moved to ${where}.`,
  notMoved: (n: number) =>
    n === 1
      ? '1 message was not moved: it stayed where it was.'
      : `${n} messages were not moved: they stayed where they were.`,
  noMessageId: (n: number) =>
    n === 1
      ? '1 message without an identifier (Message-ID) was not moved: nothing could prove it is the one that would be deleted.'
      : `${n} messages without an identifier (Message-ID) were not moved: nothing could prove they are the ones that would be deleted.`,
  inBoth: (n: number) =>
    n === 1
      ? '1 message is now in both accounts: the copy arrived, but the original could not be removed.'
      : `${mails(n)} are now in both accounts: the copies arrived, but the originals could not be removed.`,
  maybeBoth: (n: number) =>
    n === 1
      ? '1 message may be duplicated: its copy could not be checked, the original stayed where it was.'
      : `${mails(n)} may be duplicated: their copies could not be checked, the originals stayed where they were.`,
  stopped: (n: number) =>
    n === 1
      ? 'The move stopped: 1 message was not handled.'
      : `The move stopped: ${n} messages were not handled.`,
};
