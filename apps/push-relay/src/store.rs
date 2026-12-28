//! Enregistrements des routes Plimail, dans le fichier SQLite du relais
//! Plimail (`RELAY_DB`), ouvert tel quel : même table, mêmes colonnes, mêmes
//! jetons. Les téléphones déjà inscrits n'ont pas à se réinscrire.
//!
//! Le schéma est celui du premier relais (Node), recréé à
//! l'identique s'il manque (base neuve). Une seule évolution : la colonne
//! `bundle_id` (l'application d'un appareil, quand le relais en sert
//! plusieurs), ajoutée à une base qui n'en a pas, sans toucher aux lignes ;
//! `NULL` veut dire « l'application par défaut ». Elle est facultative : le
//! relais d'avant ouvre encore la base (ses requêtes nomment leurs colonnes).
//!
//! L'inscription est ouverte à tous : trois tables à part, que le relais
//! d'avant ignore, disent lesquelles peuvent céder la place (`make_room`) ou
//! expirer (`expire`). `registrations` elle-même ne change pas. Une ligne sans
//! trace dans `registration_unproven` est de confiance : elle a reçu une
//! notification, ou un relais d'avant l'a écrite. Rien n'efface plus de
//! `CHUNK` lignes par transaction, pour ne pas faire attendre les envois.

use std::collections::HashSet;
use std::pin::Pin;
use std::str::FromStr;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Connection, SqliteConnection, SqlitePool};

/// Schéma de Plimail, mot pour mot.
const SCHEMA: &str = "
      CREATE TABLE IF NOT EXISTS registrations (
        token        TEXT PRIMARY KEY,
        platform     TEXT NOT NULL CHECK (platform IN ('apns', 'fcm')),
        device_token TEXT NOT NULL,
        server_key   TEXT NOT NULL,
        sandbox      INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        UNIQUE (platform, device_token, server_key)
      );
";

/// Tables ajoutées depuis ; les relais d'avant les ignorent.
const ADDED_TABLES: &str = "
      CREATE TABLE IF NOT EXISTS registration_activity (
        token   TEXT PRIMARY KEY,
        used_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registration_activity_used ON registration_activity (used_at);
      CREATE TABLE IF NOT EXISTS registration_unproven (
        token      TEXT PRIMARY KEY,
        server_key TEXT NOT NULL,
        since      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registration_unproven_since ON registration_unproven (since, server_key);
      CREATE INDEX IF NOT EXISTS registration_unproven_key ON registration_unproven (server_key, since);
      CREATE TABLE IF NOT EXISTS instance_keys (
        server_key TEXT PRIMARY KEY,
        seen_at    INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS relay_state (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        alive_at   INTEGER NOT NULL,
        fresh_from INTEGER NOT NULL
      );
";

const DAY_MS: i64 = 86_400_000;
/// Durée de vie d'une inscription sans usage (ni notification remise, ni
/// réinscription) : FCM tient lui-même un jeton pour périmé après 270 jours.
pub const DEFAULT_TTL_MS: i64 = 270 * DAY_MS;
/// La même, pour une inscription jamais servie dont aucune instance autorisée
/// n'utilise la clé. Pas plus court : une application inscrite ne se réinscrit
/// pas d'elle-même, une instance neuve et calme perdrait ses téléphones.
pub const UNKNOWN_KEY_TTL_MS: i64 = 60 * DAY_MS;
/// Inscriptions gardées en tout.
pub const DEFAULT_MAX_REGISTRATIONS: i64 = 1_000_000;
/// Instances par appareil ; une de plus fait oublier la moins utilisée.
pub const MAX_REGISTRATIONS_PER_DEVICE: usize = 32;
/// Lignes effacées au plus par transaction.
pub const CHUNK: i64 = 50;
/// Au-delà, on ne sait pas ce qui s'est passé depuis la dernière trace de
/// cette version : un relais d'avant a pu servir la base sans rien y noter.
const AWAY_MS: i64 = DAY_MS;
/// Lignes relues au plus par étape de `catch_up`.
const CATCH_UP_ROWS: i64 = 500;
/// L'usage est noté au plus une fois par jour : pas une écriture par envoi.
const TOUCH_EVERY_MS: i64 = DAY_MS;

/// Au-delà de cette part du total (1 %), les inscriptions jamais servies
/// d'une même clé d'instance sont tenues pour une inondation.
fn flood_share(max_total: i64) -> i64 {
    max_total / 100
}

/// Plateforme, sous le nom qu'utilise Plimail.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Apns,
    Fcm,
}

impl Platform {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "apns" => Some(Self::Apns),
            "fcm" => Some(Self::Fcm),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Apns => "apns",
            Self::Fcm => "fcm",
        }
    }
}

/// Tout ce que le relais sait d'un appareil : ni utilisateur, ni instance,
/// ni courrier.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Registration {
    /// Jeton de l'adresse (`/push/<token>`), 24 octets aléatoires en base64url.
    pub token: String,
    pub platform: Platform,
    pub device_token: String,
    /// Clé publique VAPID de l'instance (base64url), telle qu'enregistrée.
    pub server_key: String,
    /// APNs seulement : passerelle de développement.
    pub sandbox: bool,
    /// APNs seulement : l'application de l'appareil (`apns-topic`), `None` si elle n'en a pas nommé.
    pub bundle_id: Option<String>,
}

type Row = (String, String, String, String, i64, Option<String>);

fn to_registration(row: Row) -> Option<Registration> {
    let (token, platform, device_token, server_key, sandbox, bundle_id) = row;
    let platform = Platform::parse(&platform)?;
    Some(Registration {
        token,
        platform,
        device_token,
        server_key,
        sandbox: sandbox == 1,
        bundle_id,
    })
}

const BY_KEYS: &str = "SELECT token, platform, device_token, server_key, sandbox, bundle_id \
                       FROM registrations \
                       WHERE platform = ? AND device_token = ? AND server_key = ?";
const BY_TOKEN: &str = "SELECT token, platform, device_token, server_key, sandbox, bundle_id \
                        FROM registrations WHERE token = ?";

/// Où en est `make_room`, pour ne pas relire la table à chaque appel.
#[derive(Default)]
struct Room {
    /// Avant cette date, plus aucune inscription de clé inconnue : une clé
    /// connue le reste, une inscription nouvelle est plus récente.
    since: i64,
    /// La clé qui inonde, et ce qu'on peut encore lui prendre avant de recompter.
    flood: Option<(String, i64)>,
}

pub struct Store {
    /// Pour lire : un envoi n'attend jamais une écriture en cours.
    pool: SqlitePool,
    /// Pour écrire : une seule connexion, les écritures se suivent sans se disputer le verrou.
    writer: SqlitePool,
    /// Lignes de `registrations`, comptées à l'ouverture et à chaque ménage.
    total: Arc<AtomicI64>,
    /// Tenu le temps d'une écriture et de son compte : l'un ne va pas sans l'autre.
    writing: Arc<tokio::sync::Mutex<()>>,
    /// Clés de `instance_keys` que ce processus a déjà notées.
    known_keys: Mutex<HashSet<String>>,
    room: Mutex<Room>,
    /// Où en est `catch_up` : la table (de 0 à 2, 3 quand c'est fini) et sa dernière ligne lue.
    catching_up: Mutex<(u8, i64)>,
    /// Aucun usage n'est tenu pour plus ancien que cette date : avant elle, un
    /// relais d'avant a pu servir des téléphones sans le noter.
    fresh_from: i64,
}

