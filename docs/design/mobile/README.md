# Plimail mobile : maquettes de référence (iOS et Android)

Ces écrans font foi pour les deux applications natives. iOS (SwiftUI) et Android (Jetpack Compose) doivent avoir les mêmes écrans, les mêmes libellés et les mêmes couleurs, celles des tokens de `packages/tokens`. Seules les conventions natives changent : barre de navigation, geste retour, feuilles modales, sélecteurs de date.

| Fichier | Écran |
|---|---|
| Main.dc.html | Connexion, accueil : « Scanner le QR code » (principal) ou « Se connecter avec mes identifiants » |
| Identifiants.dc.html | Connexion avec identifiants : Serveur, Identifiant, Mot de passe, « Se connecter », Retour |
| Scan.dc.html | Scanner le QR code affiché par le web |
| Approve.dc.html | Approuver la connexion d'un ordinateur (parcours B) |
| Lock.dc.html | Verrouillage par code PIN, avec Face ID ou empreinte |
| Inbox.dc.html | Courrier : avatar (Profil) et titre, toutes les boîtes, pastilles des comptes, recherche, « Aujourd'hui » et « Plus anciens », bouton Écrire, barre d'onglets |
| InboxConversations.dc.html | Courrier avec « Garder les conversations ensemble » (activé par défaut) : un cadre par conversation (sujet, nombre de mails, menu de la conversation), une ligne compacte par mail, du plus récent au plus ancien, la réponse de l'utilisateur en « Moi · Envoyé » (contexte, jamais déplacée), « Voir les N autres » au-delà des 5 plus récents et des non lus. Un geste sur une ligne ne touche que ce mail. Désactivé : une ligne par mail (Inbox.dc.html) |
| Mailboxes.dc.html | Boîtes et dossiers par compte, dossiers masqués, point rouge seulement en cas d'erreur. Pas de Réglages : il est dans Profil |
| Read.dc.html | Lecture : expéditeur avec son adresse toujours visible, bandeau des images masquées, pièces jointes, « Conversation de N mails » : tous les mails dans l'ordre de la liste, celui qui est ouvert déplié sur place, le dossier (Archives, Envoyés) sur un mail qui est ailleurs, barre d'actions qui agit sur le mail ouvert seul |
| Compose.dc.html | Écrire : De, À, Objet, barre d'outils en bas (joindre, photo, mise en forme, emoji, IA, PGP, options) |
| Agenda.dc.html | Agenda : avatar (Profil) devant le titre, semaine en haut, événements du jour, réponse aux invitations |
| Contacts.dc.html | Contacts : recherche, filtres « Contacts » et « Collectés », liste alphabétique. Plus un onglet : s'ouvre depuis l'icône à droite de la recherche de Courrier, avec une flèche retour et sans barre d'onglets |
| Chat.dc.html | Messagerie (onglet) : en-tête de l'Agenda (titre 22 pt, sans nom d'organisation, sans bouton en haut à droite), bouton flottant « Nouveau message » comme Courrier et Agenda (se réduit au défilement), salons puis messages directs, dernier message du serveur (📎, GIF), pastilles de présence et photos, non-lus |
| ChatFil.dc.html | Une discussion : bulles groupées, images, GIF animés, fichiers, réactions, saisie avec trombone, GIF et micro |
| ChatVocal.dc.html | Notes vocales dans la discussion : lecteur (lecture/pause, forme d'onde, durée, vitesse 1×, 1,5×, 2×), transcription repliée à trois lignes (« Afficher tout »), « Résumer » à partir de 40 mots, « Transcription… », états discrets en cas d'échec ou sans service. Le micro prend la place d'« Envoyer » tant que rien n'est écrit. Pas d'appel audio ni vidéo |
| ChatVocalEnregistrement.dc.html | Enregistrer une note vocale : annuler, durée, niveau sonore, arrêter, décompte des 30 dernières secondes (5 minutes au plus) |
| ChatVocalEcoute.dc.html | Réécouter avant d'envoyer : jeter, lecture, envoyer ; message après une interruption (appel, sortie de l'app) |
| ChatNouveau.dc.html | Nouveau message direct : choisir une personne (menu composer pour un administrateur) |
| ChatGroupe.dc.html | Nouveau groupe (administrateur de l'organisation) : nom, puces, recherche |
| ChatReactions.dc.html | Appui long sur un message : six emoji et « + », copier |
| Profil.dc.html | Feuille Profil, ouverte par l'avatar en haut à gauche de chaque onglet (Courrier, Agenda, Messagerie) : une seule carte compacte avec la photo (48 pt ; seulement quand la feuille est ouverte depuis Messagerie : appui pour changer ou retirer ; depuis un autre onglet, l'initiale) et le nom affiché modifiable sur une ligne, puis une ligne « Statut » (pastille et choix en cours, « Automatique » par défaut, chevron : ouvre le menu des cinq choix) et le réglage « Ne pas déranger pendant mes événements », sans texte explicatif. Hors organisation, la carte n'est que l'avatar et le nom. En dessous, Réglages seul dans sa carte (ligne de 56 pt, titre en semi-gras), puis la version. Pas de statut personnalisé ni de ligne Contacts (Contacts s'ouvre depuis Courrier) |
| ChatSansOrganisation.dc.html | Messagerie d'un utilisateur qui n'est dans aucune organisation |
| Settings.dc.html | Réglages (ouverts depuis Profil, plus d'onglet) : utilisateur (bascule), comptes, signatures, notifications, apparence, « Garder les conversations ensemble » (activé par défaut), heures de travail de l'agenda, verrouillage, appareils, PGP |

**Photo de profil :** la photo du chat n'apparaît que dans l'onglet Messagerie (en-tête, liste, conversations, membres, groupe). Courrier, Agenda, Assistant, Réglages et Contacts gardent l'initiale.

**Gestes communs :**
- balayer un mail vers la droite : lu ou non lu ;
- vers la gauche : archiver, et jusqu'au bout : corbeille, avec un toast « Annuler » ;
- appui long : sélection multiple ;
- tirer vers le bas : synchroniser, avec la même limite serveur que le web.

Vouvoiement partout. Cibles tactiles de 44 px minimum. Thème sombre dessiné ; le thème clair utilise les tokens clairs.

Les fichiers `.dc.html` s'ouvrent dans un navigateur, après avoir ajouté la ligne `support.js` du canevas, ou se lisent comme du HTML statique : les styles sont en ligne.
