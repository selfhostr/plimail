# Plimail pour iOS

L'app SwiftUI (`Plimail/`) et PlimailKit (`PlimailKit/`, le client généré depuis `packages/contract/openapi.json`).
`xcodegen generate` écrit `Plimail.xcodeproj` (non commité) ; la CI (`.github/workflows/ios.yml`) construit l'app et
joue le test UI contre `MockServer/`.

## Installer sur son iPhone

1. `cp Local.xcconfig.example Local.xcconfig` : ce fichier n'est pas commité et `xcodegen generate` le garde.
2. Dans `Local.xcconfig`, mettez votre `DEVELOPMENT_TEAM` (Xcode › Réglages › Comptes, une Personal Team gratuite suffit).
3. Changez `PLIMAIL_BUNDLE_ID` pour un identifiant à vous, un par équipe Apple (un `Local.xcconfig` d'avant les
   notifications qui change `PRODUCT_BUNDLE_IDENTIFIER` doit passer à `PLIMAIL_BUNDLE_ID` : l'extension de
   notification prend `<PLIMAIL_BUNDLE_ID>.notifications`, celle des widgets `<PLIMAIL_BUNDLE_ID>.widgets`, et Xcode
   refuse une extension hors de l'identifiant de l'app). Pour que les widgets affichent vos mails, ajoutez
   `PLIMAIL_USE_APP_GROUP = YES` (voir « Widgets » plus bas).
4. `brew install go xcodegen && scripts/build-pgpcore.sh && xcodegen generate`, puis ouvrez `Plimail.xcodeproj` et
   choisissez votre iPhone (`scripts/build-pgpcore.sh` construit l'OpenPGP de l'app, voir plus bas ; à relancer
   après un changement dans `PGPCore/`).
5. Sur l'iPhone, la première fois : Réglages › Général › VPN et gestion de l'appareil › faire confiance au développeur.
6. Avec une Personal Team, l'app expire au bout de 7 jours : relancez-la depuis Xcode.

## Widgets

L'extension `Widgets/` (cible `PlimailWidgets`, identifiant `<PLIMAIL_BUNDLE_ID>.widgets`, embarquée dans l'app)
ajoute quatre widgets, à poser depuis l'écran d'accueil ou l'écran verrouillé (appui long › Modifier › Ajouter un
widget › Plimail) :

- **Non lus** (petit, et écran verrouillé : rond, rectangle, ligne) : le nombre de messages non lus des boîtes de
  réception, toutes ou une seule (appui long sur le widget › Modifier le widget › Boîte).
- **Derniers mails** (moyen : 3, grand : 5) : les derniers non lus, expéditeur, objet et heure ; un tap ouvre le
  message dans l'app (lien `plimail-widget://message/<compte>/<message>`, traité comme le tap d'une notification).
  Même choix de boîte.
