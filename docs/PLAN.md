# Plan V1

Objectif : un backend TypeScript MIT qui fait tourner le frontend Plimail actuel, sans le modifier.
V1 = mail IMAP/SMTP, agenda, contacts, connexion. Le reste répond vide (liste vide, pas de 500).

## Périmètre

| Groupe                                                                                     | V1                                               |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| mail, auth, accounts, passkeys, totp, signatures, search                                   | oui                                              |
| calendar, contacts (CardDAV)                                                               | oui, portés depuis le code existant de laupernoe |
| admin                                                                                      | gestion des utilisateurs seulement               |
| rules, sieve, categories, block-list, pgp, contact-groups, api-tokens, integrations, oauth | V1.1                                             |
| ai, secure-messages, diagnostics                                                           | supprimés                                        |

## Choix techniques

Node 22, Hono, zod, Kysely sur le **schéma Postgres actuel** (aucune migration de données, sauf l'exception décidée sur #49 :
`messages.is_deleted` NOT NULL et adresse de récupération unique, migrations 0003/0004 de `apps/api`), sessions en
Postgres (plus de Redis), imapflow, postal-mime, sanitize-html, nodemailer, bcryptjs, otplib,
@simplewebauthn/server, ical.js. Chiffrement AES-256-GCM compatible avec la `ENCRYPTION_KEY` actuelle.

## Phases

| Phase | Quand      | laupernoe (moteur)                                                        | Theroxat (surface)                                                          |
| ----- | ---------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 0     | J1 8–10 h  | dépôt, `core`, `lab/`                                                     | `specs/`, `contract`, tests de contrat sur l'ancien backend, HAR Playwright |
| 1     | J1 10–17 h | `imap`, `mime`, tests labo                                                | `apps/api` sur un faux moteur, `smtp`, portage `calendar`                   |
| 2     | J1 17–20 h | ensemble : vrai moteur branché, différentiel, staging, shadow run de nuit |                                                                             |
| J2–J3 |            | écarts de synchro                                                         | écarts d'API et de rendu ; bascule ensemble                                 |

`MailEngine` (dans `contract`) est gelé à 10 h par les deux.

## Portes de validation

| Porte          | Critère                                                                             |
| -------------- | ----------------------------------------------------------------------------------- |
| G0 contrat     | tests de contrat 100 % verts sur l'**ancien** backend                               |
| G1 paquet      | unitaires + labo du paquet verts, à chaque merge                                    |
| G2 intégration | différentiel ancien/nouveau sans écart inexpliqué, parcours Playwright vert         |
| G3 shadow      | une nuit sur vrais comptes en lecture seule : mêmes UID, IDLE actif, mémoire stable |
| G4 prod        | health checks + parcours vert, retour arrière testé                                 |

Commandes, prérequis, lecture du résultat et état de chaque porte : [`GATES.md`](GATES.md).

## Labo (`lab/`)

Dovecot (IMAP clair, port 1143, IDLE/CONDSTORE/QRESYNC/MOVE), Mailpit (SMTP 1025, API 8025, mode chaos 421),
Toxiproxy devant Dovecot (coupures, latence, connexion figée), Postgres 16 jetable. Pas de TLS.
`pnpm lab:up`, `pnpm lab:seed` (corpus .eml varié + dossier de 10 000 messages), `pnpm lab:other-client`.
