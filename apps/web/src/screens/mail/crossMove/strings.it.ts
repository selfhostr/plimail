import type { Shape } from '../../../i18n/core.ts';
import type { cm as fr } from './strings.ts';

const mails = (n: number) => (n === 1 ? '1 messaggio' : `${n} messaggi`);

export const cm: Shape<typeof fr> = {
  where: (account: string, folder: string) => `${account} › ${folder}`,
  progress: (done: number, total: number, where: string) => `Spostamento in ${where}… ${done}/${total}`,
  done: (n: number, where: string) =>
    n === 1 ? `Messaggio spostato in ${where}.` : `${n} messaggi spostati in ${where}.`,
  notMoved: (n: number) =>
    n === 1
      ? '1 messaggio non è stato spostato: è rimasto al suo posto.'
      : `${n} messaggi non sono stati spostati: sono rimasti al loro posto.`,
  noMessageId: (n: number) =>
    n === 1
      ? '1 messaggio senza identificativo (Message-ID) non è stato spostato: niente proverebbe che sia proprio lui a essere cancellato.'
      : `${n} messaggi senza identificativo (Message-ID) non sono stati spostati: niente proverebbe che siano proprio loro a essere cancellati.`,
  inBoth: (n: number) =>
    n === 1
      ? "1 messaggio ora è in entrambi gli account: la copia è arrivata, ma l'originale non è stato rimosso."
      : `${mails(n)} ora sono in entrambi gli account: le copie sono arrivate, ma gli originali non sono stati rimossi.`,
  maybeBoth: (n: number) =>
    n === 1
      ? "1 messaggio potrebbe essere doppio: la sua copia non è stata verificata, l'originale è rimasto al suo posto."
      : `${mails(n)} potrebbero essere doppi: le loro copie non sono state verificate, gli originali sono rimasti al loro posto.`,
  stopped: (n: number) =>
    n === 1
      ? 'Lo spostamento si è interrotto: 1 messaggio non è stato elaborato.'
      : `Lo spostamento si è interrotto: ${n} messaggi non sono stati elaborati.`,
};