/// Une écriture : ce qu'elle rend, et les inscriptions en plus ou en moins.
type Written<'c, T> = Pin<Box<dyn Future<Output = Result<(T, i64)>> + Send + 'c>>;

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Copie cohérente d'une base que des relais servent, sans les arrêter ni toucher
/// à son schéma. `to` ne doit pas exister. Rend le nombre d'inscriptions copiées.
pub async fn backup(from: &str, to: &str) -> Result<i64> {
    let options = SqliteConnectOptions::new().busy_timeout(Duration::from_secs(5));
    let mut source = SqliteConnection::connect_with(&options.clone().filename(from))
        .await
        .with_context(|| format!("opening {from}"))?;
    sqlx::query("VACUUM INTO ?")
        .bind(to)
        .execute(&mut source)
        .await
        .with_context(|| format!("copying to {to}"))?;
    source.close().await?;
    let mut copy = SqliteConnection::connect_with(&options.filename(to)).await?;
    let (sound,): (String,) = sqlx::query_as("PRAGMA integrity_check").fetch_one(&mut copy).await?;
    anyhow::ensure!(sound == "ok", "the copy is damaged: {sound}");
    let (count,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM registrations").fetch_one(&mut copy).await?;
    copy.close().await?;
    Ok(count)
}

impl Store {
    /// Ouvre (ou crée) la base. `:memory:` donne une base en mémoire (tests).
    pub async fn open(path: &str) -> Result<Self> {
        let (options, connections) = if path == ":memory:" {
            (SqliteConnectOptions::from_str("sqlite::memory:")?, 1)
        } else {
            let options = SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal);
            (options, 4)
        };
        let options = options.busy_timeout(Duration::from_secs(5));
        // Le mode WAL se pose une fois, par une seule connexion : plusieurs qui le demandent en même temps sur une
        // base neuve se bloquent (« database is locked ») sans attendre le délai d'occupation.
        if path != ":memory:" {
            let first = SqliteConnection::connect_with(&options)
                .await
                .with_context(|| format!("opening RELAY_DB {path}"))?;
            first.close().await?;
        }
        // Une base en mémoire disparaît avec sa connexion : elle ne se ferme jamais.
        let pool = SqlitePoolOptions::new()
            .max_connections(connections)
            .min_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .connect_with(options.clone())
            .await
            .with_context(|| format!("opening RELAY_DB {path}"))?;
        let writer = if path == ":memory:" {
            pool.clone()
        } else {
            SqlitePoolOptions::new()
                .max_connections(1)
                .idle_timeout(None)
                .max_lifetime(None)
                // 16 Mo : les jetons sont tirés au hasard, chaque ligne effacée touche d'autres pages.
                .connect_with(options.pragma("cache_size", "-16384"))
                .await
                .with_context(|| format!("opening RELAY_DB {path}"))?
        };
        sqlx::raw_sql(SCHEMA)
            .execute(&pool)
            .await
            .with_context(|| format!("preparing RELAY_DB {path}"))?;
        // Une base d'avant `bundle_id` : la colonne s'ajoute, les lignes gardent NULL.
        let columns: Vec<(String,)> =
            sqlx::query_as("SELECT name FROM pragma_table_info('registrations')")
                .fetch_all(&pool)
                .await?;
        if !columns.iter().any(|(name,)| name == "bundle_id") {
            sqlx::query("ALTER TABLE registrations ADD COLUMN bundle_id TEXT")
                .execute(&pool)
                .await
                .with_context(|| format!("adding bundle_id to RELAY_DB {path}"))?;
        }
        sqlx::raw_sql(ADDED_TABLES)
            .execute(&pool)
            .await
            .with_context(|| format!("adding tables to RELAY_DB {path}"))?;
        let (total,): (i64,) =
            sqlx::query_as("SELECT count(*) FROM registrations").fetch_one(&pool).await?;
        let now = crate::routes::now_ms();
        let state: Option<(i64, i64)> =
            sqlx::query_as("SELECT alive_at, fresh_from FROM relay_state")
                .fetch_optional(&pool)
                .await?;
        let fresh_from = match state {
            Some((alive_at, fresh_from)) if now - alive_at <= AWAY_MS => fresh_from,
            _ => now,
        };
        sqlx::query(
            "INSERT OR REPLACE INTO relay_state (id, alive_at, fresh_from) VALUES (1, ?, ?)",
        )
        .bind(now)
        .bind(fresh_from)
        .execute(&pool)
        .await?;
        Ok(Self {
            pool,
            writer,
            total: Arc::new(AtomicI64::new(total)),
            writing: Arc::default(),
            known_keys: Mutex::default(),
            room: Mutex::default(),
            catching_up: Mutex::default(),
            fresh_from,
        })
    }

    /// Une transaction d'écriture et le compte qui va avec, d'un bloc : elle a
    /// sa propre tâche, qu'un client qui raccroche n'interrompt pas. IMMEDIATE :
    /// le verrou se prend (et s'attend) au début, jamais en route.
    async fn write<T: Send + 'static>(
        &self,
        work: impl for<'c> FnOnce(&'c mut SqliteConnection) -> Written<'c, T> + Send + 'static,
    ) -> Result<T> {
        let (writer, total, writing) =
            (self.writer.clone(), self.total.clone(), self.writing.clone());
        tokio::spawn(async move {
            let _one = writing.lock().await;
            let mut tx = writer.begin_with("BEGIN IMMEDIATE").await?;
            let (done, change) = work(&mut tx).await?;
            tx.commit().await?;
            total.fetch_add(change, Ordering::Relaxed);
            Ok(done)
        })
        .await
        .context("writing to RELAY_DB")?
    }

    /// Recompte les inscriptions, entre deux écritures.
    pub async fn recount(&self) -> Result<()> {
        let _one = self.writing.lock().await;
        let (total,): (i64,) =
            sqlx::query_as("SELECT count(*) FROM registrations").fetch_one(&self.writer).await?;
        self.total.store(total, Ordering::Relaxed);
        Ok(())
    }

    /// Note que cette version sert la base.
    pub async fn note_alive(&self, now_ms: i64) -> Result<()> {
        sqlx::query("UPDATE relay_state SET alive_at = ?")
            .bind(now_ms)
            .execute(&self.writer)
            .await?;
        Ok(())
    }

    /// Une étape du rattrapage de ce qu'un relais d'avant a pu faire
    /// entre-temps : des inscriptions écrites sans noter d'usage (elles
    /// comptent comme utilisées aujourd'hui, toute leur durée de vie devant
    /// elles), d'autres effacées sans leurs traces. `false` quand c'est fini.
    /// D'ici là rien n'en dépend : sans date d'usage, une inscription n'expire
    /// pas, et sans trace dans `registration_unproven` elle ne cède pas.
    pub async fn catch_up(&self, now_ms: i64) -> Result<bool> {
        let (table, from) = *locked(&self.catching_up);
        let (last_of_step, step) = match table {
            0 => (
                "SELECT max(id) FROM (SELECT rowid AS id FROM registrations WHERE rowid > ? \
                 ORDER BY rowid LIMIT ?)",
                "INSERT OR IGNORE INTO registration_activity (token, used_at) \
                 SELECT token, ?3 FROM registrations WHERE rowid > ?1 AND rowid <= ?2",
            ),
            1 => (
                "SELECT max(id) FROM (SELECT rowid AS id FROM registration_activity WHERE rowid > ? \
                 ORDER BY rowid LIMIT ?)",
                "DELETE FROM registration_activity WHERE rowid > ?1 AND rowid <= ?2 \
                 AND token NOT IN (SELECT token FROM registrations)",
            ),
            2 => (
                "SELECT max(id) FROM (SELECT rowid AS id FROM registration_unproven WHERE rowid > ? \
                 ORDER BY rowid LIMIT ?)",
                "DELETE FROM registration_unproven WHERE rowid > ?1 AND rowid <= ?2 \
                 AND token NOT IN (SELECT token FROM registrations)",
            ),
            _ => return Ok(false),
        };
        let (last,): (Option<i64>,) = sqlx::query_as(last_of_step)
            .bind(from)
            .bind(CATCH_UP_ROWS)
            .fetch_one(&self.pool)
            .await?;
        if let Some(last) = last {
            let step = sqlx::query(step).bind(from).bind(last);
            let step = if table == 0 { step.bind(now_ms) } else { step };
            step.execute(&self.writer).await?;
        }
        *locked(&self.catching_up) = last.map_or((table + 1, 0), |last| (table, last));
        Ok(true)
    }

    /// Inscriptions gardées en ce moment.
    pub fn count(&self) -> i64 {
        self.total.load(Ordering::Relaxed)
    }

    /// Cet appareil est-il déjà inscrit avec cette clé d'instance ?
    pub async fn has(
        &self,
        platform: Platform,
        device_token: &str,
        server_key: &str,
    ) -> Result<bool> {
        Ok(self.find(platform, device_token, server_key).await?.is_some())
    }

    /// Idempotent : le même appareil qui réinscrit la même clé d'instance
    /// retrouve la même adresse (seul `sandbox` est mis à jour). Au-delà de
    /// `MAX_REGISTRATIONS_PER_DEVICE` clés, l'appareil perd la moins utilisée.
    pub async fn register(
        &self,
        platform: Platform,
        device_token: &str,
        server_key: &str,
        sandbox: bool,
        bundle_id: Option<&str>,
        now_ms: i64,
    ) -> Result<Registration> {
        let (device_token, server_key) = (device_token.to_string(), server_key.to_string());
        let named = bundle_id.map(str::to_string);
        // Relire, noter l'usage ou insérer : d'un seul tenant, sans quoi le
        // ménage pourrait effacer entre-temps l'adresse qu'on va rendre.
        self.write(move |tx| {
            Box::pin(async move {
                let row: Option<Row> = sqlx::query_as(BY_KEYS)
                    .bind(platform.as_str())
                    .bind(&device_token)
                    .bind(&server_key)
                    .fetch_optional(&mut *tx)
                    .await?;
                if let Some(existing) = row.and_then(to_registration) {
                    // Une réinscription qui ne nomme pas son application garde celle déjà connue.
                    let bundle_id = named.or_else(|| existing.bundle_id.clone());
                    if existing.sandbox != sandbox || existing.bundle_id != bundle_id {
                        sqlx::query(
                            "UPDATE registrations SET sandbox = ?, bundle_id = ? WHERE token = ?",
                        )
                        .bind(i64::from(sandbox))
                        .bind(&bundle_id)
                        .bind(&existing.token)
                        .execute(&mut *tx)
                        .await?;
                    }
                    touch(tx, &existing.token, now_ms, 0).await?;
                    // L'application vit : elle repasse en queue de `make_room`.
                    sqlx::query(
                        "UPDATE registration_unproven SET since = max(since, ?) WHERE token = ?",
                    )
                    .bind(now_ms)
                    .bind(&existing.token)
                    .execute(&mut *tx)
                    .await?;
                    return Ok((Registration { sandbox, bundle_id, ..existing }, 0));
                }
                let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 24]>());
                sqlx::query(
                    "INSERT INTO registrations (token, platform, device_token, server_key, sandbox, \
                     bundle_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(&token)
                .bind(platform.as_str())
                .bind(&device_token)
                .bind(&server_key)
                .bind(i64::from(sandbox))
                .bind(&named)
                .bind(now_ms)
                .execute(&mut *tx)
                .await?;
                touch(tx, &token, now_ms, 0).await?;
                sqlx::query(
                    "INSERT INTO registration_unproven (token, server_key, since) VALUES (?, ?, ?)",
                )
                .bind(&token)
                .bind(&server_key)
                .bind(now_ms)
                .execute(&mut *tx)
                .await?;
                let others: Vec<(String,)> = sqlx::query_as(
                    "SELECT r.token FROM registrations AS r \
                     LEFT JOIN registration_activity AS a ON a.token = r.token \
                     WHERE r.platform = ? AND r.device_token = ? AND r.token <> ? \
                     ORDER BY coalesce(a.used_at, r.created_at) DESC, r.created_at DESC \
                     LIMIT -1 OFFSET ?",
                )
                .bind(platform.as_str())
                .bind(&device_token)
                .bind(&token)
                .bind(MAX_REGISTRATIONS_PER_DEVICE as i64 - 1)
                .fetch_all(&mut *tx)
                .await?;
                let others: Vec<String> = others.into_iter().map(|(token,)| token).collect();
                let dropped = drop_all(tx, &others).await?;
                let bundle_id = named;
                let new =
                    Registration { token, platform, device_token, server_key, sandbox, bundle_id };
                Ok((new, 1 - dropped))
            })
        })
        .await
    }

    async fn find(
        &self,
        platform: Platform,
        device_token: &str,
        server_key: &str,
    ) -> Result<Option<Registration>> {
        let row: Option<Row> = sqlx::query_as(BY_KEYS)
            .bind(platform.as_str())
            .bind(device_token)
            .bind(server_key)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.and_then(to_registration))
    }

    pub async fn get(&self, token: &str) -> Result<Option<Registration>> {
        let row: Option<Row> =
            sqlx::query_as(BY_TOKEN).bind(token).fetch_optional(&self.pool).await?;
        Ok(row.and_then(to_registration))
    }

    /// L'application qu'un enregistrement sans nom s'est trouvée avoir ; une application déjà nommée ne change pas.
    pub async fn set_bundle_id(&self, token: &str, bundle_id: &str) -> Result<()> {
        sqlx::query("UPDATE registrations SET bundle_id = ? WHERE token = ? AND bundle_id IS NULL")
            .bind(bundle_id)
            .bind(token)
            .execute(&self.writer)
            .await?;
        Ok(())
    }

    pub async fn delete(&self, token: &str) -> Result<bool> {
        let token = token.to_string();
        self.write(move |tx| {
            Box::pin(async move {
                let dropped = drop_all(tx, &[token]).await?;
                Ok((dropped > 0, -dropped))
            })
        })
        .await
    }

    /// Une notification est arrivée : l'inscription sert, et elle est vraie.
    /// N'écrit que s'il y a quelque chose à noter.
    pub async fn delivered(&self, token: &str, now_ms: i64) -> Result<()> {
        let (used_at, unproven): (Option<i64>, bool) = sqlx::query_as(
            "SELECT (SELECT used_at FROM registration_activity WHERE token = ?1), \
             EXISTS (SELECT 1 FROM registration_unproven WHERE token = ?1)",
        )
        .bind(token)
        .fetch_one(&self.pool)
        .await?;
        if !unproven && used_at.is_some_and(|used_at| used_at >= now_ms - TOUCH_EVERY_MS) {
            return Ok(());
        }
        let token = token.to_string();
        self.write(move |tx| {
            Box::pin(async move {
                sqlx::query("DELETE FROM registration_unproven WHERE token = ?")
                    .bind(&token)
                    .execute(&mut *tx)
                    .await?;
                touch(tx, &token, now_ms, TOUCH_EVERY_MS).await?;
                Ok(((), 0))
            })
        })
        .await
    }

    /// Une instance autorisée a signé un envoi avec cette clé.
    /// `true` la première fois.
    pub async fn saw_instance_key(&self, server_key: &str, now_ms: i64) -> Result<bool> {
        if locked(&self.known_keys).contains(server_key) {
            return Ok(false);
        }
        let noted =
            sqlx::query("INSERT OR IGNORE INTO instance_keys (server_key, seen_at) VALUES (?, ?)")
                .bind(server_key)
                .bind(now_ms)
                .execute(&self.writer)
                .await?;
        locked(&self.known_keys).insert(server_key.to_string());
        Ok(noted.rows_affected() > 0)
    }

    /// Une instance autorisée a-t-elle déjà signé avec cette clé ? Relu dans la
    /// base : l'autre relais qui l'ouvre en note aussi.
    pub async fn knows_instance_key(&self, server_key: &str) -> Result<bool> {
        if locked(&self.known_keys).contains(server_key) {
            return Ok(true);
        }
        let (known,): (bool,) =
            sqlx::query_as("SELECT EXISTS (SELECT 1 FROM instance_keys WHERE server_key = ?)")
                .bind(server_key)
                .fetch_one(&self.pool)
                .await?;
        if known {
            locked(&self.known_keys).insert(server_key.to_string());
        }
        Ok(known)
    }

    /// Libère quelques places d'un relais plein (`CHUNK` au plus) et dit
    /// combien. D'abord les plus anciennes inscriptions que rien n'atteint :
    /// jamais servies, d'une clé qu'aucune instance autorisée n'utilise. S'il
    /// n'en reste pas, les plus anciennes jamais servies de la clé qui en a le
    /// plus, si elle en a assez pour que ce soit une inondation : les
    /// téléphones des autres instances ne sont pas touchés. Une inscription
    /// qui a reçu une notification ne cède jamais.
    pub async fn make_room(&self, max_total: i64) -> Result<i64> {
        // Des traces sans inscription (un relais d'avant) ne libèrent rien : on passe aux suivantes.
        for _ in 0..10 {
            match self.make_some_room(max_total).await? {
                Some(0) => continue,
                freed => return Ok(freed.unwrap_or(0)),
            }
        }
        Ok(0)
    }

    /// Un essai de `make_room` ; `None` quand rien ne peut céder.
    async fn make_some_room(&self, max_total: i64) -> Result<Option<i64>> {
        let chunk = flood_share(max_total).clamp(1, CHUNK);
        let from = locked(&self.room).since;
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT token, since FROM registration_unproven \
             WHERE since >= ? AND server_key NOT IN (SELECT server_key FROM instance_keys) \
             ORDER BY since LIMIT ?",
        )
        .bind(from)
        .bind(chunk)
        .fetch_all(&self.pool)
        .await?;
        if let Some((_, since)) = rows.first() {
            locked(&self.room).since = *since;
            return self.evict(rows).await.map(Some);
        }
        let (last,): (Option<i64>,) =
            sqlx::query_as("SELECT max(since) FROM registration_unproven")
                .fetch_one(&self.pool)
                .await?;
        locked(&self.room).since = last.unwrap_or(from);

        let cached = locked(&self.room).flood.clone().filter(|(_, left)| *left > 0);
        let (key, left) = match cached {
            Some(flood) => flood,
            None => {
                let most: Option<(String, i64)> = sqlx::query_as(
                    "SELECT server_key, count(*) AS n FROM registration_unproven \
                     GROUP BY server_key ORDER BY n DESC LIMIT 1",
                )
                .fetch_optional(&self.pool)
                .await?;
                let share = flood_share(max_total);
                match most {
                    Some((key, n)) if n > share => (key, (n - share).min(share.max(1))),
                    _ => return Ok(None),
                }
            }
        };
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT token, since FROM registration_unproven WHERE server_key = ? \
             ORDER BY since LIMIT ?",
        )
        .bind(&key)
        .bind(chunk.min(left))
        .fetch_all(&self.pool)
        .await?;
        let freed = self.evict(rows).await?;
        locked(&self.room).flood = (freed > 0).then_some((key, left - freed));
        Ok(Some(freed))
    }

    /// Efface celles de ces inscriptions (avec la date où on les a vues) qui
    /// n'ont toujours rien reçu et ne se sont pas réinscrites depuis.
    async fn evict(&self, seen: Vec<(String, i64)>) -> Result<i64> {
        let list = serde_json::to_string(&seen)?;
        self.write(move |tx| {
            Box::pin(async move {
                let still: Vec<(String,)> = sqlx::query_as(
                    "SELECT u.token FROM json_each(?) AS seen \
                     JOIN registration_unproven AS u ON u.token = seen.value ->> 0 \
                     WHERE u.since = seen.value ->> 1",
                )
                .bind(list)
                .fetch_all(&mut *tx)
                .await?;
                let still: Vec<String> = still.into_iter().map(|(token,)| token).collect();
                let dropped = drop_all(tx, &still).await?;
                Ok((dropped, -dropped))
            })
        })
        .await
    }

    /// Efface `CHUNK` inscriptions expirées au plus et dit combien ; `None`
    /// quand il n'y en a plus. Zéro n'est pas la fin : `make_room` a pu
    /// prendre celles-là juste avant. Expirée : sans usage depuis `ttl_ms`, ou
    /// depuis `unknown_ttl_ms` si elle n'a jamais été servie et qu'aucune
    /// instance autorisée n'utilise sa clé. Et jamais plus tôt que ces durées
    /// après `fresh_from`.
    pub async fn expire(
        &self,
        now_ms: i64,
        ttl_ms: i64,
        unknown_ttl_ms: i64,
    ) -> Result<Option<i64>> {
        const IDLE: &str = "SELECT token FROM registration_activity WHERE used_at < ? \
                            AND token IN (SELECT value FROM json_each(?))";
        let unknown_before = now_ms - unknown_ttl_ms;
        let mut before = now_ms - ttl_ms;
        if self.fresh_from > unknown_before.max(before) {
            *locked(&self.room) = Room::default();
            return Ok(None);
        }
        let mut rows: Vec<(String,)> = sqlx::query_as(
            "SELECT token FROM registration_activity WHERE used_at < ? ORDER BY used_at LIMIT ?",
        )
        .bind(if self.fresh_from > before { i64::MIN } else { before })
        .bind(CHUNK)
        .fetch_all(&self.pool)
        .await?;
        if rows.is_empty() && self.fresh_from <= unknown_before {
            before = unknown_before;
            rows = sqlx::query_as(
                "SELECT u.token FROM registration_unproven AS u WHERE u.since < ?1 \
                 AND u.server_key NOT IN (SELECT server_key FROM instance_keys) \
                 AND EXISTS (SELECT 1 FROM registration_activity AS a \
                             WHERE a.token = u.token AND a.used_at < ?1) \
                 ORDER BY u.since LIMIT ?2",
            )
            .bind(before)
            .bind(CHUNK)
            .fetch_all(&self.pool)
            .await?;
        }
        if rows.is_empty() {
            // De temps en temps, `make_room` repart du début : l'horloge a pu reculer.
            *locked(&self.room) = Room::default();
            return Ok(None);
        }
        let tokens: Vec<String> = rows.into_iter().map(|(token,)| token).collect();
        self.write(move |tx| {
            Box::pin(async move {
                // Relu sous le verrou : l'une d'elles a pu servir entre-temps.
                let idle: Vec<(String,)> = sqlx::query_as(IDLE)
                    .bind(before)
                    .bind(json_list(&tokens))
                    .fetch_all(&mut *tx)
                    .await?;
                let idle: Vec<String> = idle.into_iter().map(|(token,)| token).collect();
                let dropped = drop_all(tx, &idle).await?;
                Ok((Some(dropped), -dropped))
            })
        })
        .await
    }

    /// Cette inscription a-t-elle déjà reçu une notification (ou vient-elle d'un relais d'avant) ?
    pub async fn is_served(&self, token: &str) -> Result<bool> {
        let (unproven,): (bool,) =
            sqlx::query_as("SELECT EXISTS (SELECT 1 FROM registration_unproven WHERE token = ?)")
                .bind(token)
                .fetch_one(&self.pool)
                .await?;
        Ok(!unproven)
    }

    /// Inscriptions déjà servies que `expire` effacerait maintenant.
    pub async fn served_expired(&self, now_ms: i64, ttl_ms: i64) -> Result<i64> {
        let before = now_ms - ttl_ms;
        if self.fresh_from > before {
            return Ok(0);
        }
        let (count,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM registration_activity AS a WHERE a.used_at < ? \
             AND NOT EXISTS (SELECT 1 FROM registration_unproven AS u WHERE u.token = a.token)",
        )
        .bind(before)
        .fetch_one(&self.pool)
        .await?;
        Ok(count)
    }

    pub fn is_closed(&self) -> bool {
        self.writer.is_closed()
    }

    /// Ferme la base, une fois finie l'écriture en cours.
    pub async fn close(&self) {
        let _one = self.writing.lock().await;
        if let Err(failure) = self.note_alive(crate::routes::now_ms()).await {
            tracing::error!("relay state not saved: {failure:#}");
        }
        self.writer.close().await;
        self.pool.close().await;
    }
}

