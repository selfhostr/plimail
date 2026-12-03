// Texts of the multi-account features.
export const m = {
  dot: (name: string) => `Compte ${name}`,
  filter: {
    label: 'Filtrer par compte',
    all: 'Tous',
    unreadStale: 'dernier relevé, pas à jour',
  },
  unread: (n: number) => (n === 1 ? '1 non lu' : `${n} non lus`),
  unreadStale: (n: number) => `environ ${n} non lus (dernier relevé du serveur, peut-être pas à jour)`,
  unreadUnknown: 'Non lus inconnus pour le moment',
  reorder: {
    handle: (name: string) => `Déplacer le compte ${name}`,
    hint: 'Glissez pour réordonner, ou Alt + flèche haut ou bas.',
    moved: (name: string, pos: number, total: number) => `${name} déplacé en position ${pos} sur ${total}`,
    error: "L'ordre des comptes n'a pas pu être enregistré.",
  },
  goTo: (name: string) => `Aller au compte ${name}`,
  goToKeywords: 'compte boîte courrier basculer changer',
  help: { goTo: 'Aller au compte 1 à 9', keys: ['g', '1…9'] as const },
  color: {
    label: 'Couleur',
    option: (c: string) => `Couleur ${c}`,
    names: {
      '#4f8cff': 'bleu',
      '#e0634b': 'rouge',
      '#2fa66a': 'vert',
      '#b06be0': 'violet',
      '#e0a93a': 'ambre',
      '#1fa8b8': 'turquoise',
      '#d8568f': 'rose',
      '#8a919c': 'gris',
    } as Record<string, string>,
  },
  receivedOn: (name: string) => `Reçu sur ${name}`,
};