- **À venir** (petit, moyen, grand, rectangle de l'écran verrouillé) : les prochains événements des 7 jours qui
  viennent, avec l'heure, le titre et la couleur du calendrier ; un tap ouvre l'Agenda.
- **À faire** (petit, moyen, grand, rectangle de l'écran verrouillé) : les tâches ouvertes des listes CalDAV
  (`tasks.listLists`, `tasks.listTasks`), en retard et à échéance d'abord, avec la couleur de la liste ; les tâches
  sans échéance peuvent être masquées (Modifier le widget). L'app relit les tâches au plus toutes les 5 minutes.

Les widgets ne vont jamais sur le réseau : ils lisent un instantané (`PlimailKit/Sources/PlimailWidgetData`,
`widget-snapshot.json`) que l'app écrit dans le conteneur du groupe d'apps `group.<PLIMAIL_BUNDLE_ID>`
(`Plimail/WidgetFeed.swift`) quand elle s'ouvre, quand elle passe en arrière-plan et quand une notification arrive
pendant qu'elle tourne, puis elle demande à iOS de redessiner les widgets. Avec les notifications, l'extension de
notification ajoute aussi le nouveau mail à l'instantané sans attendre l'app. Le code PIN de l'app ne masque rien :
iOS cache déjà les widgets de l'écran verrouillé quand l'iPhone est verrouillé si on le lui demande (Réglages ›
Face ID et code). Avec Réglages › Verrouillage › « Masquer le contenu des widgets » (désactivé par défaut), les
widgets n'affichent que les nombres, jamais un expéditeur, un objet, un événement ou une tâche. À la déconnexion,
l'instantané est effacé.

Le partage passe par le groupe d'apps, une capability à signer :

1. Dans `Local.xcconfig` : `PLIMAIL_USE_APP_GROUP = YES` (déjà compris dans `PLIMAIL_PUSH = YES`), puis
   `xcodegen generate`. L'app et les deux extensions sont alors signées avec le groupe `group.<PLIMAIL_BUNDLE_ID>`
   (`Plimail-AppGroup.entitlements`, `Widgets/Widgets.entitlements`,
   `NotificationService/NotificationService.entitlements`).
2. Dans Xcode, pour les cibles **Plimail**, **PlimailWidgets** et **NotificationService** : Signing & Capabilities,
   votre équipe choisie, « Automatically manage signing » coché ; la section **App Groups** doit montrer
   `group.<PLIMAIL_BUNDLE_ID>` coché. S'il est rouge ou décoché, cochez-le (ou le bouton ↻) : Xcode l'enregistre
   pour votre équipe.
3. Lancez l'app une fois et connectez-vous : les widgets se remplissent.

Une Personal Team gratuite accepte en général les App Groups (pas les notifications). Si Xcode refuse quand même
(« Personal development teams … do not support the App Groups capability »), remettez
`PLIMAIL_USE_APP_GROUP = NO` : l'app s'installe comme avant et les widgets affichent « Ouvrez Plimail » au lieu de
vos mails. Avec une Personal Team, chaque extension compte comme un identifiant d'app (10 par semaine au plus).

## OpenPGP

L'app lit les messages signés et chiffrés comme le web (`apps/web/src/pgp`) : toute la cryptographie se fait sur le
téléphone, le serveur ne voit jamais une phrase de passe, une clé ouverte ni un message déchiffré.

- `PGPCore/` : un petit paquet Go sur [GopenPGP](https://github.com/ProtonMail/gopenpgp) v3 (MIT, maintenu par
  Proton, qui l'utilise dans ses apps), lié à Swift par gomobile (`scripts/build-pgpcore.sh` écrit
  `Vendor/Pgpcore.xcframework`, non commité). Il trouve le contenu OpenPGP de la source (PGP/MIME RFC 3156, en
  ligne, signature partielle), vérifie, déchiffre et lit le clair (texte seulement, jamais de HTML). Ses tests
  (`go test ./...`, job `pgpcore` de la CI) utilisent des vecteurs faits par OpenPGP.js, la bibliothèque du web
  (`PGPCore/testdata/generate.mjs`), clés de test uniquement.
- La clé privée arrive du serveur chiffrée par sa phrase de passe (ou, protection `login`, par une phrase dérivée
  du mot de passe du compte, comme `secret.ts`). Ouverte, elle reste dans la mémoire de l'app (`PGPSession`),
  jamais sur disque ni dans le trousseau, et elle est effacée au verrouillage et à la déconnexion.
- La clé de l'expéditeur est cherchée dans les clés de l'utilisateur et son trousseau seulement (`pgp.lookup` avec
  `local: true`), jamais dans un annuaire : le demander au domaine de l'expéditeur lui dirait que le message est lu.
- Réglages › Clés PGP : vos clés et le trousseau avec leurs empreintes, l'import d'une clé publique (lue sur le
  téléphone avant l'envoi ; une clé privée est refusée et jamais envoyée), « vérifiée » et le retrait.
- Pas encore : chiffrer et signer à l'écriture, créer une clé sur le téléphone.

## Notifications

Le relais (`apps/push-relay`) transmet à APNs le Web Push de l'instance **toujours chiffré** (aes128gcm, RFC 8291) ;
l'app le déchiffre :

- `Plimail/Push.swift` : une fois connecté, `push.config`, la permission, le jeton APNs, `POST /register` au relais,
  puis `push.registerDevice` avec la clé publique P-256 et le secret d'authentification de l'installation. Ces clés
  sont créées sur le téléphone et rangées dans le trousseau du groupe d'apps (`PushKeyStore`). À la déconnexion :
  `push.unregisterDevice`, `DELETE /register/:token` au relais, puis les clés et les notifications affichées sont
  effacées.
- `NotificationService/` : l'extension que iOS lance pour chaque push (`mutable-content`). Elle déchiffre le champ
  `p` avec les clés du trousseau partagé et affiche ce que choisit Réglages › Notifications › « Aperçu des
  notifications » (dans les réglages partagés du groupe d'apps) : Complet (par défaut : expéditeur, objet et début du
  texte), Expéditeur seulement, ou Aucun (« Nouveau message », et le serveur n'envoie alors ni expéditeur ni objet).
  Le code PIN de l'app n'y change rien : « Afficher les aperçus » d'iOS protège l'écran verrouillé. Groupés par compte,
  avec le badge des non-lus
  et l'action « Marquer comme lu ». Si quoi que ce soit échoue, elle affiche « Nouveau message ». Un tap ouvre le
  message.
- `PlimailKit/Sources/PlimailPush` : le déchiffrement, les clés et le texte de la notification, testés avec les
  vecteurs de la RFC 8291 (annexe A) dans `PlimailPushTests` (simulateur sur la CI macOS).

Sans abonnement Apple, tout cela est compilé mais éteint : `PLIMAIL_PUSH = NO` laisse l'app et l'extension sans
entitlements, comme la build non signée de la CI. Une fois l'abonnement Apple Developer pris :

1. **Identifiants** (developer.apple.com › Certificates, IDs & Profiles › Identifiers) : l'App ID de l'app avec les
   capabilities _Push Notifications_ et _App Groups_, l'App ID `<id de l'app>.notifications` de l'extension avec
   _App Groups_, et le groupe `group.<id de l'app>` coché pour les deux.
2. **Clé APNs** (Keys › +, _Apple Push Notifications service (APNs)_) : téléchargez le `.p8` (une seule fois
   possible) et notez son Key ID et le Team ID. Sur le relais : `APNS_KEY_FILE` (le `.p8`, en secret, jamais dans le
   dépôt), `APNS_KEY_ID`, `APNS_TEAM_ID` et `APNS_BUNDLE_ID` = l'id de l'app (c'est l'`apns-topic`), voir
   `apps/push-relay/relay.env.example`. Redémarrez le relais. Sur l'instance : `PUSH_RELAY_URL`, `PUSH_RELAY_TOKEN`
   et les clés VAPID (specs/api/push.md).
3. **Local.xcconfig** : `DEVELOPMENT_TEAM` = le Team ID payant, `PLIMAIL_BUNDLE_ID` = l'id de l'étape 1,
   `PLIMAIL_PUSH = YES`. Puis `xcodegen generate` : Xcode signe l'app (`Plimail.entitlements` : `aps-environment`,
   `development` en Debug et `production` en Release, et le groupe) et l'extension
   (`NotificationService/NotificationService.entitlements` : le groupe). Avec la signature automatique, Xcode crée
   les profils ; sinon, un profil par cible.
4. **Essai** : sur un vrai iPhone (le simulateur ne reçoit pas de push du relais), connectez-vous, acceptez les
   notifications, puis envoyez-vous un mail depuis une autre adresse. Une build Debug parle au sandbox APNs, une
   build Release ou TestFlight à la production : le relais choisit d'après ce que l'app lui a dit à l'inscription.
