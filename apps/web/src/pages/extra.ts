// The release notes listed by changelog.ts.
import { defineStrings } from '../i18n/core.ts';

export const cl = defineStrings('pages.extra.cl', {
  news: [
    {
      title: 'Palette de commandes',
      text: 'Ctrl+K (⌘K sur Mac) mène à un dossier, un écran ou un réglage, et lance une action.',
    },
    {
      title: 'Aide et raccourcis',
      text: 'La touche ? affiche les raccourcis ; la page Aide ajoute les opérateurs de recherche et une FAQ.',
    },
    { title: 'Thème clair', text: 'Clair, sombre ou celui du système, dans Réglages › Général.' },
    {
      title: 'Assistant IA',
      text: 'Résumer, répondre, reformuler : désactivé tant que vous ne l’activez pas.',
    },
  ],
});
