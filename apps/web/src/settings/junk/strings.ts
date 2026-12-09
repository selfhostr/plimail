// The texts of Réglages > Courrier indésirable.
export const jt = {
  filter: 'Filtre automatique',
  filterHint:
    'Le nouveau courrier qui arrive dans la boîte de réception est examiné. Celui que le filtre juge indésirable avec assez de certitude va dans Indésirables : il n’est jamais supprimé.',
  on: 'Classer le courrier indésirable automatiquement',
  onHint:
    'Chaque « Signaler comme indésirable » et « Pas indésirable » lui apprend ce que vous voulez recevoir, même désactivé.',
  active: 'Actif',
  off: 'Désactivé',
  threshold: 'Certitude demandée',
  thresholdHint:
    'Plus elle est haute, moins le filtre se trompe, mais plus il laisse passer de courrier indésirable.',
  levels: { 0.99: 'Très prudent', 0.95: 'Équilibré', 0.9: 'Plus strict' } as Record<number, string>,
  level: (threshold: number) => `${Math.round(threshold * 100)} %`,

  learned: 'Ce qu’il a appris',
  examples: (spam: number, ham: number) =>
    `${spam} ${spam > 1 ? 'messages indésirables' : 'message indésirable'} et ${ham} ${ham > 1 ? 'messages voulus' : 'message voulu'}`,
  notYet: (min: number) =>
    `Il lui faut au moins ${min} exemples de chaque sorte. D’ici là, seuls les signes évidents comptent et il ne déplace presque rien.`,
  learn: 'Apprendre de mes dossiers',
  learnHint:
    'Prend le dossier Indésirables comme exemple de courrier indésirable, et la boîte de réception (au-delà de 3 jours) comme courrier voulu. Vos propres choix restent prioritaires.',
  learning: 'Apprentissage…',
  learnedNow: (spam: number, ham: number) => `Appris : ${spam} indésirables et ${ham} voulus de plus.`,
  forget: 'Tout oublier',
  forgetTitle: 'Oublier ce que le filtre a appris ?',
  forgetBody:
    'Le filtre repart de zéro. Vos messages ne sont pas touchés, et vos prochains choix lui réapprendront.',
  forgot: 'Le filtre a tout oublié.',

  journal: 'Derniers classements',
  journalHint:
    'Un message mal classé revient dans la boîte de réception avec « Pas indésirable » : le filtre en tient compte.',
  journalEmpty: 'Le filtre n’a encore rien déplacé.',
  journalLabel: 'Messages classés automatiquement',
  moved: 'Déplacé dans Indésirables',
  overturned: 'Remis en boîte de réception',
  failed: 'Le serveur a refusé le déplacement',
  readOnly: 'Aurait été déplacé (lecture seule)',
  noSubject: '(sans objet)',
  certainty: (score: number) => `certitude ${Math.round(score * 100)} %`,

  saved: 'Filtre enregistré.',
  error: 'Le réglage n’a pas pu être enregistré. Réessayez.',
  learnError: 'L’apprentissage a échoué. Réessayez.',
};
