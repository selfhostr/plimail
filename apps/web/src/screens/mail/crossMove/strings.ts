// Texts of a move to a folder of another account: the progress notice and its result.
import { defineStrings } from '../../../i18n/core.ts';

const mails = (n: number) => (n === 1 ? '1 mail' : `${n} mails`);

export const cm = defineStrings('screens.mail.crossMove.strings.cm', {
  /** « Perso › Archives »: the account, then the folder. */
  where: (account: string, folder: string) => `${account} › ${folder}`,
  progress: (done: number, total: number, where: string) => `Déplacement vers ${where}… ${done}/${total}`,
  done: (n: number, where: string) =>
    n === 1 ? `Mail déplacé vers ${where}.` : `${n} mails déplacés vers ${where}.`,
  notMoved: (n: number) =>
    n === 1
      ? "1 mail n'a pas été déplacé : il est resté à sa place."
      : `${n} mails n'ont pas été déplacés : ils sont restés à leur place.`,
  noMessageId: (n: number) =>
    n === 1
      ? "1 mail sans identifiant (Message-ID) n'a pas été déplacé : rien ne prouverait que c'est bien lui qui serait effacé."
      : `${n} mails sans identifiant (Message-ID) n'ont pas été déplacés : rien ne prouverait que ce sont bien eux qui seraient effacés.`,
  inBoth: (n: number) =>
    n === 1
      ? "1 mail est maintenant dans les deux comptes : la copie est arrivée, mais l'original n'a pas pu être retiré."
      : `${mails(n)} sont maintenant dans les deux comptes : les copies sont arrivées, mais les originaux n'ont pas pu être retirés.`,
  maybeBoth: (n: number) =>
    n === 1
      ? "1 mail est peut-être en double : sa copie n'a pas pu être vérifiée, l'original est resté à sa place."
      : `${mails(n)} sont peut-être en double : leurs copies n'ont pas pu être vérifiées, les originaux sont restés à leur place.`,
  stopped: (n: number) =>
    n === 1
      ? "Le déplacement s'est interrompu : 1 mail n'a pas été traité."
      : `Le déplacement s'est interrompu : ${n} mails n'ont pas été traités.`,
});
