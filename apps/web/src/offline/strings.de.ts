import type { Shape } from '../i18n/core.ts';
import type { ot as fr } from './strings.ts';
export const ot: Shape<typeof fr> = {
  pending: (n: number) => (n === 1 ? '1 ausstehende Aktion' : `${n} ausstehende Aktionen`),
  sending: (n: number) =>
    n === 1 ? '1 ausstehende Aktion wird gesendet…' : `${n} ausstehende Aktionen werden gesendet…`,
  hint: 'Gelesen, ungelesen und Markierungen werden gesendet, sobald das Netzwerk wieder verfügbar ist. Archivieren, Verschieben und Löschen warten auf das Netzwerk.',
  needsNetwork:
    'Offline: Archivieren, Verschieben, Löschen und Zurückstellen benötigen das Netzwerk. Es wurde nichts ausgeführt.',
  folderNeedsNetwork: 'Offline: Ordner können nur mit Netzwerk geändert werden. Es wurde nichts ausgeführt.',
  flag: {
    read: { on: 'als gelesen markieren', off: 'als ungelesen markieren' },
    starred: { on: 'markieren', off: 'Markierung entfernen' },
  },
  refused: {
    gone: (what: string) =>
      `Eine ausstehende Aktion (${what}) konnte nicht ausgeführt werden: Die Nachricht existiert nicht mehr.`,
    other: (what: string) => `Eine ausstehende Aktion (${what}) wurde vom Server abgelehnt.`,
  },
  dismiss: 'Schliessen',
};
