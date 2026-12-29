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
   refuse une extension hors de l'identifiant de l'app). Pour que les widgets affichent votre agenda, ajoutez
   `PLIMAIL_USE_APP_GROUP = YES` (voir « Widgets » plus bas).
4. `brew install go xcodegen && scripts/build-pgpcore.sh && xcodegen generate`, puis ouvrez `Plimail.xcodeproj` et
   choisissez votre iPhone (`scripts/build-pgpcore.sh` construit l'OpenPGP de l'app, voir plus bas ; à relancer
   après un changement dans `PGPCore/`).
5. Sur l'iPhone, la première fois : Réglages › Général › VPN et gestion de l'appareil › faire confiance au développeur.
6. Avec une Personal Team, l'app expire au bout de 7 jours : relancez-la depuis Xcode.

## Contacts dans le téléphone

L'extension `ContactProvider/` (cible `PlimailContacts`, identifiant `<PLIMAIL_BUNDLE_ID>.contacts`, iOS 18 et plus récent) montre
les contacts de Plimail dans l'app Contacts de l'iPhone quand on active Réglages › Contacts › « Afficher mes contacts dans le
téléphone ». Elle ne lit que la copie écrite par l'app dans le groupe d'apps : il faut `PLIMAIL_USE_APP_GROUP = YES`, comme pour
les widgets, sinon le réglage n'apparaît pas. Les règles sont dans `specs/mobile-phone-contacts.md`.

## Widgets

L'extension `Widgets/` (cible `PlimailWidgets`, identifiant `<PLIMAIL_BUNDLE_ID>.widgets`, embarquée dans l'app)
ajoute deux widgets d'agenda, petit et moyen, à poser depuis l'écran d'accueil (appui long › Modifier › Ajouter un
widget › Plimail) ; un tap ouvre l'Agenda :

- **Aujourd'hui** : la date dans un disque, puis les prochains événements en cartes de la couleur de leur calendrier
  (petit : 2, à côté de la date en moyen : 3).
- **Semaine** : les 7 prochains jours en colonnes, une barre par événement à ses heures (les événements simultanés
  côte à côte, ceux de toute la journée dans une bande en haut), puis la carte du prochain événement (moyen : le
  prochain et le suivant côte à côte).

Un même événement présent dans deux calendriers (même UID à la même heure, ou même titre, début et fin) ne fait
qu'une carte, coupée en diagonale dans les deux couleurs. Appui long sur le widget › Modifier le widget : les comptes
(Tous ou Certains) et les calendriers à cocher, ceux partagés avec vous dans leur propre section ; sans calendrier
coché, tous ceux des comptes choisis et les partagés.

Les widgets ne vont jamais sur le réseau : ils lisent un instantané (`PlimailKit/Sources/PlimailWidgetData`,
`widget-snapshot.json`) que l'app écrit dans le conteneur du groupe d'apps `group.<PLIMAIL_BUNDLE_ID>`
(`Plimail/WidgetFeed.swift`) quand elle s'ouvre et quand elle passe en arrière-plan, puis elle demande à iOS de
redessiner les widgets. L'instantané ne contient que les événements à venir et les calendriers : ni mail, ni tâche.
Le code PIN de l'app ne masque rien :
iOS cache déjà les widgets de l'écran verrouillé quand l'iPhone est verrouillé si on le lui demande (Réglages ›
Face ID et code). Avec Réglages › Verrouillage › « Masquer le contenu des widgets » (désactivé par défaut), les
widgets n'affichent plus aucun événement. À la déconnexion,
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
votre agenda. Avec une Personal Team, chaque extension compte comme un identifiant d'app (10 par semaine au plus).

## Partager vers Plimail

