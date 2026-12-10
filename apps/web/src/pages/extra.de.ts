import type { Shape } from '../i18n/core.ts';
import type { cl as fr } from './extra.ts';

export const cl: Shape<typeof fr> = {
  news: [
    {
      title: 'Befehlspalette',
      text: 'Ctrl+K (⌘K auf dem Mac) springt zu einem Ordner, einer Ansicht oder einer Einstellung und führt eine Aktion aus.',
    },
    {
      title: 'Hilfe und Tastenkürzel',
      text: 'Die Taste ? zeigt die Tastenkürzel; die Hilfeseite ergänzt Suchoperatoren und FAQ.',
    },
    { title: 'Helles Design', text: 'Hell, dunkel oder wie das System, unter Einstellungen › Allgemein.' },
    {
      title: 'KI-Assistent',
      text: 'Zusammenfassen, antworten, umformulieren: ausgeschaltet, bis er aktiviert wird.',
    },
  ],
};
