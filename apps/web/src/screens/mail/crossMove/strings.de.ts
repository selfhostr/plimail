import type { Shape } from '../../../i18n/core.ts';
import type { cm as fr } from './strings.ts';

const mails = (n: number) => (n === 1 ? '1 Nachricht' : `${n} Nachrichten`);

export const cm: Shape<typeof fr> = {
  where: (account: string, folder: string) => `${account} › ${folder}`,
  progress: (done: number, total: number, where: string) => `Wird nach ${where} verschoben… ${done}/${total}`,
  done: (n: number, where: string) =>
    n === 1 ? `Nachricht nach ${where} verschoben.` : `${n} Nachrichten nach ${where} verschoben.`,
  notMoved: (n: number) =>
    n === 1
      ? '1 Nachricht wurde nicht verschoben: Sie ist an ihrem Platz geblieben.'
      : `${n} Nachrichten wurden nicht verschoben: Sie sind an ihrem Platz geblieben.`,
  noMessageId: (n: number) =>
    n === 1
      ? '1 Nachricht ohne Kennung (Message-ID) wurde nicht verschoben: Nichts könnte belegen, dass genau sie gelöscht würde.'
      : `${n} Nachrichten ohne Kennung (Message-ID) wurden nicht verschoben: Nichts könnte belegen, dass genau sie gelöscht würden.`,
  inBoth: (n: number) =>
    n === 1
      ? '1 Nachricht liegt jetzt in beiden Konten: Die Kopie ist angekommen, aber das Original konnte nicht entfernt werden.'
      : `${mails(n)} liegen jetzt in beiden Konten: Die Kopien sind angekommen, aber die Originale konnten nicht entfernt werden.`,
  maybeBoth: (n: number) =>
    n === 1
      ? '1 Nachricht ist vielleicht doppelt: Ihre Kopie konnte nicht geprüft werden, das Original ist an seinem Platz geblieben.'
      : `${mails(n)} sind vielleicht doppelt: Ihre Kopien konnten nicht geprüft werden, die Originale sind an ihrem Platz geblieben.`,
  stopped: (n: number) =>
    n === 1
      ? 'Das Verschieben wurde unterbrochen: 1 Nachricht wurde nicht bearbeitet.'
      : `Das Verschieben wurde unterbrochen: ${n} Nachrichten wurden nicht bearbeitet.`,
};
