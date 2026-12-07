# Applications mobiles

Plimail a une application iOS et une application Android, qui parlent à votre instance (rien ne passe par un
serveur du projet). Il n'y a pas encore de version sur les boutiques : on les construit soi-même.

- iOS : [`apps/ios/README.md`](../apps/ios/README.md) (Xcode, un compte Apple ; une Personal Team gratuite
  suffit, mais l'app expire au bout de 7 jours).
- Android : [`apps/android/README.md`](../apps/android/README.md) (gradle, ou l'APK de debug produit par la CI,
  artefact `android-debug-apk`).

## Se connecter par code QR

Sans saisir de mot de passe sur le téléphone :

1. Sur le web : Réglages > Sécurité > Appareils > Application mobile > « Connecter un téléphone ». Plimail
   redemande votre mot de passe, puis affiche un code QR.
2. Dans l'application, scannez-le. Le code est à usage unique et expire au bout d'une minute.
3. Le navigateur affiche l'appareil (nom, plateforme, adresse IP) : « Approuver » seulement si vous venez de
   scanner vous-même.

Il faut HTTPS (sinon le bouton est indisponible), et la double authentification si l'administrateur l'impose.
Dans l'autre sens, un téléphone déjà connecté peut ouvrir une session web : sur la page de connexion, « Se
connecter avec le téléphone ». Ne scannez jamais un code qu'une autre personne vous a envoyé.

Le téléphone garde un jeton propre que l'application renouvelle d'elle-même. Il est accepté 90 jours après son
émission pour un utilisateur, 30 pour un administrateur (`DEVICE_TOKEN_TTL_DAYS`, `DEVICE_TOKEN_TTL_ADMIN_DAYS`),
et le téléphone doit se reconnecter 365 jours après sa connexion, 90 pour un administrateur (`DEVICE_MAX_AGE_DAYS`,
`DEVICE_MAX_AGE_ADMIN_DAYS`). Pour déconnecter un téléphone perdu :
Réglages > Sécurité > Applications mobiles > Déconnecter.

## Notifications

Les téléphones ne reçoivent un push que par Apple (APNs) ou Google (Firebase, FCM). Plimail ajoute un petit
**relais** (`apps/push-relay`, image `ghcr.io/selfhostr/plimail-push-relay`) entre votre instance et eux.

Ce qui transite :

- L'instance chiffre la notification pour le téléphone (Web Push, RFC 8291) et l'envoie au relais. Le relais la
  transmet **telle quelle, chiffrée**, à APNs ou FCM ; seule l'application la déchiffre, avec une clé créée sur
  le téléphone.
- Par défaut le contenu est un identifiant de message et un compteur : l'application va chercher le message
  elle-même. L'expéditeur et l'objet ne sont ajoutés (toujours chiffrés) que si vous activez « Afficher
  l'expéditeur et l'objet » dans les réglages de l'application.
- Le relais ne garde que : jeton de l'appareil, plateforme, clé publique VAPID de l'instance. Ses logs n'ont que
  des empreintes de 12 caractères. Apple ou Google voient le jeton de l'appareil, l'heure et la taille du
  message, pas son contenu.
- L'instance ne reçoit jamais le jeton APNs ou FCM.

Si vous préférez ne rien envoyer à Apple ou Google, il n'y a pas de notification sur ce téléphone (laissez « Sur ce téléphone »
désactivé). Une voie sans Google sur Android (UnifiedPush) est prévue mais n'existe
pas encore. Le relais est auto-hébergeable, mais il a toujours besoin d'APNs ou de FCM pour atteindre le téléphone.

### Mettre en place le relais

1. **Le relais**, joignable en HTTPS sur le port 443 à une adresse publique (l'instance refuse de pousser vers
   une adresse privée). Image : `docker build --target push-relay .` (ou l'image publiée). Réglages dans
   [`relay.env.example`](../apps/push-relay/relay.env.example) : `RELAY_PUBLIC_URL`, `RELAY_DB` (un volume),
   `RELAY_INSTANCES` (le nom et l'empreinte SHA-256 du jeton de chaque instance autorisée), et les clés des
   plateformes ci-dessous.
2. **Android, Firebase** : créez un projet Firebase, ajoutez une application Android de package
   `io.selfhostr.plimail`, donnez au relais le JSON du compte de service (`FCM_SERVICE_ACCOUNT_FILE`), et
   compilez l'application avec les quatre valeurs du projet (`plimail.fcm.*`, voir le README Android).
3. **iOS, APNs** : il faut un abonnement Apple Developer. Créez une clé APNs (`.p8`) et donnez au relais
   `APNS_KEY_FILE`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` (les quatre ou aucun). Le pas à pas est dans
   le README iOS.
4. **L'instance** : `VAPID_PUBLIC_KEY` et `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`),
   `PUSH_RELAY_URL` (l'adresse du relais) et `PUSH_RELAY_TOKEN` (32 caractères au moins ; son empreinte SHA-256
   est dans `RELAY_INSTANCES`). Au démarrage, le journal dit `push off`, `push to browsers only` ou `push to
   browsers and to the native apps through the relay`.
5. **Sur le téléphone** : Réglages > Notifications > « Sur ce téléphone », et acceptez la permission.

Si ça ne marche pas : [Dépannage](depannage.md#pas-de-notification-sur-le-téléphone).