#[cfg(test)]
impl Store {
    /// Remplit la base d'inscriptions inventées, une clé chacune.
    pub async fn fill(&self, rows: i64) {
        for sql in [
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) \
             INSERT INTO registrations (token, platform, device_token, server_key, sandbox, created_at) \
             SELECT 'fill-' || i, 'fcm', 'device-' || i, 'key-' || i, 0, i FROM n",
            "INSERT INTO registration_unproven SELECT token, server_key, created_at FROM registrations \
             LIMIT ?",
        ] {
            sqlx::query(sql).bind(rows).execute(&self.writer).await.unwrap();
        }
        self.recount().await.unwrap();
    }
}

fn json_list(tokens: &[String]) -> String {
    serde_json::Value::from(tokens.to_vec()).to_string()
}

/// Note un usage, si le dernier noté remonte à plus de `every_ms`.
async fn touch(tx: &mut SqliteConnection, token: &str, now_ms: i64, every_ms: i64) -> Result<()> {
    sqlx::query(
        "INSERT INTO registration_activity (token, used_at) VALUES (?, ?) \
         ON CONFLICT (token) DO UPDATE SET used_at = excluded.used_at \
         WHERE used_at < excluded.used_at - ?",
    )
    .bind(token)
    .bind(now_ms)
    .bind(every_ms)
    .execute(tx)
    .await?;
    Ok(())
}

