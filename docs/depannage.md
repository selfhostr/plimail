# Dépannage

Commencez par regarder l'état, puis les logs.

## Santé

- **Dans l'application** : Réglages > Système > Administration du serveur > Santé (administrateur). Elle montre
  la base, le moteur IMAP, IDLE, la file d'envoi, le push, les migrations, l'espace disque, et chaque compte
  mail : mode (IDLE ou relevé périodique), dernière synchro, erreur.
- **Pour un moniteur** : `GET /api/health` répond sans détail ; avec `HEALTH_TOKEN` (32 caractères au moins) et
  l'en-tête `Authorization: Bearer <jeton>`, il détaille chaque compte.

  ```bash
  curl -fsS http://127.0.0.1:3000/api/health
  ```

  Un compte est « dégradé » s'il n'est pas connecté, s'il porte une erreur, si IDLE manque, ou s'il n'a pas
  synchronisé depuis plus de 10 minutes. Une panne se voit, elle ne s'efface pas en silence.
- **Pour un rapport à joindre à un ticket** : Réglages > Système > Rapport de diagnostic > « Générer le rapport ».
  Aucun mot de passe, jeton, adresse ni message n'y figure.

## Logs

```bash
docker compose -f docker-compose.example.yml logs -f plimail
```

Des lignes JSON sur la sortie standard (`service: "plimail"`), sans mot de passe ni secret. Les erreurs de
démarrage (configuration, migrations) sont en `fatal`. `LOG_LEVEL=debug` en dit plus ; la valeur est en
minuscules, sinon le démarrage échoue. Au démarrage, une ligne dit si le push est éteint, limité aux
navigateurs, ou actif pour les applications.

## Le conteneur ne démarre pas

Lancez la vérification : elle liste les variables en cause.

```bash
docker compose -f docker-compose.example.yml run --rm --no-deps -T plimail node dist/server.mjs --check-config
```

Causes fréquentes : `SESSION_SECRET` trop court (32 caractères au moins), `ENCRYPTION_KEY` qui n'a pas 64
caractères hexadécimaux, `APP_URL` absent, `TRUST_PROXY_HOPS` qui n'est pas un nombre entier, `LOG_LEVEL` en
majuscules.

## La synchro ne se fait pas

1. Santé > Comptes mail : lisez l'erreur de l'account. Un mot de passe refusé se corrige par Réglages > Comptes
   > Reconnecter (pour Gmail ou Microsoft, la reconnexion repasse par le fournisseur).
2. Un serveur sur adresse privée ou un port inhabituel est refusé tant que `ALLOW_PRIVATE_IMAP_HOSTS` ou
   `ALLOW_NONSTANDARD_PORTS` n'est pas à `1`.
3. Cherchez l'erreur dans les logs du compte. L'instance doit pouvoir joindre le serveur IMAP en sortie.
4. Les compteurs de dossiers viennent du serveur IMAP : un écart avec la liste déclenche une nouvelle synchro, et
   la liste complète d'un dossier est revérifiée régulièrement.

### Le courrier arrive en retard alors que le compte est en IDLE

Le serveur ne pousse pas les nouveaux messages. Plimail le détecte (`IMAP_IDLE_PROBE_SECONDS`, 30 par défaut) :
un message `IDLE missed new mail` (`"signal":"idle_deaf"`) est journalisé et le courrier est récupéré aussitôt.
Avec Dovecot, la cause usuelle est la limite inotify de l'hôte qui l'exécute ; la commande `sysctl` à employer
est dans [`self-hosting.md`](self-hosting.md#new-mail-shows-up-late-although-the-account-is-idle).

## Les adresses s'affichent en « [email protected] » (Cloudflare)

Derrière Cloudflare (proxy orange ou Cloudflare Tunnel), l'option _Email Address Obfuscation_ remplace les
adresses des pages HTML par « [email protected] ». Plimail l'empêche depuis la version qui envoie
`Cache-Control: no-transform` sur le corps des mails ; mettez-la à jour. Pour la couper aussi côté Cloudflare :

- tableau de bord Cloudflare, votre domaine, puis tapez « Email Address Obfuscation » dans la barre de recherche
  du haut, et mettez-la sur **Off** (selon la version du tableau de bord, le réglage est sous _Scrape Shield_ ou
  sous _Security › Settings_) ;
- ou, pour ne viser que Plimail : _Rules › Configuration Rules_, une règle « Hostname égal à
  `mail.exemple.org` », réglage **Email Obfuscation : Off**.

## Connexions IMAP limitées

Beaucoup d'hébergeurs plafonnent les connexions IMAP simultanées par boîte ou par adresse IP. Plimail garde une
connexion permanente (IDLE) par compte, plus quelques connexions de commande. Si plusieurs comptes sont sur le
même serveur, ou si un autre client est déjà ouvert, la limite est vite atteinte et le serveur refuse la
connexion (le compte passe en erreur ou en relevé périodique).

- `IMAP_MAX_PERSISTENT_PER_HOST=<n>` : au plus `n` comptes par serveur gardent une connexion permanente ; les
  autres se relèvent périodiquement (ouvrir, synchroniser, fermer). Le courrier arrive alors avec le retard
  de l'intervalle (réglable de 15 à 120 secondes par utilisateur).
- `IMAP_SYNC_INTERVAL_FLOOR_SECONDS=<s>` : espace davantage les relevés.
- Plusieurs comptes qui pointent vers la même boîte réelle (même serveur, port, identifiant et mot de passe)
  partagent déjà une seule série de connexions (`IMAP_SHARED_CONNECTIONS`, actif par défaut).
- Fermez les clients mail inutiles qui utilisent la même boîte.

Après un changement, redémarrez `plimail`. Détails : [`CONFIG.md`](CONFIG.md#imap-engine).

## Pas de notification sur le téléphone

La chaîne complète doit être en place : projet Firebase (Android) ou clé APNs (iOS), relais joignable en HTTPS
sur une adresse publique, `VAPID_*`, `PUSH_RELAY_URL` et `PUSH_RELAY_TOKEN` sur l'instance, puis « Sur ce
téléphone » activé dans l'application. Les cinq points sont détaillés dans
[Applications mobiles](apps-mobiles.md#mettre-en-place-le-relais) ; vérifiez la ligne `push ...` du journal de
démarrage et que le compte n'est pas en sourdine (seule la boîte de réception notifie par défaut). Un simulateur
iOS ne reçoit pas de push du relais.

## Je ne peux plus me connecter

- Mot de passe oublié : le lien de la page de connexion passe par l'adresse de récupération ; sans elle,
  demandez à un administrateur.
- Application d'authentification perdue : utilisez un code de secours, ou un administrateur désactive la double
  authentification de votre compte (Administration > Utilisateurs).
- Trop de tentatives : le blocage est temporaire (10 essais par 15 minutes par défaut).
- Tout le monde est déconnecté après un changement de `SESSION_SECRET` : c'est normal.
