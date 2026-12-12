# Plan : prise en charge de JMAP (RFC 8620, 8621)

Étude, pas d'implémentation : des comptes JMAP (Fastmail, Stalwart, Cyrus) à côté d'IMAP/SMTP,
sans toucher au chemin IMAP ni dégradation silencieuse (specs/invariants.md).

## 1. Couplage actuel à IMAP

**Le contrat.** `packages/contract/src/mailEngine.ts` est la seule frontière API ↔ moteur, mais il est
taillé pour IMAP : `MessageRef = { accountId, folder, uid, uidValidity?, messageId }` (un message est
un UID dans un chemin de dossier), `MoveResult.newUid` (UIDPLUS), `append` qui rend un UID,
`findUidByMessageId`, `removeDraft(uid)`, `MarkAllReadCeiling { uidCeiling, uidValidity }`,
`Flag = '\\Seen' | …`, `AccountHealth.mode 'idle' | 'poll'`. Gelé (issue #3) : JMAP s'y plie.

**apps/api.** `engineWiring.ts` importe `CreateMailEngineOptions` et `HostPolicy` de `@plimail/imap`.
`engineBoot.ts` ne démarre que `protocol = 'imap'` avec `imap_host` et étale par `providerProfile`.
`routes/accounts.ts` ne connecte que si `protocol === 'imap'`. `mail/engine.ts` est la porte unique
des routes ; les capacités hors contrat (copie, dossiers) n'y sont appelées que si le moteur les a.
13 fichiers importent `@plimail/imap` en direct (probe, search, reads, rules, categories…).

**Modèle de lecture.** `messages` : `UNIQUE (account_id, uid, folder)`, `folder` = chemin texte,
`flags` = JSON de flags IMAP, `provider_msgid` pour Gmail. `folders` : `UNIQUE (account_id, path)`,
`uid_validity`, `highest_modseq`, colonnes `server_*`/`status_*` (STATUS, INV-07). `email_accounts`
a déjà `protocol varchar(20) DEFAULT 'imap'`, que la route accepte sans le valider.

**Écriture dans packages/imap.** `sync/exec/store.ts` (`prepareFolder`, `upsertMessages(db, account,
folder, MessageRow[])`, `recordCheckpoint`) ; `rows.ts` construit les `MessageRow` depuis imapflow ;
`sync/plan.ts` est purement UID/UIDVALIDITY/CONDSTORE. Fil (`readmodel/threading.ts`, INV-16),
catégories, règles et extraits travaillent sur des lignes : neutres. Hors moteur : `packages/smtp`
(port `OutgoingMailbox` en UID, nodemailer), `packages/sieve` (ManageSieve). `apps/api/src/sync`
(déclencheurs sur `messages`) est neutre et ne change pas.

## 2. Architecture proposée

**Moteur séparé derrière le même contrat, plus un routeur.** Nouveau paquet `packages/jmap` qui
implémente `MailEngine` et ses capacités optionnelles. Dans `apps/api`, `ProtocolEngine` implémente
aussi `MailEngine` et aiguille selon le `protocol` du compte (en cache, invalidé à l'édition) ; `on()`
s'abonne aux deux moteurs. Option écartée : un « fournisseur » sous le moteur IMAP : `engine.ts`
(2 000 lignes), le pool, IDLE et CONDSTORE sont le code le plus critique, et le contrat est déjà la
bonne couture. `packages/jmap` réutilise le neutre (`upsertMessages`, fil, catégories, règles,
extraits, `@plimail/mime`) depuis `@plimail/imap`, extrait vers `mailstore` seulement si ça gêne.

**IDs JMAP contre UID.** Une table de correspondance donne à chaque `Email.id` un UID synthétique,
croissant par compte, jamais réutilisé. Un Email dans N Mailboxes = N lignes `messages` (une par
dossier, comme Gmail) avec le même UID : un déplacement le garde, `newUid` = UID d'origine. Le
`uidValidity` des dossiers JMAP est l'**époque** du compte, augmentée si l'`accountId` JMAP change ou
si la table est reconstruite : toutes les refs tombent (INV-06). Les ids JMAP sont immuables (RFC
8620 §1.2) ; le contrôle du Message-ID (INV-01/02) reste, en défense en profondeur.

**Mapping.** Mailbox → `folders` : `path` depuis `parentId` + `name` (délimiteur `/`), `role` →
`special_use`, `totalEmails`/`unreadEmails` → `server_*_count`. Un renommage garde l'id :
`folders.path` **et** `messages.folder` changent dans une seule transaction. Email → `messages` par
un nouveau `rowFromJmap()` (`messageId`, `inReplyTo`, `references`, adresses, `subject`, `receivedAt`,
`size`, `hasAttachment`, `preview`, List-* en `header:…:asRaw`). Thread : on garde le fil Plimail
(INV-16), identique entre comptes ; `threadId` stocké pour information. Keywords ↔ flags : `$seen`,
`$flagged`, `$answered`, `$draft` ↔ `\Seen`, `\Flagged`, `\Answered`, `\Draft` ; les autres restent
tels quels, en minuscules. Les étiquettes (`labels/apply.ts`) restent des mots-clés.

**Synchro par states.** À chaque cycle : `Mailbox/changes` (+ `/get`), puis `Email/changes` depuis
`emailState` et `Email/get` sur `created`/`updated` ; on diffère les mailboxes de chaque Email avec
ses lignes (ajout, suppression, flags), en respectant `hasMoreChanges`, `maxObjectsInGet` et
`maxCallsInRequest`. Le nouveau state est écrit **dans la même transaction** que les lignes qu'il
couvre, page par page : il n'avance jamais sans elles (INV-08). `cannotCalculateChanges` ou premier
passage → resynchro par `Email/query inMailbox` paginé avec `calculateTotal` ; une liste plus courte
que `total` ne supprime rien (INV-05). Toutes les 15 min, les ids de `Email/query` sont comparés aux
lignes (INV-07). Le journal des flags locaux en attente s'applique pareil (INV-19).

**Push.** EventSource (RFC 8620 §7.3), `types=Email,Mailbox,EmailDelivery&ping=30`, connexion dédiée
avec timeout de lecture ; un `StateChange` lance un cycle. Sans `ping` pendant 90 s : fermer et
reconnecter (INV-10). Un poll de secours tourne toujours. `health` rend `mode: 'idle'` quand le flux
vit, et `problem` si le push annoncé ne tourne pas (INV-09). WebSocket JMAP (RFC 8887) plus tard.

**Envoi par EmailSubmission.** Upload du brut de `packages/smtp/compose`, `Email/import` dans Drafts
avec `$draft`, puis `EmailSubmission/set` (`identityId` via `Identity/get`, `onSuccessUpdateEmail` qui
passe de Drafts à Sent). Pas idempotent : les ids sont enregistrés avant l'appel et, après un timeout,
`EmailSubmission/query` sur l'`emailId` remplace le renvoi. Jamais de double envoi. Il faut un port
d'envoi (SMTP ou JMAP) dans `packages/smtp`, à côté d'`OutgoingMailbox`.

**Découverte et authentification.** Adresse → SRV `_jmap._tcp.<domaine>` → `https://<domaine>/.well-known/jmap`
→ session ; une URL saisie à la main la remplace. Tout passe par le client sortant gardé (`HostPolicy`,
hôtes privés, redirections, timeouts : INV-17/18, SSRF). Auth : Basic (Stalwart, Cyrus), Bearer par
jeton d'API (Fastmail), OAuth différé ; secrets chiffrés dans `auth_pass`/`oauth_*` comme aujourd'hui.
Le probe de création lit la session et exige `urn:ietf:params:jmap:mail` (et `submission`).

## 3. Base de données (migration `0071_jmap`, branche à part)

- `email_accounts` : `jmap_session_url text` ; `protocol IN ('imap','jmap')` validé en zod (pas de
  CHECK SQL avant audit des valeurs existantes). Rien ne change pour IMAP ; `server_*` réutilisées.
- `jmap_accounts` (`account_id` PK, FK cascade) : `jmap_account_id`, `epoch int`, `next_uid bigint`,
  `mailbox_state`, `email_state`, `submission_state`, `last_push_at`, `last_full_check_at`.
- `jmap_emails` : PK `(account_id, email_id)`, `uid bigint` avec `UNIQUE (account_id, uid)`,
  `blob_id`, `thread_id`. Seule source de vérité id ↔ UID. Pas de colonne sur `messages` : un Email
  y fait N lignes, et son UID doit survivre au moment d'un déplacement où il n'a plus de ligne.
- `folders` : `jmap_id text`, `UNIQUE (account_id, jmap_id) WHERE jmap_id IS NOT NULL`. Tables
  d'envoi et d'envoi programmé : `jmap_email_id`, `jmap_submission_id`.

## 4. Fonctionnalités

**Indispensables en JMAP.** Lecture (`fetchBody`/`Parts`/`Raw`/`Headers` téléchargent le blob brut et
repassent par `@plimail/mime` et le nettoyeur : mêmes `partId`, même rendu) ; fils ; drapeaux et
étiquettes ↔ keywords ; déplacement atomique par `Email/set mailboxIds` ; `markAllRead` (`notKeyword
$seen`, plafond d'UID via `jmap_emails`) ; brouillons (`findDrafts` par en-têtes) ; envoi ; dossiers
par `Mailbox/set` ; recherche (locale inchangée, serveur par `Email/query filter text`) ; pièces
jointes ; règles et liste de blocage ; notifications ; déplacement entre comptes (`fetchRaw` +
`append` par `Email/import` + relecture + `remove`, sans toucher `mail/moveToAccount.ts`).

**Piège de perte de données.** `remove` d'une ref dans le dossier F, pour un Email présent aussi
ailleurs, doit **retirer F de `mailboxIds`**, pas détruire l'Email. `Email/set destroy` seulement si
F est sa dernière mailbox. Même règle pour `emptyFolder`.

**Différées.** JMAP Sieve (RFC 9661 ; Stalwart l'a, Fastmail non ; sans lui, filtres serveur masqués,
règles Plimail intactes) ; VacationResponse ; OAuth ; WebSocket JMAP ; comptes partagés ; import mbox
optimisé ; `copy` dans un même compte (en JMAP, ajouter une mailbox, pas un duplicata).

## 5. Lots livrables, dans l'ordre

| #   | Lot                                                                                                                                                                             | Coût     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | Lab : JMAP de Stalwart exposé (`lab/compat`), amorçage par `Email/import`, `lab/src/jmap.ts`                                                                                    | S        |
| 2   | `packages/jmap/client` : découverte, session, Basic/Bearer, appels groupés, upload/download, erreurs typées, client sortant gardé ; tests contre Stalwart et un faux serveur    | M        |
| 3   | Migration `0071_jmap` (branche à part)                                                                                                                                          | S        |
| 4   | `ProtocolEngine` + `protocol: 'jmap'` dans comptes, boot, `connectUser`, probe ; testé avec `fakeEngine`                                                                        | M        |
| 5   | Synchro en lecture seule : Mailbox/Email, changes, resynchro complète, contrôle d'appartenance, compteurs, fil, catégories, règles, `new_messages`, health ; écritures refusées | L        |
| 6   | Corps et pièces jointes par blob, extraits, prefetch                                                                                                                            | M        |
| 7   | Push EventSource, poll de secours, contrôle de santé du push                                                                                                                    | M        |
| 8   | Actions : flags/étiquettes, move, remove selon mailboxIds, emptyFolder, markAllRead, append, findUid, findDrafts, Mailbox/set, journal en attente                               | L        |
| 9   | Envoi par EmailSubmission, Identity, idempotence                                                                                                                                | M        |
| 10  | Recherche serveur, déplacement entre comptes, export : validation de bout en bout                                                                                               | S        |
| 11  | Différé : JMAP Sieve, VacationResponse, OAuth Fastmail, WebSocket JMAP                                                                                                          | M chacun |

**Risques.** Après les lots 5 et 6, les comptes JMAP sont lisibles sans aucun risque d'écriture.
Perte de `jmap_emails` → l'époque augmente et on refuse d'agir plutôt que de viser un autre message.
Renommage de Mailbox → les refs sur l'ancien chemin sont refusées (`mismatch`), jamais appliquées
ailleurs. Double envoi sur timeout de soumission (§2). Limites serveur : 429, `maxSizeUpload`, gros
arriérés de changes. Écarts Stalwart / Cyrus / Fastmail. Toute évolution du contrat gelé (par
exemple `mode: 'push'`) passe par une revue à deux : le plan n'en exige aucune.

## 6. Tests

Tout tourne sur la VM de build, sous `flock … .heavy.lock`. **Lab** : Stalwart en Docker (déjà dans
`lab/compat`) avec son listener HTTP JMAP ; en second, Cyrus (image Fastmail, déjà là) avec JMAP.
**Fonctions pures** : `planJmapSync(cache, changes)` sur le modèle de `sync/plan.ts`, avec tests de
propriétés (state jamais avancé sans lignes, liste courte qui ne supprime rien, multi-mailbox).
**Suite de contrat `MailEngine` commune** : un même scénario contre IMAP (Dovecot du lab) et JMAP
(Stalwart) doit produire les mêmes lignes `messages`/`folders`, normalisées hors UID : c'est la
preuve d'équivalence. **Intégrité croisée** : Stalwart sert IMAP et JMAP sur le même stockage ;
`lab/src/otherClient.ts` modifie la boîte par IMAP, puis après synchro JMAP les ids de chaque
dossier sont comparés aux lignes (équivalent de `verify-count-integrity`, INV-05/07). **Faux serveur
JMAP (testkit)** pour ce que Stalwart ne déclenche pas : `cannotCalculateChanges`, `hasMoreChanges`,
state qui recule, 429/503, EventSource muet. **Soak** (`lab/soak`, toxiproxy sur le HTTP JMAP) :
coupures, reprise, aucune ligne perdue, `health.problem` levé puis effacé ; `*.pg.test.ts` en plus.
