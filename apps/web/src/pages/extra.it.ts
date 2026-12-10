import type { Shape } from '../i18n/core.ts';
import type { cl as fr } from './extra.ts';

export const cl: Shape<typeof fr> = {
  news: [
    {
      title: 'Tavolozza dei comandi',
      text: "Ctrl+K (⌘K su Mac) porta a una cartella, a una schermata o a un'impostazione ed esegue un'azione.",
    },
    {
      title: 'Aiuto e scorciatoie',
      text: 'Il tasto ? mostra le scorciatoie; la pagina Aiuto aggiunge gli operatori di ricerca e le FAQ.',
    },
    { title: 'Tema chiaro', text: 'Chiaro, scuro o quello del sistema, in Impostazioni › Generali.' },
    {
      title: 'Assistente IA',
      text: 'Riassumi, rispondi, riformula: disattivato finché non lo attivi.',
    },
  ],
};
