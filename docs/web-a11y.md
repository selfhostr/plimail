# Accessibilité du web

Audit du 3 décembre 2026, sur les écrans de `main` avec les fixtures MSW. Le test
`apps/web/e2e/a11y.spec.ts` refait tout ce qui suit à chaque PR et échoue si un point revient.

## Ce qui est vérifié

| Point                      | Comment                                                                                                                                                                                                                             | Résultat sur `main` avant cette PR                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| axe, thème sombre et clair | 33 états (les écrans du test des boutons morts, menus, palette, aide, fiche d'événement, réglages, administration) plus 4 dialogues : formulaire d'événement, menu du profil, nouvelle liste, confirmation « Reconstruire l'index » | aucune violation, contrastes AA compris                            |
| Au clavier seul            | lire un mail (Tab jusqu'à la liste, Entrée, Tab jusqu'à la barre de la lecture), créer un événement, créer une tâche, ouvrir les Réglages par le menu du profil et changer le thème aux flèches                                     | tout passe                                                         |
| Titres                     | un seul `h1` par écran, aucun niveau sauté                                                                                                                                                                                          | tout passe                                                         |
| Focus rendu à la fermeture | menus « … », Assistant IA, réactions, menu du profil, formulaire d'événement, fiche d'événement, nouvelle liste, confirmation de l'index, palette ⌘K, aide des raccourcis, ouverts au clavier puis fermés par Échap                 | **fiche d'événement : en échec**                                   |
| Annonces                   | le résultat d'une action est écrit dans une région live déjà présente                                                                                                                                                               | **« Lancée », « Enregistré », « Vérifié à », réactions : non lus** |
| Nouveaux mails             | la hausse du compteur de non-lus est annoncée, sur tous les écrans                                                                                                                                                                  | **rien n'était annoncé**                                           |
| Mouvement réduit           | avec `prefers-reduced-motion: reduce`, aucune transition ni animation de plus de 20 ms, palette ouverte ; sans, il y en a                                                                                                           | tout passe                                                         |

## Corrigé ici

- **Fiche d'un événement** : ouverte au clavier, le focus restait sur la page pendant une demi-seconde. React Aria
  donne le focus à la fiche avant qu'elle soit placée, échoue, puis réessaie 500 ms plus tard. Pendant ce temps,
  Échap et Tab ne faisaient rien, et la fiche fermée ne rendait pas le focus à l'événement. La fiche prend
  maintenant le focus dès qu'elle est placée, à l'image suivante.
- **Une région live pour toute la page** (`src/a11y/Announcer.tsx`, `announce()` et `useAnnounce()`). Un
  `role="status"` inséré en même temps que son texte n'est souvent pas lu. Les résultats d'actions passent
  maintenant par une région toujours présente : `Status` des Réglages avec `live` (Synchroniser, Relire,
  Vérifier, exports), avis des règles et du répondeur, comptes mail et DAV, « échoue encore » d'un compte,
  réaction envoyée.
- **Nouveaux mails** : quand le total des non-lus monte, la région dit « 2 nouveaux mails, 14 non lus », sur
  n'importe quel écran. Rien n'est dit au premier chargement ni quand des mails sont lus.

## Laissé aux PR en vol (commentaire posté sur chacune)

- **#249** Contacts : « Nouveau contact » ne fait encore rien sur `main`, donc le parcours « créer un contact
  au clavier » attend #249. À ajouter dans `a11y.spec.ts` avec la PR.
- **#265** Assistant IA : « 2 tâches créées » et « Ajouté à l'agenda » sont des `role="status"` insérés avec
  leur texte. Passer par `useAnnounce`.
- **#224 / #305** Écrire : rendre le focus à « Écrire », « Répondre » ou à la ligne d'origine quand Écrire se
  ferme, et annoncer « Envoyé » / « Annulé » par `announce()`.
- **#242, #294, #299, #307, #362** : annonces (annuler, déplacer, rappel), focus à l'ouverture des popovers
  ouverts depuis un bouton natif (voir la fiche d'événement), et ajout de leurs dialogues aux états de
  `a11y.spec.ts`.
