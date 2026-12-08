# Premiers pas

Une fois connecté, tout se règle dans Réglages (le menu de l'application).

## Ajouter un compte mail

Réglages > Comptes > Comptes mail > Ajouter un compte. Saisissez l'adresse, le mot de passe et les serveurs IMAP et SMTP de
votre fournisseur. Pour Gmail et Microsoft, un
bouton « Connexion par le fournisseur » évite le mot de passe : Plimail ne le voit jamais (l'administrateur doit
avoir configuré les clés OAuth, voir [la configuration](configuration.md)).

- La première synchro peut prendre du temps sur une grosse boîte : la liste affiche « Import en cours : N
  messages ».
- Un compte en panne affiche « Erreur de synchro » ; l'action Reconnecter est dans son menu.
- Supprimer un compte ne supprime pas le courrier : il reste sur le serveur.
- Certains hébergeurs limitent le nombre de connexions IMAP : voir [Dépannage](depannage.md#connexions-imap-limitées).

Les serveurs sur adresse privée ou sur un port inhabituel sont refusés par défaut ; l'administrateur les
autorise avec `ALLOW_PRIVATE_IMAP_HOSTS` et `ALLOW_NONSTANDARD_PORTS`.

## Agenda et contacts

Après l'ajout d'un compte mail, Plimail cherche un agenda et un carnet de contacts chez le même fournisseur et
propose « Activer l'agenda » et « Activer les contacts ». Sinon, ou pour un autre serveur : Réglages > Comptes,
« Agendas CalDAV » et « Carnets CardDAV » (adresse du serveur, utilisateur, mot de passe, intervalle de
synchro). Les calendriers se renomment et se masquent dans Réglages > Agenda.

## Code PIN

Réglages > Sécurité > Verrouillage > Code PIN > Définir : 4 à 6 chiffres. Avec un PIN, vous choisissez de
verrouiller l'écran après une période d'inactivité (« Jamais » ou N minutes). Le verrouillage cache le courrier,
il ne remplace pas le mot de passe. Sur mobile, ce même réglage sert à l'application, avec en plus le
déverrouillage biométrique.

## Double authentification

Réglages > Sécurité > Double authentification > Activer. Scannez le code avec une application d'authentification
(Aegis, FreeOTP, Google Authenticator), puis saisissez le code à 6 chiffres. Ensuite, générez et notez vos
**codes de secours** (« Régénérer ») : chacun sert une fois si vous perdez l'application, et ils ne s'affichent
qu'une fois. Vous pouvez aussi ajouter des clés d'accès (passkeys), qui demandent HTTPS et un nom de domaine
(pas une adresse IP).

Le même écran liste les sessions actives, les applications mobiles connectées et le journal de sécurité.