L'extension `ShareExtension/` (cible `ShareExtension`, identifiant `<PLIMAIL_BUNDLE_ID>.share`) ajoute Plimail au menu
« Partager » des autres apps : fichiers, photos, vidéos (10 au plus), lien ou texte. On écrit un message, on choisit
« Nouveau mail » ou une conversation (les plus récentes d'abord, avec recherche), puis « Envoyer ».

- **Conversation** : l'extension envoie tout de suite, avec la progression. Si le réseau tombe ou si iOS la ferme, Plimail
  reprend à sa prochaine ouverture, là où elle en était, sans jamais envoyer deux fois (tête de
  `ShareExtension/ShareViewController.swift`). Session refusée : « Reconnectez-vous dans Plimail », et le partage est gardé.
- **Session** : le jeton et l'adresse du serveur sont dans le groupe de trousseau `<préfixe d'équipe><PLIMAIL_BUNDLE_ID>.session`,
  que l'app écrit et que l'extension de partage, seule, lit. Jamais synchronisé par iCloud, lisible après le premier
  déverrouillage. À la mise à jour, l'app copie l'ancien élément, relit, compare, puis seulement le retire ; en cas d'échec
  l'ancien continue de servir (`SessionVault`). Revenir à une version antérieure demande de se reconnecter une fois.
- **Mail** : le composeur s'ouvre avec les pièces jointes (25 Mo en tout), le lien dans le texte et le titre de la page en
  objet. Rien ne part seul, et un brouillon ouvert n'est jamais remplacé : le partage attend sa fermeture.
- **Messagerie** : la taille est vérifiée (`features.maxAttachmentBytes`) avant l'envoi. Sans réseau, le partage reste sur
  le téléphone, visible en haut de l'app (« Réessayer », « Supprimer »), et repart tout seul quand l'app est ouverte. Si la
  réponse du serveur se perd, l'app relit la conversation avant tout nouvel envoi.
- **Code PIN** : l'extension demande au serveur s'il y a un code avant de montrer un nom et avant d'envoyer ; un code, une
  erreur ou pas de réponse en quelques secondes, et c'est l'app qui s'en charge. Avec un code sur le compte, aucun nom de conversation n'est écrit dans le conteneur ; on choisit la
  conversation dans Plimail, après le déverrouillage, et c'est l'app qui envoie. **Déconnecté** : le partage est gardé jusqu'à la connexion.
- Tout est effacé après l'envoi, la fermeture du composeur, l'annulation, la déconnexion, ou après 24 heures.

La logique (`PlimailKit/Sources/PlimailShare`) est testée sous Linux : `swift test --filter PlimailShareTests`.

À signer : l'App ID `<PLIMAIL_BUNDLE_ID>.share` avec la capability **App Groups** et le groupe `group.<PLIMAIL_BUNDLE_ID>`
(celui des autres extensions), et son profil. Dans Xcode, **Keychain Sharing** sur les cibles Plimail (l'identifiant de l'app
d'abord, puis `.session`) et ShareExtension (`.session` seul), déjà dans leurs entitlements ; même équipe pour les deux. Comme les autres, elle suit `PLIMAIL_PUSH` ou `PLIMAIL_USE_APP_GROUP` ; sans
le groupe elle s'affiche mais dit qu'elle ne peut rien recevoir.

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

## Messages en cours d'écriture

Le téléphone garde sa propre copie d'un message en cours, fichiers compris (`LocalDraftStore`, dossier
`Application Support/LocalDrafts`) : une demi-seconde après chaque changement, puis avant chaque envoi avec la clé d'envoi et ce
qu'on sait de lui, pour qu'une app tuée ne l'envoie jamais deux fois. À l'ouverture suivante, après le déverrouillage, le message
ouvert revient tout seul ; ceux mis de côté attendent dans la barre du haut (`DoubtBar`) ; un envoi en cours est suivi de
nouveau. La copie est comparée au brouillon du serveur (`PlimailClient.standing(of:)`, les règles d'Android). Lisible dès le
premier déverrouillage de l'iPhone, hors des sauvegardes, effacée à la déconnexion et quand la session est refusée. Au-delà de
10 messages, 100 Mo ou 30 jours, seule une copie que les Brouillons du serveur ont en entier est retirée ; sinon rien n'est
effacé : le message en cours est gardé quand même et l'app montre la liste (`KeptMessagesView`).

## Application mail par défaut

Plimail déclare le schéma `mailto:` (`CFBundleURLTypes` dans `Plimail/Info.plist`) et sait l'ouvrir : un lien `mailto:` ouvre
le composeur avec les destinataires (À, Cc, Cci), l'objet et le texte du lien, à froid, sous le verrouillage (après le
déverrouillage) et avant la connexion (après la connexion), sans jamais envoyer. Un brouillon déjà ouvert n'est jamais
remplacé : le lien attend sa fermeture (`MailtoRoute`, `MainView.deliverMailto`).

Pour être proposée dans Réglages › Apps › App mail par défaut, iOS demande en plus l'entitlement
`com.apple.developer.mail-client`, que seul Apple accorde (demande sur developer.apple.com, « Default Mail App Entitlement »).
Il n'est PAS ajouté : la signature échouerait tant qu'il n'est pas accordé. Le moment venu, l'ajouter à
`Plimail.entitlements` (la cible `Plimail` de `project.yml`) :

```xml
<key>com.apple.developer.mail-client</key>
<true/>
```

puis régénérer le profil de provisionnement (App ID avec la capacité activée) et refaire `xcodegen generate`. Le même
mécanisme existe pour le calendrier (`com.apple.developer.calendar-client`, schéma `webcal:`), non traité ici.

## Salons vocaux

Quand le serveur annonce `features.rooms` (`chat.me`), la Messagerie montre la section « Salons vocaux » : on y entre d'un
toucher, on parle à plusieurs, on règle le volume de chacun, on voit les écrans partagés (zoom, plein écran, paysage).
Le média passe par un serveur LiveKit (`specs/api/chat-rooms.md`) ; l'app le parle avec `livekit/client-sdk-swift`
(Apache-2.0, version exacte dans `project.yml`, importée dans `Plimail/CallMediaLiveKit.swift` seulement). Le reste
(`RoomCallController` dans PlimailKit, les écrans) ne connaît que le protocole `CallMedia`, testé avec un faux.

- L'appel continue écran verrouillé ou dans une autre app : mode d'arrière-plan `audio` (`Info.plist`) et session audio
  `playAndRecord` / `voiceChat` tenue par `CallAudioSession`. Pas de CallKit dans cette version.
- Les notes vocales (`VoiceRecorder`, `VoicePlayback`) laissent la session à l'appel tant qu'il dure ; l'enregistrement d'une
  note est refusé pendant un appel.
- Les tests d'interface lancent l'app avec `-callFakeMedia` (un faux média : pas de micro dans le simulateur) contre
  `MockServer/server.mjs` (`GET /__mock/chat?rooms=on`).
- **Partager l'écran de l'iPhone** n'est pas fait : il faut une extension « Broadcast Upload » et un App Group (compte Apple
  de Noé). À créer : (1) une cible `Broadcast Upload Extension` (`PlimailBroadcast`, bundle `<PLIMAIL_BUNDLE_ID>.broadcast`) ;
  (2) le groupe `group.<PLIMAIL_BUNDLE_ID>` déjà utilisé, activé aussi pour cette cible ; (3) dans l'extension, la classe
  `LKSampleHandler` du SDK (`import LiveKit`) qui envoie les images au processus de l'app ; (4) dans l'app,
  `localParticipant.setScreenShare(enabled: true)` derrière un bouton « Partager l'écran » (le SDK cherche par défaut le
  groupe `group.<id>` et l'extension `<id>.broadcast`, sinon les clés `RTCAppGroupIdentifier` et
  `RTCScreenSharingExtension` de l'`Info.plist`) ; (5) le groupe dans les entitlements et le profil de chaque cible.

## Le temps de lancement

Le journal du téléphone (Console, ou `xcrun simctl spawn <simulateur> log show --predicate 'category == "launch"'`) donne chaque
étape en millisecondes depuis que iOS a créé le processus : `app`, `model in`, `model out`, puis `list` une fois la liste
affichée. La première image montre la liste gardée (`MailCache.opening`, lue pendant que l'app démarre) ; rien n'attend le
serveur avant elle.

## Traductions

Le français est la langue des textes dans le code ; l'anglais, l'allemand et l'italien sont dans des String Catalogs
(`.xcstrings`, la clé est le texte français) : `Plimail/Localizable.xcstrings` (l'app) et `Plimail/InfoPlist.xcstrings` (les
phrases de permission), un `Localizable.xcstrings` par extension (`Widgets/`, `ShareExtension/`) et un dossier `Resources/`
par bibliothèque de PlimailKit (lu avec `bundle: .module`). Un texte qui n'est pas un `Text("…")` de SwiftUI s'écrit
`String(localized: "…")` (`, bundle: .module` dans PlimailKit) ; les mots du web (`apps/web/src/strings.*.ts`) font foi.
Le pluriel passe par une variation du catalogue, jamais par « (s) ».

`node scripts/i18n-check.mjs` (sans dépendance, la CI le joue) liste les textes visibles du code, signale ceux qu'aucun
catalogue ne traduit, les clés orphelines, les catalogues faux (langue manquante, marques `%@`/`%lld` différentes, tiret
cadratin) et les phrases françaises restées en `String` simple ; `scripts/i18n-ignore.json` dit lesquelles ne sont pas
pour les gens (données d'exemple, journaux). Un texte avec une interpolation a pour clé `%lld` (entier) ou `%@` : la
première compilation dans Xcode doit ajouter ou signaler zéro clé.
