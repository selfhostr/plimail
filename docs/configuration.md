# Configuration

Les variables sont lues au démarrage (sauf mention contraire). Une valeur invalide arrête le démarrage avec un
message qui nomme la variable, jamais sa valeur. Pour tester sans démarrer :

```bash
docker compose -f docker-compose.example.yml run --rm --no-deps -T plimail node dist/server.mjs --check-config
```

La référence complète, variable par variable (rôle, valeurs acceptées, sensibilité), est
[`CONFIG.md`](CONFIG.md) ; le modèle à copier est [`.env.example`](../.env.example). Cette page ne fait que dire
laquelle regarder.

| Pour...                              | Variables                                                                                                  | Dans CONFIG.md                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| démarrer (obligatoires)              | `SESSION_SECRET`, `ENCRYPTION_KEY`, `DB_PASSWORD` (ou `DATABASE_URL`), `APP_URL`                           | [Quick start](CONFIG.md#quick-start)                                |
| la base                              | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME`, `PG_POOL_MAX`, `PG_STATEMENT_TIMEOUT_MS`                       | [Database and encryption](CONFIG.md#database-and-encryption)        |
| le proxy et l'adresse                | `PORT`, `TRUST_PROXY_HOPS`, `TRUST_PROXY_FROM`                                                             | [HTTP, proxy and URLs](CONFIG.md#http-proxy-and-urls)               |
| les serveurs mail privés             | `ALLOW_PRIVATE_IMAP_HOSTS`, `ALLOW_NONSTANDARD_PORTS`                                                      | [Outbound network](CONFIG.md#outbound-network)                      |
| les limites IMAP des hébergeurs      | `IMAP_MAX_PERSISTENT_PER_HOST`, `IMAP_SYNC_INTERVAL_FLOOR_SECONDS`, `IMAP_IDLE_PROBE_SECONDS`              | [IMAP engine](CONFIG.md#imap-engine)                                |
| Gmail et Microsoft sans mot de passe | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_TENANT_ID`             | [OAuth accounts](CONFIG.md#oauth-accounts)                          |
| les notifications                    | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_RELAY_URL`, `PUSH_RELAY_TOKEN`             | [Web Push](CONFIG.md#web-push)                                      |
| les téléphones                       | `DEVICE_TOKEN_TTL_DAYS`, `DEVICE_TOKEN_TTL_ADMIN_DAYS`, `DEVICE_MAX_AGE_DAYS`, `DEVICE_MAX_AGE_ADMIN_DAYS` | [Sessions and cookies](CONFIG.md#sessions-and-cookies)              |
| l'assistant IA (éteint par défaut)   | `AI_PROVIDERS`, `AI_*`                                                                                     | [AI assistant](CONFIG.md#ai-assistant)                              |
| les logs                             | `LOG_LEVEL` (minuscules : `info`, `debug`...)                                                              | [Logs](CONFIG.md#logs)                                              |
| la surveillance                      | `HEALTH_TOKEN`                                                                                             | [System information](CONFIG.md#system-information-and-update-check) |
| les mises à jour annoncées           | `UPDATE_CHECK_DISABLED`, `UPDATE_CHECK_REPO`                                                               | idem                                                                |

Les interrupteurs ne sont pas lus partout de la même façon (écrivez `1`), voir [Boolean switches](CONFIG.md#boolean-switches). Les variables de sécurité d'un essai sur des données réelles
(`IMAP_READ_ONLY`, `SMTP_DISABLED`...) ne servent pas en usage normal : si l'une est restée active, le courrier
n'est ni envoyé ni modifié. `--check-config=cutover` les signale.
