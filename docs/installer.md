# Installer Plimail

Une image Docker, une base PostgreSQL, un reverse proxy pour le HTTPS. Pas de Redis. Le détail (droits
PostgreSQL, espace disque, PgBouncer) est dans [`self-hosting.md`](self-hosting.md).

## Ce qu'il faut

- Docker avec le plugin Compose.
- Un nom de domaine, par exemple `mail.exemple.org`, et un reverse proxy qui termine le TLS (Caddy, nginx,
  Traefik, Cloudflare Tunnel). Plimail ne sert que du HTTP. Avec Cloudflare, coupez *Email Address Obfuscation*
  (voir [Dépannage](depannage.md)).
- PostgreSQL 14 ou plus (16 est la version testée ; le fichier compose fourni la lance pour vous).
- Un accès sortant vers les serveurs IMAP et SMTP de vos fournisseurs.

## 1. Fichiers et secrets

À la racine du dépôt : [`docker-compose.example.yml`](../docker-compose.example.yml) et
[`.env.example`](../.env.example).

```bash
cp .env.example .env
```

Remplissez les quatre valeurs obligatoires de `.env` :

```
SESSION_SECRET=<openssl rand -hex 32>
ENCRYPTION_KEY=<openssl rand -hex 32>
DB_PASSWORD=<openssl rand -hex 24>
APP_URL=https://mail.exemple.org
```

- `ENCRYPTION_KEY` chiffre les mots de passe et jetons des comptes mail. Ne la changez jamais et sauvegardez-la
  avec la base : sans elle, il faut reconnecter chaque compte.
- `APP_URL` est l'adresse publique, sans `/` final. Elle est obligatoire en production.

## 2. Vérifier puis démarrer

```bash
docker compose -f docker-compose.example.yml run --rm --no-deps -T plimail node dist/server.mjs --check-config
docker compose -f docker-compose.example.yml up -d
```

La vérification n'ouvre aucune connexion : elle affiche `config ok`, ou liste les variables fautives (jamais
leurs valeurs). Les migrations de la base s'appliquent à chaque démarrage. Le service écoute sur
`127.0.0.1:3000` (`PORT` change le port publié).

## 3. HTTPS derrière un reverse proxy

Le proxy transmet tout à `127.0.0.1:3000`, WebSocket (`/ws`) compris, avec `X-Forwarded-For` et
`X-Forwarded-Proto`. Exemple Caddy :

```
mail.exemple.org {
    reverse_proxy 127.0.0.1:3000
}
```

`TRUST_PROXY_HOPS` (1 par défaut) est le nombre de proxies entre le navigateur et Plimail : mettez 2 derrière un
tunnel qui précède votre propre proxy. Ne publiez le port que sur `127.0.0.1` ou un réseau privé, sinon un
client peut falsifier son adresse. Voir [`self-hosting.md`](self-hosting.md#reverse-proxy-and-trust_proxy_hops).

## 4. Premier compte administrateur

Ouvrez `APP_URL` et choisissez « Créer un compte » : tant qu'aucun utilisateur n'existe, le premier compte créé
devient administrateur et les inscriptions se ferment aussitôt. Le mot de passe fait au moins 8 caractères.
Faites-le tout de suite après le démarrage, avant d'exposer l'adresse. Les autres personnes s'ajoutent ensuite
dans Réglages > Système > Administration du serveur (Utilisateurs, Inscriptions : ouvertes, ou sur invitation).

## Mise à jour

```bash
docker compose -f docker-compose.example.yml pull plimail
docker compose -f docker-compose.example.yml up -d plimail
docker compose -f docker-compose.example.yml logs -f plimail
```

Faites d'abord une sauvegarde (ci-dessous) : les migrations ne se défont pas en pratique. Épinglez une version
précise de l'image plutôt que `latest` (`PLIMAIL_TAG` dans `.env`). Vérifiez ensuite
`curl -fsS http://127.0.0.1:3000/api/health`. Pour revenir en arrière, remettez l'ancienne version de l'image ;
ne restaurez jamais un dump par-dessus des données plus récentes que lui. Venant de l'ancien backend :
[`migrating.md`](migrating.md).

## Sauvegarde et restauration

Deux choses à garder, ensemble : la base PostgreSQL et votre `.env` (surtout `ENCRYPTION_KEY`). Le courrier
lui-même reste sur vos serveurs IMAP ; la base en est un cache plus vos réglages.

```bash
docker compose -f docker-compose.example.yml exec -T postgres pg_dump -U mailflow -Fc mailflow > sauvegarde-$(date +%Y%m%d).dump
```

Restauration dans une base vide, `plimail` arrêté :

```bash
docker compose -f docker-compose.example.yml stop plimail
docker compose -f docker-compose.example.yml exec -T postgres pg_restore -U mailflow -d mailflow --no-owner < sauvegarde.dump
docker compose -f docker-compose.example.yml up -d plimail
```

Restaurer par-dessus une base déjà remplie n'est pas couvert (aucun script ne le fait) : recréez la base vide
d'abord.

Il existe aussi une sauvegarde des réglages par l'API d'administration (`/api/admin/backup`, voir
`specs/api/admin.md`) : comptes, règles, signatures, calendriers et contacts, chiffrés par une phrase de passe
de votre choix, sans le courrier. L'interface web ne la propose pas encore.
