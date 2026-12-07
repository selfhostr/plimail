# Documentation de Plimail

Guide pour installer et utiliser Plimail. Les pages ci-dessous sont en français ; les références techniques
(`CONFIG.md`, `self-hosting.md`, `migrating.md`, `security.md`) sont en anglais et ne sont pas dupliquées ici.

> Plimail n'a pas encore de version publiée : l'image `edge` utilise encore un moteur de courrier simulé et ne
> lit aucune vraie boîte. Ces pages décrivent l'installation prévue, vérifiée contre le code de `main`.

## Sommaire

1. [Installer](installer.md) : Docker compose, premier compte administrateur, HTTPS derrière un reverse proxy,
   mise à jour, sauvegarde et restauration.
2. [Premiers pas](premiers-pas.md) : ajouter des comptes mail, l'agenda et les contacts, le code PIN et la
   double authentification.
3. [Applications mobiles](apps-mobiles.md) : connexion par code QR, notifications, ce que le relais voit,
   Firebase et APNs.
4. [Configuration](configuration.md) : les variables que l'on règle le plus souvent, et la référence complète.
5. [Dépannage](depannage.md) : la synchro, les connexions IMAP limitées par l'hébergeur, les logs, la santé.

## Références (anglais)

- [`self-hosting.md`](self-hosting.md) : l'installation en détail (droits PostgreSQL, disque, PgBouncer, proxy).
- [`CONFIG.md`](CONFIG.md) : chaque variable d'environnement, lue dans le code.
- [`migrating.md`](migrating.md) : passer de l'ancien backend MailFlow à celui-ci.
- [`security.md`](security.md) : le modèle de sécurité.
- [`../apps/ios/README.md`](../apps/ios/README.md), [`../apps/android/README.md`](../apps/android/README.md),
  [`../apps/push-relay/README.md`](../apps/push-relay/README.md) : construire les applications et le relais.