/// Efface ces inscriptions et leurs traces ; dit combien il y en avait.
async fn drop_all(tx: &mut SqliteConnection, tokens: &[String]) -> Result<i64> {
    if tokens.is_empty() {
        return Ok(0);
    }
    let list = json_list(tokens);
    for sql in [
        "DELETE FROM registration_activity WHERE token IN (SELECT value FROM json_each(?))",
        "DELETE FROM registration_unproven WHERE token IN (SELECT value FROM json_each(?))",
    ] {
        sqlx::query(sql).bind(&list).execute(&mut *tx).await?;
    }
    let done =
        sqlx::query("DELETE FROM registrations WHERE token IN (SELECT value FROM json_each(?))")
            .bind(&list)
            .execute(&mut *tx)
            .await?;
    Ok(done.rows_affected() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "BKey";

    #[tokio::test]
    async fn une_reinscription_rend_la_meme_adresse_et_met_a_jour_le_bac_a_sable() {
        let store = Store::open(":memory:").await.unwrap();
        let first = store.register(Platform::Apns, "ab", KEY, false, None, 1).await.unwrap();
        assert_eq!(first.token.len(), 32);
        assert!(first.token.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)));
        let again = store.register(Platform::Apns, "ab", KEY, true, None, 2).await.unwrap();
        assert_eq!(again.token, first.token);
        assert!(again.sandbox);
        assert!(store.get(&first.token).await.unwrap().unwrap().sandbox);
        // Une autre clé d'instance : une autre adresse pour le même appareil.
        let other = store.register(Platform::Apns, "ab", "BOther", false, None, 3).await.unwrap();
        assert_ne!(other.token, first.token);
        // La même chaîne sur l'autre plateforme : un autre appareil.
        let fcm = store.register(Platform::Fcm, "ab", KEY, false, None, 4).await.unwrap();
        assert_ne!(fcm.token, first.token);
    }

    #[tokio::test]
    async fn supprimer_efface_l_adresse() {
        let store = Store::open(":memory:").await.unwrap();
        let reg = store.register(Platform::Fcm, "device", KEY, false, None, 1).await.unwrap();
        assert_eq!(store.get(&reg.token).await.unwrap(), Some(reg.clone()));
        assert!(store.delete(&reg.token).await.unwrap());
        assert!(!store.delete(&reg.token).await.unwrap());
        assert_eq!(store.get(&reg.token).await.unwrap(), None);
    }

    /// Une base écrite par le relais Plimail (Node) se lit telle quelle.
    #[tokio::test]
    async fn une_base_de_plimail_se_lit_telle_quelle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.sqlite");
        let path = path.to_str().unwrap();
        {
            let store = Store::open(path).await.unwrap();
            // Ligne telle que l'écrit le premier relais.
            sqlx::query(
                "INSERT INTO registrations (token, platform, device_token, server_key, sandbox, \
                 created_at) VALUES ('tok-from-node-000000000000000000', 'apns', 'cd', 'BK', 1, 5)",
            )
            .execute(&store.pool)
            .await
            .unwrap();
            store.close().await;
        }
        let store = Store::open(path).await.unwrap();
        let reg = store.get("tok-from-node-000000000000000000").await.unwrap().unwrap();
        assert_eq!(reg.platform, Platform::Apns);
        assert_eq!(reg.device_token, "cd");
        assert_eq!(reg.server_key, "BK");
        assert!(reg.sandbox);
        let same = store.register(Platform::Apns, "cd", "BK", true, None, 9).await.unwrap();
        assert_eq!(same.token, "tok-from-node-000000000000000000");
    }

    /// Le schéma d'avant `bundle_id`, tel que l'ancien relais le crée.
    const OLD_SCHEMA: &str = "
      CREATE TABLE registrations (
        token TEXT PRIMARY KEY,
        platform TEXT NOT NULL CHECK (platform IN ('apns', 'fcm')),
        device_token TEXT NOT NULL,
        server_key TEXT NOT NULL,
        sandbox INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE (platform, device_token, server_key)
      );
      INSERT INTO registrations VALUES ('tok-before-000000000000000000000', 'apns', 'ef', 'BK', 0, 1);
    ";

    #[tokio::test]
    async fn une_base_d_avant_recoit_la_colonne_sans_perdre_ses_lignes_et_revient_en_arriere() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.sqlite");
        let path = path.to_str().unwrap();
        {
            let old = SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(path).create_if_missing(true))
                .await
                .unwrap();
            sqlx::raw_sql(OLD_SCHEMA).execute(&old).await.unwrap();
            old.close().await;
        }
        let store = Store::open(path).await.unwrap();
        let reg = store.get("tok-before-000000000000000000000").await.unwrap().unwrap();
        assert_eq!(reg.bundle_id, None);
        assert_eq!(reg.device_token, "ef");
        let named = store
            .register(Platform::Apns, "ef", "BK", false, Some("io.selfhostr.plimail"), 2)
            .await
            .unwrap();
        assert_eq!(named.token, reg.token);
        // Une réinscription sans nom garde l'application déjà connue.
        let again = store.register(Platform::Apns, "ef", "BK", false, None, 3).await.unwrap();
        assert_eq!(again.bundle_id.as_deref(), Some("io.selfhostr.plimail"));
        store.set_bundle_id(&reg.token, "autre").await.unwrap();
        assert_eq!(
            store.get(&reg.token).await.unwrap().unwrap().bundle_id.as_deref(),
            Some("io.selfhostr.plimail"),
            "une application déjà nommée ne change pas"
        );
        // Un second appareil sans nom : NULL, puis fixé une fois.
        let other = store.register(Platform::Apns, "gh", "BK", false, None, 4).await.unwrap();
        store.set_bundle_id(&other.token, "sh.plimail.app").await.unwrap();
        assert_eq!(
            store.get(&other.token).await.unwrap().unwrap().bundle_id.as_deref(),
            Some("sh.plimail.app")
        );
        store.close().await;
        // Retour à l'ancien binaire : ses requêtes (colonnes nommées) lisent et écrivent la même base.
        let back = SqlitePoolOptions::new()
            .connect_with(SqliteConnectOptions::new().filename(path))
            .await
            .unwrap();
        let rows: Vec<(String, String, String, String, i64)> = sqlx::query_as(
            "SELECT token, platform, device_token, server_key, sandbox FROM registrations ORDER BY created_at",
        )
        .fetch_all(&back)
        .await
        .unwrap();
        assert_eq!(rows.len(), 2);
        sqlx::query(
            "INSERT INTO registrations (token, platform, device_token, server_key, sandbox, created_at) \
             VALUES ('tok-written-by-old-binary-00000000', 'fcm', 'x', 'k', 0, 9)",
        )
        .execute(&back)
        .await
        .unwrap();
        back.close().await;
        // Et la nouvelle version rouvre cette base sans rien changer de plus.
        let store = Store::open(path).await.unwrap();
        assert_eq!(
            store.get("tok-written-by-old-binary-00000000").await.unwrap().unwrap().bundle_id,
            None
        );
        store.close().await;
    }

    const T0: i64 = 1_800_000_000_000;

    async fn fcm(store: &Store, device: &str, key: &str, at: i64) -> String {
        store.register(Platform::Fcm, device, key, false, None, at).await.unwrap().token
    }

    async fn kept(store: &Store, token: &str) -> bool {
        store.get(token).await.unwrap().is_some()
    }

    async fn expire_all(store: &Store, now: i64) -> i64 {
        while store.catch_up(crate::routes::now_ms()).await.unwrap() {}
        let mut total = 0;
        while let Some(n) = store.expire(now, DEFAULT_TTL_MS, UNKNOWN_KEY_TTL_MS).await.unwrap() {
            total += n;
        }
        total
    }

    /// Le ménage et la recherche de place en même temps visent les mêmes lignes : aucun ne s'arrête pour autant.
    #[tokio::test]
    async fn le_menage_va_au_bout_meme_si_d_autres_prennent_ses_lignes() {
        let store = Store::open(":memory:").await.unwrap();
        for i in 0..3 * CHUNK {
            fcm(&store, &format!("fake-{i}"), &format!("key-{i}"), T0 + i).await;
        }
        while store.catch_up(T0).await.unwrap() {}
        // Leurs inscriptions sont parties, pas encore leurs traces.
        sqlx::query("DELETE FROM registrations WHERE created_at < ?")
            .bind(T0 + CHUNK)
            .execute(&store.pool)
            .await
            .unwrap();
        assert_eq!(expire_all(&store, T0 + UNKNOWN_KEY_TTL_MS + DAY_MS).await, 2 * CHUNK);
        assert_eq!(traces(&store).await, (0, 0));
    }

    #[tokio::test]
    async fn une_inscription_expire_sans_usage_plus_tot_si_rien_ne_peut_l_atteindre() {
        let store = Store::open(":memory:").await.unwrap();
        let fake = fcm(&store, "fake", "made-up", T0).await;
        let served = fcm(&store, "served", "made-up-too", T0).await;
        let quiet = fcm(&store, "quiet", "instance", T0).await;
        let again = fcm(&store, "again", "made-up-3", T0).await;
        store.delivered(&served, T0).await.unwrap();
        store.saw_instance_key("instance", T0).await.unwrap();
        fcm(&store, "again", "made-up-3", T0 + 30 * DAY_MS).await;
        assert_eq!(expire_all(&store, T0 + UNKNOWN_KEY_TTL_MS).await, 0);
        assert_eq!(expire_all(&store, T0 + UNKNOWN_KEY_TTL_MS + 1).await, 1);
        assert!(!kept(&store, &fake).await);
        assert!(kept(&store, &again).await, "registering again is a use");
        assert_eq!(store.count(), 3);
        // Servie encore au jour 200 : 270 jours de plus. L'autre s'arrête là.
        store.delivered(&served, T0 + 200 * DAY_MS).await.unwrap();
        assert_eq!(expire_all(&store, T0 + DEFAULT_TTL_MS + 1).await, 2);
        assert!(kept(&store, &served).await && !kept(&store, &quiet).await);
        assert_eq!(store.count(), 1);
    }

    #[tokio::test]
    async fn la_place_se_prend_aux_inscriptions_inconnues_les_plus_anciennes() {
        let store = Store::open(":memory:").await.unwrap();
        let quiet = fcm(&store, "quiet", "instance", T0).await;
        let served = fcm(&store, "served", "made-up", T0).await;
        store.saw_instance_key("instance", T0).await.unwrap();
        store.delivered(&served, T0).await.unwrap();
        let mut fakes = vec![];
        for i in 0..10 {
            fakes.push(fcm(&store, &format!("fake-{i}"), &format!("key-{i}"), T0 + i).await);
        }
        // Réinscrite un jour plus tard : elle passe derrière les autres.
        fcm(&store, "fake-0", "key-0", T0 + 2 * DAY_MS).await;
        assert_eq!(store.make_room(200).await.unwrap(), 2);
        assert!(kept(&store, &fakes[0]).await);
        assert!(!kept(&store, &fakes[1]).await && !kept(&store, &fakes[2]).await);
        while store.make_room(200).await.unwrap() > 0 {}
        assert!(kept(&store, &quiet).await && kept(&store, &served).await);
        assert_eq!(store.count(), 2, "every unknown one gave way, nothing else");
    }

    #[tokio::test]
    async fn une_inondation_avec_la_cle_d_une_instance_ne_coute_qu_a_cette_cle() {
        let store = Store::open(":memory:").await.unwrap();
        let quiet = fcm(&store, "quiet", "instance", T0).await;
        let served = fcm(&store, "served", "flooded", T0).await;
        store.delivered(&served, T0).await.unwrap();
        for key in ["instance", "flooded"] {
            store.saw_instance_key(key, T0).await.unwrap();
        }
        for i in 0..50 {
            fcm(&store, &format!("fake-{i}"), "flooded", T0 + 1 + i).await;
        }
        while store.make_room(200).await.unwrap() > 0 {}
        assert!(kept(&store, &quiet).await && kept(&store, &served).await);
        // 1 % du total n'est plus une inondation : les nouveaux de cette instance restent.
        assert_eq!(store.count(), 4);
    }

    #[tokio::test]
    async fn un_appareil_garde_32_cles_au_plus_et_perd_la_moins_utilisee() {
        let store = Store::open(":memory:").await.unwrap();
        let mut tokens = vec![];
        for i in 0..MAX_REGISTRATIONS_PER_DEVICE as i64 {
            tokens.push(fcm(&store, "device", &format!("key-{i}"), T0 + i * DAY_MS).await);
        }
        store.delivered(&tokens[0], T0 + 100 * DAY_MS).await.unwrap();
        let other = fcm(&store, "other", "key-0", T0).await;
        let extra = fcm(&store, "device", "key-new", T0 + 101 * DAY_MS).await;
        assert!(kept(&store, &tokens[0]).await && !kept(&store, &tokens[1]).await);
        assert!(kept(&store, &extra).await && kept(&store, &other).await);
        assert_eq!(store.count(), MAX_REGISTRATIONS_PER_DEVICE as i64 + 1);
    }

    async fn traces(store: &Store) -> (i64, i64) {
        sqlx::query_as(
            "SELECT (SELECT count(*) FROM registration_activity), \
             (SELECT count(*) FROM registration_unproven)",
        )
        .fetch_one(&store.pool)
        .await
        .unwrap()
    }

    /// La base du relais en service (iPhone des deux applications, Android),
    /// puis un retour à ses requêtes, puis la nouvelle version.
    #[tokio::test]
    async fn les_telephones_deja_inscrits_restent_de_confiance_aller_et_retour() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.sqlite");
        let path = path.to_str().unwrap();
        let raw = |path: &str| {
            let options = SqliteConnectOptions::new().filename(path).create_if_missing(true);
            SqlitePoolOptions::new().connect_with(options)
        };
        let old = raw(path).await.unwrap();
        sqlx::raw_sql(SCHEMA).execute(&old).await.unwrap();
        // Des lignes bien plus vieilles que toute durée de vie, sans trace d'usage.
        sqlx::raw_sql(
            "ALTER TABLE registrations ADD COLUMN bundle_id TEXT;
             INSERT INTO registrations VALUES ('old-ios', 'apns', 'a', 'k', 0, 1, NULL);
             INSERT INTO registrations VALUES ('new-ios', 'apns', 'b', 'k', 0, 1, 'io.selfhostr.plimail');
             INSERT INTO registrations VALUES ('android', 'fcm', 'c', 'k', 0, 1, NULL);",
        )
        .execute(&old)
        .await
        .unwrap();
        old.close().await;

        let store = Store::open(path).await.unwrap();
        let now = crate::routes::now_ms();
        assert_eq!(store.count(), 3);
        assert_eq!(expire_all(&store, now + UNKNOWN_KEY_TTL_MS + DAY_MS).await, 0);
        assert_eq!(store.make_room(1).await.unwrap(), 0, "none of them ever gives way");
        assert_eq!(traces(&store).await, (3, 0));
        let added = fcm(&store, "d", "k", now).await;
        store.close().await;

        // Les requêtes de l'ancien relais : une ligne de plus, une de moins.
        let old = raw(path).await.unwrap();
        sqlx::query(
            "INSERT INTO registrations (token, platform, device_token, server_key, sandbox, bundle_id, \
             created_at) VALUES ('during', 'fcm', 'e', 'k', 0, NULL, 1)",
        )
        .execute(&old)
        .await
        .unwrap();
        sqlx::query("DELETE FROM registrations WHERE token = ?")
            .bind(&added)
            .execute(&old)
            .await
            .unwrap();
        old.close().await;

        let store = Store::open(path).await.unwrap();
        assert_eq!(store.count(), 4);
        assert_eq!(store.make_room(1).await.unwrap(), 0);
        assert_eq!(expire_all(&store, now + DEFAULT_TTL_MS - DAY_MS).await, 0);
        assert_eq!(traces(&store).await, (4, 0), "a use for each, nothing left of the deleted one");
        assert_eq!(expire_all(&store, now + UNKNOWN_KEY_TTL_MS + DAY_MS).await, 0);
        for token in ["old-ios", "new-ios", "android", "during"] {
            assert!(kept(&store, token).await, "{token}");
        }
        let new = store.get("new-ios").await.unwrap().unwrap();
        assert_eq!(new.bundle_id.as_deref(), Some("io.selfhostr.plimail"));
        store.close().await;
    }

    #[tokio::test]
    async fn des_inscriptions_et_des_envois_en_meme_temps_ne_se_bloquent_pas() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.sqlite");
        let store = std::sync::Arc::new(Store::open(path.to_str().unwrap()).await.unwrap());
        let tasks: Vec<_> = (0..200)
            .map(|i| {
                let store = store.clone();
                tokio::spawn(async move {
                    // Deux fois chacun : la même adresse, quel que soit l'ordre.
                    let device = format!("device-{}", i % 100);
                    let token = fcm(&store, &device, "k", T0).await;
                    store.delivered(&token, T0 + 1).await.unwrap();
                    store.expire(T0, DEFAULT_TTL_MS, UNKNOWN_KEY_TTL_MS).await.unwrap();
                    token
                })
            })
            .collect();
        let mut tokens = HashSet::new();
        for task in tasks {
            tokens.insert(task.await.unwrap());
        }
        assert_eq!((tokens.len(), store.count()), (100, 100));
    }

    async fn on_disk() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("relay.sqlite").to_str().unwrap().to_string();
        (dir, path)
    }

    /// Un client qui raccroche au pire moment : l'écriture et son compte vont ensemble.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn un_client_qui_raccroche_ne_fausse_pas_le_compte() {
        let (_dir, path) = on_disk().await;
        let store = Arc::new(Store::open(&path).await.unwrap());
        for i in 0..300u64 {
            let device = format!("device-{i}");
            let wait = Duration::from_micros(i * 7 % 900);
            let _ = tokio::time::timeout(wait, fcm(&store, &device, "k", T0)).await;
            if i % 3 == 0
                && let Some(known) = store.find(Platform::Fcm, &device, "k").await.unwrap()
            {
                let _ = tokio::time::timeout(wait, store.delete(&known.token)).await;
            }
        }
        // Les écritures lancées vont au bout, chacune dans sa tâche.
        tokio::time::sleep(Duration::from_millis(500)).await;
        drop(store.writing.lock().await);
        let counted = store.count();
        store.recount().await.unwrap();
        assert_eq!(counted, store.count());
    }

    /// Un téléphone de retour après l'expiration, pendant le ménage : l'adresse rendue existe.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn un_telephone_de_retour_pendant_le_menage_recoit_une_adresse_qui_dure() {
        let (_dir, path) = on_disk().await;
        let store = Arc::new(Store::open(&path).await.unwrap());
        let later = T0 + DEFAULT_TTL_MS + DAY_MS;
        while store.catch_up(1).await.unwrap() {}
        for round in 0..100 {
            let device = format!("device-{round}");
            fcm(&store, &device, "k", T0).await;
            let (cleaning, evicting) = (store.clone(), store.clone());
            let sweep = tokio::spawn(async move {
                cleaning.expire(later, DEFAULT_TTL_MS, UNKNOWN_KEY_TTL_MS).await.unwrap()
            });
            let room = tokio::spawn(async move { evicting.make_room(100).await.unwrap() });
            let token = fcm(&store, &device, "k", later).await;
            sweep.await.unwrap();
            room.await.unwrap();
            // `make_room` a pu la prendre après coup, jamais avec la date qu'il avait lue avant.
            let expired = store.expire(later, DEFAULT_TTL_MS, UNKNOWN_KEY_TTL_MS).await.unwrap();
            assert_eq!(expired, None, "round {round}");
            store.delivered(&token, later).await.unwrap();
        }
        let counted = store.count();
        store.recount().await.unwrap();
        assert_eq!(counted, store.count());
    }

    #[tokio::test]
    async fn une_reinscription_pendant_la_recherche_de_place_la_met_a_l_abri() {
        let store = Store::open(":memory:").await.unwrap();
        let token = fcm(&store, "back", "made-up", T0).await;
        let seen = vec![(token.clone(), T0)];
        fcm(&store, "back", "made-up", T0 + 1).await;
        assert_eq!(store.evict(seen).await.unwrap(), 0);
        assert!(kept(&store, &token).await);
        assert_eq!(store.evict(vec![(token.clone(), T0 + 1)]).await.unwrap(), 1);
    }

    /// Des mois sous un relais d'avant, qui sert sans rien noter : tout repart d'aujourd'hui.
    #[tokio::test]
    async fn apres_une_longue_absence_chaque_inscription_repart_d_aujourd_hui() {
        let (_dir, path) = on_disk().await;
        let now = crate::routes::now_ms();
        let past = now - 100 * DAY_MS;
        for (alive_at, expired) in [(now, 1), (past, 0)] {
            let store = Store::open(&path).await.unwrap();
            fcm(&store, "phone", "k", past).await;
            store.close().await;
            let store = Store::open(&path).await.unwrap();
            // Une base servie depuis longtemps ; `alive_at`, la dernière trace de cette version.
            sqlx::query("UPDATE relay_state SET alive_at = ?, fresh_from = ?")
                .bind(alive_at)
                .bind(past)
                .execute(&store.writer)
                .await
                .unwrap();
            // Sans passer par `close`, qui noterait la date du jour.
            drop(store);
            let store = Store::open(&path).await.unwrap();
            assert_eq!(expire_all(&store, now).await, expired, "alive_at {alive_at}");
            store.close().await;
        }
    }

    #[tokio::test]
    async fn une_horloge_folle_se_voit_au_nombre_de_telephones_servis_a_effacer() {
        let store = Store::open(":memory:").await.unwrap();
        let now = crate::routes::now_ms();
        let mut tokens = Vec::new();
        for i in 0..4 {
            let device = format!("device-{i}");
            let new = store.register(Platform::Fcm, &device, "key", false, None, now).await;
            tokens.push(new.unwrap().token);
        }
        for token in &tokens[..3] {
            store.delivered(token, now).await.unwrap();
            assert!(store.is_served(token).await.unwrap());
        }
        assert!(!store.is_served(&tokens[3]).await.unwrap());
        assert_eq!(store.served_expired(now, DEFAULT_TTL_MS).await.unwrap(), 0);
        let years = now + 10 * 365 * DAY_MS;
        assert_eq!(store.served_expired(years, DEFAULT_TTL_MS).await.unwrap(), 3);
    }

    #[tokio::test]
    async fn une_copie_se_fait_pendant_que_le_relais_sert() {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
        let store = Store::open(&path("relay.sqlite")).await.unwrap();
        let new = store.register(Platform::Fcm, "device", "key", false, None, 1).await.unwrap();
        assert_eq!(backup(&path("relay.sqlite"), &path("copy.sqlite")).await.unwrap(), 1);
        assert!(backup(&path("relay.sqlite"), &path("copy.sqlite")).await.is_err(), "kept");
        store.close().await;
        let copy = Store::open(&path("copy.sqlite")).await.unwrap();
        assert_eq!(copy.get(&new.token).await.unwrap(), Some(new));
    }
}
