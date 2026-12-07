# Plimail pour iOS

L'app SwiftUI (`Plimail/`) et PlimailKit (`PlimailKit/`, le client généré depuis `packages/contract/openapi.json`).
`xcodegen generate` écrit `Plimail.xcodeproj` (non commité) ; la CI (`.github/workflows/ios.yml`) construit l'app et
joue le test UI contre `MockServer/`.

## Installer sur son iPhone

1. `cp Local.xcconfig.example Local.xcconfig` : ce fichier n'est pas commité et `xcodegen generate` le garde.
2. Dans `Local.xcconfig`, mettez votre `DEVELOPMENT_TEAM` (Xcode › Réglages › Comptes, une Personal Team gratuite suffit).
3. Changez `PLIMAIL_BUNDLE_ID` pour un identifiant à vous, un par équipe Apple (un `Local.xcconfig` d'avant les
   notifications qui change `PRODUCT_BUNDLE_IDENTIFIER` doit passer à `PLIMAIL_BUNDLE_ID` : l'extension de
   notification prend `<PLIMAIL_BUNDLE_ID>.notifications`, et Xcode refuse une extension hors de l'identifiant de l'app).
4. `brew install xcodegen && xcodegen generate`, puis ouvrez `Plimail.xcodeproj` et choisissez votre iPhone.
5. Sur l'iPhone, la première fois : Réglages › Général › VPN et gestion de l'appareil › faire confiance au développeur.
6. Avec une Personal Team, l'app expire au bout de 7 jours : relancez-la depuis Xcode.

## Notifications

Le relais (`apps/push-relay`) transmet à APNs le Web Push de l'instance **toujours chiffré** (aes128gcm, RFC 8291) ;
l'app le déchiffre :

- `Plimail/Push.swift` : une fois connecté, `push.config`, la permission, le jeton APNs, `POST /register` au relais,
  puis `push.registerDevice` avec la clé publique P-256 et le secret d'authentification de l'installation. Ces clés
  sont créées sur le téléphone et rangées dans le trousseau du groupe d'apps (`PushKeyStore`). À la déconnexion :
  `push.unregisterDevice`, `DELETE /register/:token` au relais, puis les clés et les notifications affichées sont
  effacées.
- `NotificationService/` : l'extension que iOS lance pour chaque push (`mutable-content`). Elle déchiffre le champ
  `p` avec les clés du trousseau partagé et affiche l'expéditeur et l'objet (si « Afficher l'expéditeur et l'objet »
  est activé dans Réglages › Notifications, sinon « Nouveau message »), groupés par compte, avec le badge des non-lus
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
