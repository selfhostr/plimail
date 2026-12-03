# Boutons morts du web

Audit du 2 décembre 2026 : chaque bouton, lien, élément de menu, onglet, case et raccourci de chaque écran,
cliqué un par un depuis une page neuve. Un clic doit faire quelque chose que l'utilisateur voit ou que le
serveur reçoit : une navigation, une requête, un dialogue, un changement de la page, un focus envoyé dans un
champ, un téléchargement. Sinon l'élément est **mort**.

- **Démo réelle** (`http://192.168.10.12:8080`, compte `demo`), en lecture seule : les requêtes qui écrivent
  sont interceptées et répondues par le navigateur, elles n'atteignent jamais les boîtes de la démo. Sur la
  démo, une lecture (`GET`) ne compte pas comme effet, parce que la page en fait aussi d'elle-même.
- **Build de `main` avec MSW** (`vite build --mode mock`), les mêmes données que les maquettes.
- Le test `apps/web/e2e/dead-buttons.spec.ts` refait la seconde moitié à chaque PR : il échoue sur un élément
  cliquable qui ne fait rien, qui finit en erreur ou qui mène à une page « arrive à l'étape suivante ».
  Il prend au plus 2 éléments du même genre (les lignes d'une liste), 12 dans la palette.

Écrans parcourus : colonne de gauche (Courrier, Agenda, Contacts, Tâches, Réglages, Administration), À venir, profil et barre
des applications, liste du courrier, lecture et sa barre d'outils, menus Répondre, « … » et Assistant IA,
réactions, palette ⌘K, aide des raccourcis, agenda (semaine, jour, mois) et fiche d'un événement, contacts et fiche d'un contact,
tâches, les dix sections des Réglages, les quatre de l'Administration (#296, ajoutées au test après l'audit), et les raccourcis du courrier (`j`, `k`, `o`, Entrée, `e`, `#`, `s`,
`?`, Ctrl+K). Il n'y a pas de menu contextuel sur les lignes de mails : le clic droit ouvre celui du
navigateur (#242 en ajoute un sur les dossiers).

## Ce qui ne marchait pas

| Écran                       | Élément                                                                                                | Résultat                                                 | Cause                                                 | Suite                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Colonne de gauche, Courrier | Écrire                                                                                                 | mort                                                     | aucun `onPress` : l'écran Écrire n'est pas sur `main` | **#224** (branche `openCompose`)                                                                             |
| Colonne de gauche, Agenda   | Nouvel événement                                                                                       | mort                                                     | bouton commun du Shell sans action                    | **#237** (`?new=1`), fusionnée pendant l'audit                                                               |
| Colonne de gauche, Contacts | Nouveau contact                                                                                        | mort                                                     | même bouton, sans action                              | **#249** (`/contacts?new=1`)                                                                                 |
| Palette ⌘K                  | Écrire                                                                                                 | ferme la palette, rien d'autre                           | la commande `compose` n'a aucun écouteur              | **corrigé ici** : désactivée, « Bientôt » ; #224 doit ajouter `useCommand('compose')` et retirer `soon`      |
| Palette ⌘K                  | Nouvel événement                                                                                       | va à l'agenda, aucun formulaire                          | aucun écouteur `newEvent` sur `main`                  | **#237** (`useCommand('newEvent')`), fusionnée                                                               |
| Lecture, menu Répondre      | Répondre, Répondre à tous, Transférer                                                                  | désactivés sans explication                              | Écrire absent                                         | **corrigé ici** : étiquette « Bientôt » ; à brancher quand #224 arrive (#224 ne les branche pas encore)      |
| Agenda                      | Aujourd'hui (semaine en cours)                                                                         | mort                                                     | revient à la période déjà affichée                    | **corrigé ici** : ramène la ligne de l'heure actuelle (jour, semaine) ou met le focus sur aujourd'hui (mois) |
| Agenda, mini-mois           | jours du mois voisin (30 nov., 1–3 janv.)                                                              | désactivés sans raison                                   | `isDisabled={!inMonth}`                               | **corrigé ici** : estompés, ils ouvrent leur semaine                                                         |
| Agenda                      | Jour, Mois, Rechercher                                                                                 | désactivés sans explication                              | vues pas encore faites                                | **#237**, fusionnée                                                                                          |
| Réglages › Avancé           | Vérifier                                                                                               | semble mort : le même « À jour » revient                 | rien ne dit que la vérification a eu lieu             | **corrigé ici** : « Vérifié à HH:MM:SS »                                                                     |
| Tâches (MSW)                | Ouvrir le mail                                                                                         | « Message introuvable »                                  | la fixture répondait l'id 9000, absent des mails      | **corrigé ici** : la fixture renvoie le vrai mail                                                            |
| Fiche contact (MSW)         | Retirer du groupe                                                                                      | erreur 502                                               | MSW ne répond pas `addressBooks.updateContact`        | **#249** (handler MSW)                                                                                       |
| Fiche contact               | Écrire un mail                                                                                         | ouvre le client mail du système (`mailto:`)              | pas d'Écrire interne                                  | **#249** puis **#224**                                                                                       |
| Colonne de gauche, Tâches   | Nouvelle liste (bientôt)                                                                               | désactivé, explication seulement pour un lecteur d'écran | pas de route MKCOL                                    | **#251** (`newList`)                                                                                         |
| Réglages                    | Signatures, Règles, Notifications, Agenda, Contacts, Sécurité, Avancé (et leurs entrées de la palette) | page « Bientôt »                                         | sections pas faites                                   | **#245**, fusionnée pendant l'audit                                                                          |
| Démo, toutes les pages      | —                                                                                                      | `404 GET /api/ai/settings` à chaque chargement           | route IA pas encore dans l'API                        | **#265** (routes IA réelles, déjà demandée sur #49)                                                          |

Aucune route manquante n'a été trouvée pour les corrections faites ici : pas de nouvelle DEMANDE sur #49.

Sur la démo, « Signature de … » paraît mort parce que sa liste n'a qu'un choix (« Aucune », la démo n'a pas
de signature) : le test le compte maintenant comme déjà choisi.

Sur la démo, les écritures interceptées font apparaître « response … does not match the contract » (le
navigateur répond `{}`) : c'est l'interception, pas un défaut de l'app.

## Résultats complets

Après les corrections de cette PR, sur le build MSW (avant la fusion de #237) : 3 boutons morts et 1 erreur. #237 a depuis réparé « Nouvel événement » et les vues Jour et Mois ; restent « Écrire » (#224), « Nouveau contact » et « Retirer du groupe » (#249), que le test nomme. Les « désactivé sans explication » restants sont des états de contexte : la première règle ne monte pas, un formulaire sans changement n'a rien à enregistrer.

#### Démo réelle, avant les corrections (son build date d'avant cette PR)

| Écran                            | Élément                                                      | Résultat                   | Effet observé                                  |
| -------------------------------- | ------------------------------------------------------------ | -------------------------- | ---------------------------------------------- |
| Colonne de gauche (Courrier)     | Écrire                                                       | MORT                       | —                                              |
| Colonne de gauche (Courrier)     | Toutes les boîtes 8 8 non lus                                | déjà là                    | —                                              |
| Colonne de gauche (Courrier)     | ▾ Perso 6 6 non lus                                          | ok                         | page modifiée                                  |
| Colonne de gauche (Courrier)     | Réception 6 6 non lus                                        | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Envoyés                                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Brouillons                                                   | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Archives                                                     | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Indésirables 1 1 non lu                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Corbeille                                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Factures                                                     | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Newsletters                                                  | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Projets                                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Copropriété 1 1 non lu                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Rénovation                                                   | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | Voyages                                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Courrier)     | ▸ Atelier Lumière 2 2 non lus                                | ok                         | page modifiée                                  |
| À venir (colonne de gauche)      | À venir                                                      | ok                         | page modifiée                                  |
| Profil et barre des applications | C Camille Martin Profil et réglages                          | ok                         | navigation, page modifiée                      |
| Profil et barre des applications | Courrier                                                     | déjà là                    | —                                              |
| Profil et barre des applications | Agenda                                                       | ok                         | navigation, page modifiée, défilement          |
| Profil et barre des applications | Contacts                                                     | ok                         | navigation, page modifiée                      |
| Profil et barre des applications | Tâches                                                       | ok                         | navigation, page modifiée                      |
| Courrier, liste                  | Julien Moreau, Arrivée en direct 18:25:30, 19:25, non lu     | ok                         | navigation, requête, page modifiée             |
| Courrier, liste                  | Julien Moreau, Arrivée en direct 18:24:21, 19:24, non lu     | ok                         | navigation, requête, page modifiée             |
| Courrier, liste                  | Julien Moreau, Arrivée en direct 15:49:32, 16:49             | ok                         | navigation, requête, page modifiée             |
| Courrier, liste                  | Afficher les mails du fil                                    | ok                         | page modifiée                                  |
| Courrier, liste                  | Afficher les mails du fil                                    | ok                         | page modifiée                                  |
| Courrier, liste                  | Suivre ce mail                                               | ok                         | requête                                        |
| Courrier, liste                  | Suivre ce mail                                               | ok                         | requête                                        |
| Courrier, liste                  | Suivre ce mail                                               | ok                         | requête                                        |
| Lecture                          | Répondre, répondre à tous ou transférer                      | ok                         | page modifiée, focus                           |
| Lecture                          | Assistant IA                                                 | ok                         | page modifiée, focus                           |
| Lecture                          | Archiver                                                     | ok                         | navigation, requête, page modifiée, focus      |
| Lecture                          | Supprimer                                                    | ok                         | navigation, requête, page modifiée, focus      |
| Lecture                          | Plus d'actions                                               | ok                         | page modifiée, focus                           |
| Lecture                          | Afficher ce mail en clair ou en sombre                       | ok                         | requête, page modifiée                         |
| Lecture                          | Réagir avec un emoji                                         | ok                         | page modifiée, focus                           |
| Menu Répondre                    | Répondre                                                     | désactivé sans explication | —                                              |
| Menu Répondre                    | Répondre à tous                                              | désactivé sans explication | —                                              |
| Menu Répondre                    | Transférer                                                   | désactivé sans explication | —                                              |
| Menu « … »                       | Marquer comme lu                                             | ok                         | requête, page modifiée                         |
| Réactions                        | 👍                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | ❤️                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 😂                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 🎉                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 🙏                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 👀                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | ✅                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 😮                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 😢                                                           | ok                         | requête, page modifiée                         |
| Réactions                        | 🔥                                                           | ok                         | requête, page modifiée                         |
| Palette ⌘K                       | Écrire                                                       | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Nouvelle tâche                                               | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Nouvel événement                                             | ok                         | navigation, page modifiée, défilement          |
| Palette ⌘K                       | Toutes les boîtes                                            | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Réception Perso                                              | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Envoyés Perso                                                | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Brouillons Perso                                             | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Archives Perso                                               | ok                         | navigation, page modifiée                      |
| Palette ⌘K                       | Indésirables Perso                                           | ok                         | navigation, page modifiée, défilement          |
| Palette ⌘K                       | Corbeille Perso                                              | ok                         | navigation, page modifiée, défilement          |
| Palette ⌘K                       | Factures Perso                                               | ok                         | navigation, page modifiée, défilement          |
| Palette ⌘K                       | Newsletters Perso                                            | ok                         | navigation, page modifiée, défilement          |
| Aide des raccourcis              | Fermer                                                       | ok                         | fermeture                                      |
| Colonne de gauche (Agenda)       | Nouvel événement                                             | MORT                       | —                                              |
| Colonne de gauche (Agenda)       | Mois précédent                                               | ok                         | page modifiée                                  |
| Colonne de gauche (Agenda)       | Mois suivant                                                 | ok                         | page modifiée                                  |
| Colonne de gauche (Agenda)       | lundi 30 novembre 2026                                       | désactivé sans explication | —                                              |
| Colonne de gauche (Agenda)       | mardi 1 décembre 2026                                        | ok                         | navigation                                     |
| Colonne de gauche (Agenda)       | mercredi 2 décembre 2026                                     | ok                         | navigation                                     |
| Colonne de gauche (Agenda)       | jeudi 3 décembre 2026                                        | ok                         | navigation                                     |
| Colonne de gauche (Agenda)       | vendredi 4 décembre 2026                                     | ok                         | navigation                                     |
| Colonne de gauche (Agenda)       | samedi 5 décembre 2026                                       | ok                         | navigation                                     |
| Colonne de gauche (Agenda)       | dimanche 6 décembre 2026                                     | ok                         | navigation                                     |
| Colonne de gauche (Agenda)       | lundi 7 décembre 2026                                        | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mardi 8 décembre 2026                                        | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mercredi 9 décembre 2026                                     | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | jeudi 10 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | vendredi 11 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | samedi 12 décembre 2026                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | dimanche 13 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | lundi 14 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mardi 15 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mercredi 16 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | jeudi 17 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | vendredi 18 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | samedi 19 décembre 2026                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | dimanche 20 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | lundi 21 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mardi 22 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mercredi 23 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | jeudi 24 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | vendredi 25 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | samedi 26 décembre 2026                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | dimanche 27 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | lundi 28 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mardi 29 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | mercredi 30 décembre 2026                                    | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | jeudi 31 décembre 2026                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Agenda)       | vendredi 1 janvier 2027                                      | désactivé sans explication | —                                              |
| Colonne de gauche (Agenda)       | samedi 2 janvier 2027                                        | désactivé sans explication | —                                              |
| Colonne de gauche (Agenda)       | dimanche 3 janvier 2027                                      | désactivé sans explication | —                                              |
| Colonne de gauche (Agenda)       | Atelier Lumière                                              | ok                         | requête, page modifiée                         |
| Colonne de gauche (Agenda)       | Famille                                                      | ok                         | requête, page modifiée                         |
| Colonne de gauche (Agenda)       | Personnel                                                    | ok                         | requête, page modifiée                         |
| Agenda                           | Semaine précédente                                           | ok                         | navigation, page modifiée                      |
| Agenda                           | Semaine suivante                                             | ok                         | navigation, page modifiée                      |
| Agenda                           | Aujourd'hui                                                  | MORT                       | —                                              |
| Agenda                           | Jour                                                         | désactivé sans explication | —                                              |
| Agenda                           | Semaine                                                      | déjà là                    | —                                              |
| Agenda                           | Mois                                                         | désactivé sans explication | —                                              |
| Agenda                           | Rechercher                                                   | désactivé sans explication | —                                              |
| Agenda                           | Ouverture du marché de Noël                                  | ok                         | page modifiée, focus                           |
| Agenda                           | Point hebdo atelier 09:00 – 09:45 Atelier                    | ok                         | page modifiée, focus                           |
| Agenda                           | Déjeuner avec Sophie 12:30 – 13:45 Café des Arts             | ok                         | page modifiée, focus                           |
| Agenda                           | Appel Marc Lefèvre - suspensions laiton 15:00 – 15:30        | ok                         | page modifiée, focus                           |
| Événement (agenda)               | Fermer                                                       | ok                         | page modifiée, focus                           |
| Colonne de gauche (Contacts)     | Nouveau contact                                              | MORT                       | —                                              |
| Colonne de gauche (Contacts)     | Tous les contacts 12 12                                      | déjà là                    | —                                              |
| Colonne de gauche (Contacts)     | Nouveau groupe                                               | ok                         | page modifiée, focus                           |
| Colonne de gauche (Contacts)     | Amis 3 3                                                     | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Contacts)     | Clients 2 2                                                  | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Contacts)     | Famille 2 2                                                  | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Contacts)     | Fournisseurs 2 2                                             | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Contacts)     | Travaux 1 1                                                  | ok                         | navigation, page modifiée                      |
| Contacts                         | CS Cabinet Duval Syndic gestion@duval-syndic.lab.test +33 4  | ok                         | navigation, page modifiée                      |
| Contacts                         | CR Claire Rivière rdv@dentiste-riviere.lab.test +33 4 50 45  | ok                         | navigation, page modifiée                      |
| Contacts                         | FM Françoise Martin francoise.martin@lab.test +33 4 50 12 34 | ok                         | navigation, page modifiée                      |
| Fiche contact                    | Écrire un mail                                               | ok                         | requête                                        |
| Fiche contact                    | Appeler                                                      | ok                         | requête                                        |
| Fiche contact                    | Planifier un rendez-vous                                     | ok                         | navigation, requête, page modifiée, défilement |
| Fiche contact                    | + Groupe                                                     | ok                         | page modifiée, focus                           |
| Colonne de gauche (Tâches)       | Nouvelle tâche                                               | ok                         | focus                                          |
| Colonne de gauche (Tâches)       | Aujourd'hui                                                  | ok                         | navigation                                     |
| Colonne de gauche (Tâches)       | Planifiées 7 7 tâches ouvertes                               | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Tâches)       | Depuis un mail                                               | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Tâches)       | Toutes 7 7 tâches ouvertes                                   | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Tâches)       | Nouvelle liste (bientôt)                                     | désactivé (expliqué)       | —                                              |
| Colonne de gauche (Tâches)       | Tâches 7 7 tâches ouvertes                                   | ok                         | navigation, page modifiée                      |
| Tâches                           | Terminer : Réserver les billets de train pour Annecy         | ok                         | requête, page modifiée                         |
| Tâches                           | Ne plus suivre                                               | ok                         | requête                                        |
| Tâches                           | Terminer : Virer l'acompte de 30 % à Thomas Girard           | ok                         | requête, page modifiée                         |
| Tâches                           | Ne plus suivre                                               | ok                         | requête                                        |
| Tâches                           | Terminer : Voter pour le prochain livre du club              | ok                         | requête, page modifiée                         |
| Tâches                           | Suivre                                                       | ok                         | requête                                        |
| Tâches                           | Terminées (1)                                                | ok                         | page modifiée                                  |
| Colonne de gauche (Réglages)     | Retour : Réglages                                            | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Général                                                      | déjà là                    | —                                              |
| Colonne de gauche (Réglages)     | Comptes                                                      | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Signatures                                                   | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Règles et filtres                                            | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Notifications                                                | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Agenda                                                       | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Contacts                                                     | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Sécurité                                                     | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Assistant IA                                                 | ok                         | navigation, page modifiée                      |
| Colonne de gauche (Réglages)     | Avancé                                                       | ok                         | navigation, page modifiée                      |
| Réglages › general               | Sombre                                                       | ok                         | requête                                        |
| Réglages › general               | Clair                                                        | ok                         | requête                                        |
| Réglages › general               | Système                                                      | déjà là                    | —                                              |
| Réglages › general               | Langue                                                       | ok                         | requête                                        |
| Réglages › general               | Regrouper en fils de discussion                              | ok                         | requête                                        |
| Réglages › general               | Marquer comme lu                                             | ok                         | page modifiée                                  |
| Réglages › general               | Images distantes                                             | ok                         | requête                                        |
| Réglages › general               | Annuler l'envoi                                              | ok                         | page modifiée                                  |
| Réglages › general               | Répondre                                                     | déjà là                    | —                                              |
| Réglages › general               | Répondre à tous                                              | ok                         | page modifiée                                  |
| Réglages › general               | Raccourcis clavier                                           | ok                         | page modifiée                                  |
| Réglages › accounts              | Ajouter un compte                                            | ok                         | page modifiée, focus                           |
| Réglages › accounts              | Plus d'actions : Perso                                       | ok                         | page modifiée, focus                           |
| Réglages › accounts              | Plus d'actions : Atelier Lumière                             | ok                         | page modifiée, focus                           |
| Réglages › accounts              | Ajouter un agenda                                            | ok                         | page modifiée, focus                           |
| Réglages › accounts              | Plus d'actions : Agenda (Radicale du labo)                   | ok                         | page modifiée, focus                           |
| Réglages › accounts              | Ajouter un carnet                                            | ok                         | page modifiée, focus                           |
| Réglages › accounts              | Plus d'actions : Carnets (Radicale du labo)                  | ok                         | page modifiée, focus                           |
| Réglages › signatures            | Nouvelle signature                                           | ok                         | page modifiée, focus                           |
| Réglages › signatures            | Signature de Perso                                           | MORT                       | —                                              |
| Réglages › signatures            | Ajouter la signature, Perso                                  | ok                         | requête                                        |
| Réglages › signatures            | Signature de Atelier Lumière                                 | MORT                       | —                                              |
| Réglages › signatures            | Ajouter la signature, Atelier Lumière                        | ok                         | requête                                        |
| Réglages › rules                 | Appliquer maintenant                                         | ok                         | requête, page modifiée                         |
| Réglages › rules                 | Nouvelle règle                                               | ok                         | page modifiée, focus                           |
| Réglages › rules                 | Bloquer une adresse                                          | ok                         | page modifiée, focus                           |
| Réglages › rules                 | Compte des filtres du serveur                                | ok                         | page modifiée                                  |
| Réglages › rules                 | Nouveau filtre                                               | ok                         | page modifiée, focus                           |
| Réglages › rules                 | Enregistrer les filtres                                      | désactivé sans explication | —                                              |
| Réglages › rules                 | Réponse d'absence activée                                    | ok                         | page modifiée                                  |
| Réglages › rules                 | Enregistrer                                                  | ok                         | requête, page modifiée                         |
| Réglages › notifications         | Notifications de Perso                                       | ok                         | requête                                        |
| Réglages › notifications         | Notifications de Atelier Lumière                             | ok                         | requête                                        |
| Réglages › calendar              | Fuseau horaire                                               | ok                         | page modifiée                                  |
| Réglages › calendar              | Lundi                                                        | déjà là                    | —                                              |
| Réglages › calendar              | Dimanche                                                     | ok                         | page modifiée                                  |
| Réglages › calendar              | Samedi                                                       | ok                         | page modifiée                                  |
| Réglages › calendar              | Afficher Atelier Lumière                                     | ok                         | requête                                        |
| Réglages › calendar              | Plus d'actions : Atelier Lumière                             | ok                         | page modifiée, focus                           |
| Réglages › calendar              | Afficher Famille                                             | ok                         | requête                                        |
| Réglages › calendar              | Plus d'actions : Famille                                     | ok                         | page modifiée, focus                           |
| Réglages › calendar              | Afficher Personnel                                           | ok                         | requête                                        |
| Réglages › calendar              | Plus d'actions : Personnel                                   | ok                         | page modifiée, focus                           |
| Réglages › contacts              | Synchroniser Carnets (Radicale du labo)                      | ok                         | requête, page modifiée                         |
| Réglages › security              | Changer                                                      | ok                         | page modifiée, focus                           |
| Réglages › security              | Activer                                                      | ok                         | page modifiée, focus                           |
| Réglages › security              | Ajouter                                                      | désactivé sans explication | —                                              |
| Réglages › security              | Déconnecter les autres                                       | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Linux                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Chrome sur Linux                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › security              | Plus d'actions : Appareil inconnu                            | ok                         | page modifiée, focus                           |
| Réglages › advanced              | Vérifier                                                     | MORT                       | —                                              |
| Réglages › advanced              | Synchroniser                                                 | ok                         | requête, page modifiée                         |
| Réglages › advanced              | Relire                                                       | ok                         | requête, page modifiée                         |
| Réglages › advanced              | Reconstruire l'index de Perso                                | ok                         | page modifiée, focus                           |
| Réglages › advanced              | Reconstruire l'index de Atelier Lumière                      | ok                         | page modifiée, focus                           |
| Raccourcis du courrier           | j : mail suivant                                             | ok                         | page modifiée, focus                           |
| Raccourcis du courrier           | k : mail précédent                                           | ok                         | page modifiée, focus                           |
| Raccourcis du courrier           | o : ouvrir                                                   | ok                         | navigation, requête, page modifiée             |
| Raccourcis du courrier           | Entrée : ouvrir                                              | ok                         | navigation, requête, page modifiée             |
| Raccourcis du courrier           | e : archiver                                                 | ok                         | navigation, requête, page modifiée, focus      |
| Raccourcis du courrier           | # : supprimer                                                | ok                         | navigation, requête, page modifiée, focus      |
| Raccourcis du courrier           | s : suivre                                                   | ok                         | requête                                        |
| Raccourcis du courrier           | ? : aide des raccourcis                                      | ok                         | page modifiée, focus                           |
| Raccourcis du courrier           | Ctrl+K : palette                                             | ok                         | page modifiée, focus                           |

#### Build de cette branche avec MSW, après les corrections

| Écran                            | Élément                                                      | Résultat                   | Effet observé                                                                                    |
| -------------------------------- | ------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------ |
| Colonne de gauche (Courrier)     | Écrire                                                       | MORT                       | —                                                                                                |
| Colonne de gauche (Courrier)     | Toutes les boîtes 12 12 non lus                              | déjà là                    | —                                                                                                |
| Colonne de gauche (Courrier)     | ▾ Perso 3 3 non lus                                          | ok                         | page modifiée                                                                                    |
| Colonne de gauche (Courrier)     | Réception 3 3 non lus                                        | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Courrier)     | Envoyés                                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Courrier)     | Brouillons                                                   | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Courrier)     | Archives                                                     | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Courrier)     | Corbeille                                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Courrier)     | ▸ selfhostr 2 2 non lus                                      | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Courrier)     | ▸ Gmail 5 5 non lus                                          | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Courrier)     | ▸ Proton 1 1 non lu                                          | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Courrier)     | ▸ Association 1 1 non lu                                     | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Courrier)     | ▸ Factures                                                   | ok                         | requête, page modifiée                                                                           |
| À venir (colonne de gauche)      | À venir                                                      | ok                         | page modifiée                                                                                    |
| Profil et barre des applications | N Noé Profil et réglages                                     | ok                         | navigation, page modifiée                                                                        |
| Profil et barre des applications | Courrier                                                     | déjà là                    | —                                                                                                |
| Profil et barre des applications | Agenda                                                       | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Profil et barre des applications | Contacts                                                     | ok                         | navigation, requête, page modifiée                                                               |
| Profil et barre des applications | Tâches                                                       | ok                         | navigation, requête, page modifiée                                                               |
| Courrier, liste                  | Afficher les mails du fil                                    | ok                         | requête, page modifiée                                                                           |
| Courrier, liste                  | Mathieu (3), Re: shadow run G3, 09:52, non lu                | ok                         | navigation, requête, page modifiée                                                               |
| Courrier, liste                  | Banque Raiffeisen, Calendrier de l'Avent, 11:17, non lu      | ok                         | navigation, requête, page modifiée                                                               |
| Courrier, liste                  | La Poste, Distribution effectuée : colis de Digitec, 10:34,  | ok                         | navigation, requête, page modifiée                                                               |
| Lecture                          | Répondre, répondre à tous ou transférer                      | ok                         | page modifiée, focus                                                                             |
| Lecture                          | Assistant IA                                                 | ok                         | page modifiée, focus                                                                             |
| Lecture                          | Archiver                                                     | ok                         | navigation, requête, page modifiée, focus                                                        |
| Lecture                          | Supprimer                                                    | ok                         | navigation, requête, page modifiée, focus                                                        |
| Lecture                          | Plus d'actions                                               | ok                         | page modifiée, focus                                                                             |
| Lecture                          | Afficher ce mail en clair ou en sombre                       | ok                         | requête, page modifiée                                                                           |
| Lecture                          | Réagir avec un emoji                                         | ok                         | page modifiée, focus                                                                             |
| Lecture                          | PDF rapport-shadow-run.pdf 240 Ko                            | ok                         | téléchargement                                                                                   |
| Lecture                          | LOG compare.log 18 Ko                                        | ok                         | téléchargement                                                                                   |
| Lecture                          | PNG capture.png 1,2 Mo                                       | ok                         | téléchargement                                                                                   |
| Lecture                          | Tout télécharger                                             | ok                         | téléchargement                                                                                   |
| Menu Répondre                    | RépondreBientôt                                              | désactivé (expliqué)       | —                                                                                                |
| Menu Répondre                    | Répondre à tousBientôt                                       | désactivé (expliqué)       | —                                                                                                |
| Menu Répondre                    | TransférerBientôt                                            | désactivé (expliqué)       | —                                                                                                |
| Menu « … »                       | Marquer comme non lu                                         | ok                         | requête, page modifiée                                                                           |
| Menu Assistant IA                | ≡ Résumer Les points clés du fil en 3 lignes                 | ok                         | requête, page modifiée                                                                           |
| Menu Assistant IA                | ↩ Rédiger une réponse Un brouillon à relire avant envoi      | ok                         | requête, page modifiée                                                                           |
| Menu Assistant IA                | A Traduire Dans la langue de ton choix                       | ok                         | requête, page modifiée                                                                           |
| Menu Assistant IA                | ✓ Extraire les tâches Dates, demandes, rendez-vous           | ok                         | requête, page modifiée                                                                           |
| Menu Assistant IA                | ◷ Ajouter à l’agenda Si le mail parle d’un rendez-vous       | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 👍                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | ❤️                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 😂                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 🎉                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 🙏                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 👀                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | ✅                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 😮                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 😢                                                           | ok                         | requête, page modifiée                                                                           |
| Réactions                        | 🔥                                                           | ok                         | requête, page modifiée                                                                           |
| Palette ⌘K                       | Écrire Bientôt                                               | désactivé (expliqué)       | —                                                                                                |
| Palette ⌘K                       | Nouvelle tâche                                               | ok                         | navigation, requête, page modifiée                                                               |
| Palette ⌘K                       | Nouvel événement                                             | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Palette ⌘K                       | Toutes les boîtes                                            | ok                         | navigation, requête, page modifiée                                                               |
| Palette ⌘K                       | Réception Perso                                              | ok                         | navigation, requête, page modifiée                                                               |
| Palette ⌘K                       | Envoyés Perso                                                | ok                         | navigation, requête, page modifiée                                                               |
| Palette ⌘K                       | Brouillons Perso                                             | ok                         | navigation, requête, page modifiée                                                               |
| Palette ⌘K                       | Archives Perso                                               | ok                         | navigation, requête, page modifiée                                                               |
| Palette ⌘K                       | Corbeille Perso                                              | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Palette ⌘K                       | Réception selfhostr                                          | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Palette ⌘K                       | Envoyés selfhostr                                            | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Palette ⌘K                       | Brouillons selfhostr                                         | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Aide des raccourcis              | Fermer                                                       | ok                         | fermeture                                                                                        |
| Colonne de gauche (Agenda)       | Nouvel événement                                             | MORT                       | —                                                                                                |
| Colonne de gauche (Agenda)       | Mois précédent                                               | ok                         | page modifiée                                                                                    |
| Colonne de gauche (Agenda)       | Mois suivant                                                 | ok                         | page modifiée                                                                                    |
| Colonne de gauche (Agenda)       | lundi 30 novembre 2026                                       | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | mardi 1 décembre 2026                                        | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | mercredi 2 décembre 2026                                     | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | jeudi 3 décembre 2026                                        | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | vendredi 4 décembre 2026                                     | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | samedi 5 décembre 2026                                       | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | dimanche 6 décembre 2026                                     | ok                         | navigation                                                                                       |
| Colonne de gauche (Agenda)       | lundi 7 décembre 2026                                        | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mardi 8 décembre 2026                                        | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mercredi 9 décembre 2026                                     | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | jeudi 10 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | vendredi 11 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | samedi 12 décembre 2026                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | dimanche 13 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | lundi 14 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mardi 15 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mercredi 16 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | jeudi 17 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | vendredi 18 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | samedi 19 décembre 2026                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | dimanche 20 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | lundi 21 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mardi 22 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mercredi 23 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | jeudi 24 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | vendredi 25 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | samedi 26 décembre 2026                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | dimanche 27 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | lundi 28 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mardi 29 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | mercredi 30 décembre 2026                                    | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | jeudi 31 décembre 2026                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | vendredi 1 janvier 2027                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | samedi 2 janvier 2027                                        | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | dimanche 3 janvier 2027                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Agenda)       | Perso                                                        | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Agenda)       | selfhostr                                                    | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Agenda)       | Famille                                                      | ok                         | requête, page modifiée                                                                           |
| Colonne de gauche (Agenda)       | Jours fériés                                                 | ok                         | requête                                                                                          |
| Agenda                           | Semaine précédente                                           | ok                         | navigation, requête, page modifiée                                                               |
| Agenda                           | Semaine suivante                                             | ok                         | navigation, requête, page modifiée                                                               |
| Agenda                           | Aujourd'hui                                                  | ok                         | défilement                                                                                       |
| Agenda                           | Jour                                                         | désactivé sans explication | —                                                                                                |
| Agenda                           | Semaine                                                      | déjà là                    | —                                                                                                |
| Agenda                           | Mois                                                         | désactivé sans explication | —                                                                                                |
| Agenda                           | Rechercher                                                   | désactivé sans explication | —                                                                                                |
| Agenda                           | Revue backend 09:00 – 10:00                                  | ok                         | page modifiée, focus                                                                             |
| Agenda                           | Point shadow run 10:00 – 11:00 Visio                         | ok                         | page modifiée, focus                                                                             |
| Agenda                           | Déjeuner Sophie 12:00 – 13:30 Café du Marché, Lausanne       | ok                         | page modifiée, focus                                                                             |
| Événement (agenda)               | Fermer                                                       | ok                         | page modifiée, focus                                                                             |
| Colonne de gauche (Contacts)     | Nouveau contact                                              | MORT                       | —                                                                                                |
| Colonne de gauche (Contacts)     | Tous les contacts 248 248                                    | déjà là                    | —                                                                                                |
| Colonne de gauche (Contacts)     | Nouveau groupe                                               | ok                         | page modifiée, focus                                                                             |
| Colonne de gauche (Contacts)     | Amis 2 2                                                     | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Contacts)     | Association 1 1                                              | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Contacts)     | Club de foot 1 1                                             | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Contacts)     | Famille 1 1                                                  | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Contacts)     | selfhostr 1 1                                                | ok                         | navigation, page modifiée                                                                        |
| Contacts                         | LD Léa Dubois lea.dubois@exemple.ch +41 78 555 12 34 Famille | ok                         | navigation, page modifiée                                                                        |
| Contacts                         | LF Lucas Favre lucas@favre.ch +41 76 222 98 10 Association   | ok                         | navigation, page modifiée                                                                        |
| Contacts                         | MR Marc Rochat marc.rochat@exemple.ch +41 79 888 01 02       | ok                         | navigation, page modifiée                                                                        |
| Fiche contact                    | Écrire un mail                                               | ok                         | requête                                                                                          |
| Fiche contact                    | Appeler                                                      | ok                         | requête                                                                                          |
| Fiche contact                    | Planifier un rendez-vous                                     | ok                         | navigation, requête, page modifiée, défilement                                                   |
| Fiche contact                    | Retirer du groupe Famille                                    | erreur                     | requête, page modifiée; 502 PUT /api/address-books/contacts/00000000-0000-4000-8000-000000001001 |
| Fiche contact                    | + Groupe                                                     | ok                         | page modifiée, focus                                                                             |
| Colonne de gauche (Tâches)       | Nouvelle tâche                                               | ok                         | focus                                                                                            |
| Colonne de gauche (Tâches)       | Aujourd'hui 4 4 tâches ouvertes                              | ok                         | navigation                                                                                       |
| Colonne de gauche (Tâches)       | Planifiées 9 9 tâches ouvertes                               | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Tâches)       | Depuis un mail 3 3 tâches ouvertes                           | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Tâches)       | Toutes 21 21 tâches ouvertes                                 | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Tâches)       | Nouvelle liste (bientôt)                                     | désactivé (expliqué)       | —                                                                                                |
| Colonne de gauche (Tâches)       | Perso 8 8 tâches ouvertes                                    | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Tâches)       | selfhostr 10 10 tâches ouvertes                              | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Tâches)       | Courses 3 3 tâches ouvertes                                  | ok                         | navigation, page modifiée                                                                        |
| Tâches                           | Terminer : Payer la facture Swisscom                         | ok                         | requête, page modifiée                                                                           |
| Tâches                           | Suivre                                                       | ok                         | requête, page modifiée                                                                           |
| Tâches                           | Terminer : Valider le shadow run avec Mathieu                | ok                         | requête, page modifiée                                                                           |
| Tâches                           | Ouvrir le mail : Re: shadow run G3                           | ok                         | navigation, requête, page modifiée                                                               |
| Tâches                           | Suivre                                                       | ok                         | requête, page modifiée                                                                           |
| Tâches                           | Terminer : Retirer le colis Digitec                          | ok                         | requête, page modifiée                                                                           |
| Tâches                           | Ouvrir le mail : Distribution effectuée                      | ok                         | navigation, requête, page modifiée                                                               |
| Tâches                           | Suivre                                                       | ok                         | requête, page modifiée                                                                           |
| Tâches                           | Ouvrir le mail : Photos du week-end                          | ok                         | navigation, requête, page modifiée                                                               |
| Tâches                           | Terminées (12)                                               | ok                         | page modifiée                                                                                    |
| Colonne de gauche (Réglages)     | Retour : Réglages                                            | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Général                                                      | déjà là                    | —                                                                                                |
| Colonne de gauche (Réglages)     | Comptes                                                      | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Signatures                                                   | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Règles et filtres                                            | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Notifications                                                | ok                         | navigation, page modifiée                                                                        |
| Colonne de gauche (Réglages)     | Agenda                                                       | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Contacts                                                     | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Sécurité                                                     | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Assistant IA                                                 | ok                         | navigation, requête, page modifiée                                                               |
| Colonne de gauche (Réglages)     | Avancé                                                       | ok                         | navigation, requête, page modifiée                                                               |
| Réglages › general               | Sombre                                                       | déjà là                    | —                                                                                                |
| Réglages › general               | Clair                                                        | ok                         | requête, page modifiée                                                                           |
| Réglages › general               | Système                                                      | ok                         | requête, page modifiée                                                                           |
| Réglages › general               | Langue                                                       | ok                         | requête, page modifiée                                                                           |
| Réglages › general               | Regrouper en fils de discussion                              | ok                         | requête, page modifiée                                                                           |
| Réglages › general               | Marquer comme lu                                             | ok                         | page modifiée                                                                                    |
| Réglages › general               | Images distantes                                             | ok                         | requête, page modifiée                                                                           |
| Réglages › general               | Annuler l'envoi                                              | ok                         | page modifiée                                                                                    |
| Réglages › general               | Répondre                                                     | déjà là                    | —                                                                                                |
| Réglages › general               | Répondre à tous                                              | ok                         | page modifiée                                                                                    |
| Réglages › general               | Raccourcis clavier                                           | ok                         | page modifiée                                                                                    |
| Réglages › accounts              | Ajouter un compte                                            | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : Perso                                       | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : selfhostr                                   | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : Gmail                                       | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : Proton                                      | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : Association                                 | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : Factures                                    | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Ajouter un agenda                                            | ok                         | requête, page modifiée, focus                                                                    |
| Réglages › accounts              | Plus d'actions : Radicale                                    | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Ajouter un carnet                                            | ok                         | page modifiée, focus                                                                             |
| Réglages › accounts              | Plus d'actions : Contacts perso                              | ok                         | page modifiée, focus                                                                             |
| Réglages › signatures            | Nouvelle signature                                           | ok                         | page modifiée, focus                                                                             |
| Réglages › signatures            | Plus d'actions : Perso                                       | ok                         | page modifiée, focus                                                                             |
| Réglages › signatures            | Plus d'actions : Travail                                     | ok                         | page modifiée, focus                                                                             |
| Réglages › signatures            | Signature de Perso                                           | ok                         | requête                                                                                          |
| Réglages › signatures            | Ajouter la signature, Perso                                  | ok                         | requête                                                                                          |
| Réglages › signatures            | Signature de selfhostr                                       | ok                         | requête                                                                                          |
| Réglages › signatures            | Ajouter la signature, selfhostr                              | ok                         | requête                                                                                          |
| Réglages › signatures            | Signature de Gmail                                           | ok                         | requête                                                                                          |
| Réglages › signatures            | Ajouter la signature, Gmail                                  | ok                         | requête                                                                                          |
| Réglages › signatures            | Signature de Proton                                          | ok                         | requête                                                                                          |
| Réglages › signatures            | Ajouter la signature, Proton                                 | ok                         | requête                                                                                          |
| Réglages › signatures            | Signature de Association                                     | ok                         | requête                                                                                          |
| Réglages › signatures            | Ajouter la signature, Association                            | ok                         | requête                                                                                          |
| Réglages › signatures            | Signature de Factures                                        | ok                         | requête                                                                                          |
| Réglages › signatures            | Ajouter la signature, Factures                               | ok                         | requête                                                                                          |
| Réglages › rules                 | Appliquer maintenant                                         | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Nouvelle règle                                               | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Activer la règle Newsletters                                 | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Monter la règle Newsletters                                  | désactivé sans explication | —                                                                                                |
| Réglages › rules                 | Descendre la règle Newsletters                               | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Plus d'actions : Newsletters                                 | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Activer la règle Factures                                    | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Monter la règle Factures                                     | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Descendre la règle Factures                                  | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Plus d'actions : Factures                                    | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Activer la règle Alertes                                     | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Monter la règle Alertes                                      | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Descendre la règle Alertes                                   | désactivé sans explication | —                                                                                                |
| Réglages › rules                 | Plus d'actions : Alertes                                     | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Bloquer une adresse                                          | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Débloquer spam@pub.example                                   | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Compte des filtres du serveur                                | ok                         | requête, page modifiée                                                                           |
| Réglages › rules                 | Plus d'actions : Expéditeur contient « promo »               | ok                         | page modifiée, focus                                                                             |
| Réglages › rules                 | Nouveau filtre                                               | ok                         | requête, page modifiée, focus                                                                    |
| Réglages › rules                 | Enregistrer les filtres                                      | désactivé sans explication | —                                                                                                |
| Réglages › rules                 | Réponse d'absence activée                                    | ok                         | page modifiée                                                                                    |
| Réglages › rules                 | Enregistrer                                                  | ok                         | requête, page modifiée                                                                           |
| Réglages › notifications         | Notifications de Perso                                       | ok                         | requête                                                                                          |
| Réglages › notifications         | Notifications de selfhostr                                   | ok                         | requête                                                                                          |
| Réglages › notifications         | Notifications de Gmail                                       | ok                         | requête                                                                                          |
| Réglages › notifications         | Notifications de Proton                                      | ok                         | requête                                                                                          |
| Réglages › notifications         | Notifications de Association                                 | ok                         | requête                                                                                          |
| Réglages › notifications         | Notifications de Factures                                    | ok                         | requête                                                                                          |
| Réglages › calendar              | Fuseau horaire                                               | ok                         | page modifiée                                                                                    |
| Réglages › calendar              | Lundi                                                        | déjà là                    | —                                                                                                |
| Réglages › calendar              | Dimanche                                                     | ok                         | page modifiée                                                                                    |
| Réglages › calendar              | Samedi                                                       | ok                         | page modifiée                                                                                    |
| Réglages › calendar              | Afficher Perso                                               | ok                         | requête                                                                                          |
| Réglages › calendar              | Plus d'actions : Perso                                       | ok                         | page modifiée, focus                                                                             |
| Réglages › calendar              | Afficher selfhostr                                           | ok                         | requête                                                                                          |
| Réglages › calendar              | Plus d'actions : selfhostr                                   | ok                         | page modifiée, focus                                                                             |
| Réglages › calendar              | Afficher Famille                                             | ok                         | requête                                                                                          |
| Réglages › calendar              | Plus d'actions : Famille                                     | ok                         | page modifiée, focus                                                                             |
| Réglages › calendar              | Afficher Jours fériés                                        | ok                         | requête                                                                                          |
| Réglages › calendar              | Plus d'actions : Jours fériés                                | ok                         | page modifiée, focus                                                                             |
| Réglages › contacts              | Synchroniser Contacts perso                                  | ok                         | requête, page modifiée                                                                           |
| Réglages › security              | Changer                                                      | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Désactiver                                                   | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Générer                                                      | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Ajouter                                                      | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Plus d'actions : Portable                                    | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Plus d'actions : Clé USB                                     | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Déconnecter les autres                                       | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Plus d'actions : Safari sur iOS                              | ok                         | page modifiée, focus                                                                             |
| Réglages › security              | Plus d'actions : Chrome sur Windows                          | ok                         | page modifiée, focus                                                                             |
| Réglages › ai                    | Activer l'assistant IA                                       | ok                         | requête, page modifiée                                                                           |
| Réglages › ai                    | Fournisseur                                                  | ok                         | requête, page modifiée                                                                           |
| Réglages › ai                    | Remplacer                                                    | ok                         | page modifiée                                                                                    |
| Réglages › ai                    | Supprimer la clé                                             | ok                         | requête, page modifiée                                                                           |
| Réglages › ai                    | Traduire vers                                                | ok                         | requête, page modifiée                                                                           |
| Réglages › advanced              | Vérifier                                                     | ok                         | requête                                                                                          |
| Réglages › advanced              | Synchroniser                                                 | ok                         | requête, page modifiée                                                                           |
| Réglages › advanced              | Relire                                                       | ok                         | requête, page modifiée                                                                           |
| Réglages › advanced              | Reconstruire l'index de Perso                                | ok                         | page modifiée, focus                                                                             |
| Réglages › advanced              | Reconstruire l'index de selfhostr                            | ok                         | page modifiée, focus                                                                             |
| Réglages › advanced              | Reconstruire l'index de Gmail                                | ok                         | page modifiée, focus                                                                             |
| Réglages › advanced              | Reconstruire l'index de Proton                               | ok                         | page modifiée, focus                                                                             |
| Réglages › advanced              | Reconstruire l'index de Association                          | ok                         | page modifiée, focus                                                                             |
| Réglages › advanced              | Reconstruire l'index de Factures                             | ok                         | page modifiée, focus                                                                             |
| Raccourcis du courrier           | j : mail suivant                                             | ok                         | page modifiée, focus                                                                             |
| Raccourcis du courrier           | k : mail précédent                                           | ok                         | page modifiée, focus                                                                             |
| Raccourcis du courrier           | o : ouvrir                                                   | ok                         | navigation, requête, page modifiée, focus                                                        |
| Raccourcis du courrier           | Entrée : ouvrir                                              | ok                         | navigation, requête, page modifiée, focus                                                        |
| Raccourcis du courrier           | e : archiver                                                 | ok                         | navigation, requête, page modifiée, focus                                                        |
| Raccourcis du courrier           | # : supprimer                                                | ok                         | navigation, requête, page modifiée, focus                                                        |
| Raccourcis du courrier           | s : suivre                                                   | ok                         | requête, page modifiée, focus                                                                    |
| Raccourcis du courrier           | ? : aide des raccourcis                                      | ok                         | page modifiée, focus                                                                             |
| Raccourcis du courrier           | Ctrl+K : palette                                             | ok                         | requête, page modifiée, focus                                                                    |
