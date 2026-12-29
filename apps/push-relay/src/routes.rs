//! Routes HTTP du relais.
//!
//! - `POST /register` `{platform, deviceToken, applicationServerKey, sandbox?, bundleId?}`
//!   → `201 {"endpoint": "<origine>/push/<token>", "token": "<token>"}` ;
//! - `DELETE /register/:token` `{deviceToken}` → `204` ;
//! - `POST /push/:token` : Web Push (VAPID, et `X-Relay-Token` ou une clé déjà connue) → `201` ;
//! - `GET /health` → `{"ok":true}`.
//!
//! Les erreurs sont `{"error": "<motif>"}`. Les journaux ne portent que des
//! empreintes de 12 caractères, jamais un jeton d'appareil, d'adresse ou
//! d'instance, ni une charge utile.

use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, AtomicU8, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Path, State};
use axum::http::header::{AUTHORIZATION, CONTENT_ENCODING, HOST, RETRY_AFTER};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::apns::SYNC_TOPIC;
use crate::backoff::{Backoff, send_with_backoff};
use crate::fcm::{Outgoing, PushSender, SendError};
use crate::guard::{DEFAULT_FREE, DeletionGuard, most_expired};
use crate::instances::{INSTANCE_TOKEN_HEADER, InstanceAuth};
use crate::limit::{FairLimiter, RateLimiter, Urgency, ip_key, network_of};
use crate::metrics::{self, Metrics};
use crate::store::{
    DEFAULT_MAX_REGISTRATIONS, DEFAULT_TTL_MS, Platform, Store, UNKNOWN_KEY_TTL_MS,
};
use crate::vapid;

/// Plus gros chiffré accepté : une fois en
/// base64, il tient dans les 4096 octets de FCM et d'APNs.
pub const MAX_CIPHERTEXT: usize = 3000;
/// Taille maximale d'une demande `/register`.
const MAX_REGISTER_BODY: usize = 8192;
/// En-tête aes128gcm (sel 16, rs 4, idlen 1, clé P-256 de 65 octets) plus le
/// délimiteur et l'étiquette d'un enregistrement.
const MIN_AES128GCM: usize = 16 + 4 + 1 + 65 + 1 + 16;
/// TTL maximal transmis (28 jours).
const MAX_TTL_SECS: u64 = 28 * 86_400;
const URGENCIES: [&str; 4] = ["very-low", "low", "normal", "high"];

/// Lignes de journal pour les refus que n'importe qui peut provoquer, par
/// adresse et par minute.
const REFUSAL_LINES_PER_MINUTE: u32 = 20;
/// Les inscriptions expirées sont cherchées au plus à cette cadence.
const SWEEP_EVERY_MS: i64 = 3_600_000;
/// Pause entre deux morceaux du ménage : les envois passent entre.
const SWEEP_PAUSE: Duration = Duration::from_millis(50);
/// La même, pour le rattrapage après un relais d'avant (surtout de la lecture).
const CATCH_UP_PAUSE: Duration = Duration::from_millis(5);
/// Une même alerte n'est écrite qu'à cette cadence.
const ALERT_EVERY: Duration = Duration::from_secs(600);
/// « Disparu » de suite, sans aucune remise, qui valent une alerte.
const UNPROVEN_ALERT: u32 = 5;
/// Pourcentages du maximum où le journal dit que le relais se remplit.
const FILLING_AT: [i64; 2] = [50, 80];

/// Ce que le relais garde d'inscriptions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bounds {
    /// Au-delà, les inscriptions jamais servies cèdent la place, sinon 503.
    pub max_registrations: i64,
    /// Durée de vie sans usage.
    pub ttl_ms: i64,
    /// Téléphones déjà servis effacés par jour et par plateforme sans se poser
    /// de question (`guard.rs`) ; 0 : aucun ne l'est jamais.
    pub max_deletions: u32,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            max_registrations: DEFAULT_MAX_REGISTRATIONS,
            ttl_ms: DEFAULT_TTL_MS,
            max_deletions: DEFAULT_FREE,
        }
    }
}

/// Quotas, par minute (0 = désactivé).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// `POST /register` et `DELETE`, par adresse de client.
    pub register_per_minute: u32,
    /// Appareils encore inconnus, par réseau IPv6 /48 (ci-dessus, un /64
    /// compte pour une adresse).
    pub register_per_network_per_minute: u32,
    /// Envois par instance, partagés entre ses appareils : une instance
    /// bavarde n'étouffe pas les autres.
    pub push_per_instance_per_minute: u32,
    /// Envois par adresse (`/push/<token>`).
    pub push_per_token_per_minute: u32,
    /// Envois par appareil, quelles que soient l'instance et l'adresse.
    pub push_per_device_per_minute: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            register_per_minute: 10,
            register_per_network_per_minute: 120,
            push_per_instance_per_minute: 600,
            push_per_token_per_minute: 60,
            push_per_device_per_minute: 120,
        }
    }
}

/// Ce qui remet les messages : APNs, FCM, ou les deux.
pub struct Providers {
    pub apns: Option<Arc<dyn PushSender>>,
    pub fcm: Option<Arc<dyn PushSender>>,
    /// Identifiants d'application iOS servis, celui par défaut d'abord.
    pub bundle_ids: Vec<String>,
}

/// État du relais.
pub struct Relay {
    metrics: Metrics,
    store: Store,
    providers: Providers,
    instances: InstanceAuth,
    /// Origines publiques du relais : bases des adresses et `aud` VAPID admis.
    /// La première répond aux noms inconnus.
    origins: Vec<String>,
    /// Clés de serveur coupées, entières ou en empreinte.
    blocked_keys: Vec<String>,
    backoff: Backoff,
    bounds: Bounds,
    register_limit: RateLimiter,
    network_limit: RateLimiter,
    instance_limit: FairLimiter,
    refusal_lines: RateLimiter,
    full_lines: RateLimiter,
    alert_lines: RateLimiter,
    /// « Disparu » pas crus depuis la dernière remise.
    unproven: AtomicU32,
    /// Effacements des téléphones APNs, puis FCM.
    deletions: [DeletionGuard; 2],
    /// Une seule recherche de place à la fois : les suivantes profitent de celle-là.
    making_room: tokio::sync::Mutex<()>,
    /// Dernier ménage des inscriptions expirées.
    swept_at: AtomicI64,
    /// Paliers de `FILLING_AT` atteints.
    filling: AtomicU8,
    token_limit: RateLimiter,
    device_limit: RateLimiter,
    client_ip_header: Option<HeaderName>,
}

impl Relay {
    pub fn new(
        store: Store,
        providers: Providers,
        instances: InstanceAuth,
        origins: Vec<String>,
        limits: Limits,
        client_ip_header: Option<HeaderName>,
    ) -> Self {
        Self {
            metrics: Metrics::new(&origins),
            store,
            providers,
            instances,
            origins,
            blocked_keys: Vec::new(),
            backoff: Backoff::default(),
            bounds: Bounds::default(),
            register_limit: RateLimiter::per_minute(limits.register_per_minute).open_when_full(),
            network_limit: RateLimiter::per_minute(limits.register_per_network_per_minute),
            instance_limit: FairLimiter::per_minute(limits.push_per_instance_per_minute),
            refusal_lines: RateLimiter::per_minute(REFUSAL_LINES_PER_MINUTE),
            full_lines: RateLimiter::per_minute(1),
            alert_lines: RateLimiter::new(1, ALERT_EVERY),
            unproven: AtomicU32::new(0),
            deletions: [DEFAULT_FREE; 2].map(DeletionGuard::new),
            making_room: tokio::sync::Mutex::default(),
            swept_at: AtomicI64::new(0),
            filling: AtomicU8::new(0),
            token_limit: RateLimiter::per_minute(limits.push_per_token_per_minute),
            device_limit: RateLimiter::per_minute(limits.push_per_device_per_minute),
            client_ip_header,
        }
    }

    /// Remplace les délais de nouvel essai (tests).
    pub fn with_backoff(mut self, backoff: Backoff) -> Self {
        self.backoff = backoff;
        self
    }

    pub fn with_blocked_keys(mut self, keys: Vec<String>) -> Self {
        self.blocked_keys = keys;
        self
    }

    fn is_blocked(&self, key: &str) -> bool {
        !self.blocked_keys.is_empty()
            && self.blocked_keys.iter().any(|b| b == key || *b == log_id(key))
    }

    /// Le serveur que sa seule signature fait reconnaître : elle est bonne, et
    /// une instance autorisée s'est déjà servie de cette clé.
    async fn known_signer(&self, authorization: Option<&str>) -> anyhow::Result<Option<String>> {
        let Some(key) = vapid::claimed_key(authorization) else { return Ok(None) };
        let known = self.store.knows_instance_key(key).await?
            && vapid::check_vapid(authorization, key, &self.origins, now_ms() / 1000).is_ok();
        Ok(known.then(|| format!("key-{}", log_id(key))))
    }

    pub fn with_bounds(mut self, bounds: Bounds) -> Self {
        self.bounds = bounds;
        self.deletions = [bounds.max_deletions; 2].map(DeletionGuard::new);
        self
    }

    /// Une ligne chaque fois que le relais passe un palier de `FILLING_AT`.
    fn watch_size(&self) {
        let (count, max) = (self.store.count(), self.bounds.max_registrations);
        let level = FILLING_AT.iter().filter(|part| count >= max * **part / 100).count() as u8;
        if level > self.filling.swap(level, Ordering::Relaxed) {
            tracing::warn!(count, max, "relay filling up");
        }
    }

    /// Combien de places se sont libérées ; un échec se journalise.
    async fn make_room(&self, max: i64) -> i64 {
        let freed = self.store.make_room(max).await.unwrap_or_else(|failure| {
            tracing::error!("no room made: {failure:#}");
            0
        });
        self.metrics.deleted("room", freed);
        freed
    }

    /// Lance, une fois par heure au plus, le ménage des inscriptions expirées.
    fn sweep(self: &Arc<Self>, now: i64) {
        let last = self.swept_at.load(Ordering::Relaxed);
        let due = now - last >= SWEEP_EVERY_MS;
        let claimed = due
            && self
                .swept_at
                .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok();
        if !claimed {
            return;
        }
        let relay = self.clone();
        tokio::spawn(async move {
            let mut deleted = 0;
            loop {
                match relay.store.catch_up(now).await {
                    Ok(true) => tokio::time::sleep(CATCH_UP_PAUSE).await,
                    Ok(false) => break,
                    // Le relais s'arrête : la suite au prochain démarrage.
                    Err(_) if relay.store.is_closed() => return,
                    Err(failure) => {
                        tracing::error!("registrations not checked: {failure:#}");
                        return;
                    }
                }
            }
            while relay.expiry_is_sane(now).await {
                match relay.store.expire(now, relay.bounds.ttl_ms, UNKNOWN_KEY_TTL_MS).await {
                    Ok(None) => break,
                    Ok(Some(count)) => deleted += count,
                    Err(_) if relay.store.is_closed() => return,
                    Err(failure) => {
                        tracing::error!("expired registrations not deleted: {failure:#}");
                        break;
                    }
                }
                tokio::time::sleep(SWEEP_PAUSE).await;
            }
            if deleted > 0 {
                relay.metrics.deleted("expired", deleted);
                tracing::info!(count = deleted, "expired registrations deleted");
            }
            for done in [relay.store.recount().await, relay.store.note_alive(now).await] {
                if let Err(failure) = done
                    && !relay.store.is_closed()
                {
                    tracing::error!("housekeeping not finished: {failure:#}");
                }
            }
        });
    }

    pub fn instance_count(&self) -> usize {
        self.instances.len()
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    pub fn metrics(&self) -> &Metrics {
        &self.metrics
    }

    /// Le garde-fou a-t-il arrêté les effacements, par plateforme ?
    pub fn deletions_stopped(&self) -> [(&'static str, bool); 2] {
        [Platform::Apns, Platform::Fcm].map(|p| (p.as_str(), self.deletions(p).is_stopped()))
    }

    fn deletions(&self, platform: Platform) -> &DeletionGuard {
        match platform {
            Platform::Apns => &self.deletions[0],
            Platform::Fcm => &self.deletions[1],
        }
    }

    /// Une ligne `ALERT` : quelqu'un doit regarder les réglages du relais.
    fn alert(&self, platform: Platform, what: &str) {
        let platform = platform.as_str();
        if self.alert_lines.check(&format!("{platform} {what}")).is_ok() {
            tracing::error!(platform, "ALERT: {what}");
        }
    }

    /// Le ménage effacerait-il trop de téléphones déjà servis ?
    async fn expiry_is_sane(&self, now: i64) -> bool {
        let most = most_expired(self.bounds.max_deletions, self.store.count());
        match self.store.served_expired(now, self.bounds.ttl_ms).await {
            Ok(count) if count > most => {
                tracing::error!(
                    count,
                    most,
                    "ALERT: too many phones expired at once, none deleted: check the clock"
                );
                false
            }
            Ok(_) => true,
            Err(failure) => {
                if !self.store.is_closed() {
                    tracing::error!("expired registrations not counted: {failure:#}");
                }
                false
            }
        }
    }

    fn sender(&self, platform: Platform) -> Option<&Arc<dyn PushSender>> {
        match platform {
            Platform::Apns => self.providers.apns.as_ref(),
            Platform::Fcm => self.providers.fcm.as_ref(),
        }
    }
}

pub fn router(relay: Arc<Relay>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/register", post(register).layer(DefaultBodyLimit::max(MAX_REGISTER_BODY)))
        .route(
            "/register/{token}",
            delete(unregister).layer(DefaultBodyLimit::max(MAX_REGISTER_BODY)),
        )
        .route("/push/{token}", post(push).layer(DefaultBodyLimit::max(MAX_CIPHERTEXT)))
        .with_state(relay)
}

/// Le programme répond ; rien sur Apple, Google ni la base.
async fn health() -> Response {
    axum::Json(json!({ "ok": true })).into_response()
}

/// Clé de quota du client : l'en-tête du mandataire s'il est configuré
/// (dernière valeur de la liste, celle qu'il a ajoutée), sinon l'adresse de
/// la connexion.
fn client_key(parts: &Parts, header: Option<&HeaderName>) -> String {
    if let Some(name) = header
        && let Some(value) = parts.headers.get(name).and_then(|v| v.to_str().ok())
        && let Some(Ok(ip)) = value.rsplit(',').next().map(|v| v.trim().parse::<IpAddr>())
    {
        return ip_key(ip);
    }
    let peer = parts.extensions.get::<ConnectInfo<SocketAddr>>().map(|info| info.0.ip());
    peer.map(ip_key).unwrap_or_else(|| "unknown".to_string())
}

/// Clé de quota du client.
struct Client(String);

impl FromRequestParts<Arc<Relay>> for Client {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        relay: &Arc<Relay>,
    ) -> Result<Self, Self::Rejection> {
        Ok(Self(client_key(parts, relay.client_ip_header.as_ref())))
    }
}

/// Rang de l'origine que la requête a demandée, `None` si ce n'est aucun des
/// noms du relais (un mandataire qui réécrit `Host`, par exemple).
struct Asked(Option<usize>);

impl FromRequestParts<Arc<Relay>> for Asked {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        relay: &Arc<Relay>,
    ) -> Result<Self, Self::Rejection> {
        // Derrière un mandataire déclaré, le nom d'origine s'il l'a transmis.
        let forwarded =
            relay.client_ip_header.as_ref().and(header(&parts.headers, "x-forwarded-host"));
        let names = [forwarded, header(&parts.headers, HOST.as_str())];
        Ok(Self(names.into_iter().flatten().find_map(|name| origin_named(&relay.origins, name))))
    }
}

/// L'origine de ce `Host`, port par défaut compris ou non.
fn origin_named(origins: &[String], host: &str) -> Option<usize> {
    origins.iter().position(|origin| {
        let (scheme, name) = origin.split_once("://").unwrap_or_default();
        let port = if scheme == "https" { ":443" } else { ":80" };
        host.strip_suffix(port).unwrap_or(host).eq_ignore_ascii_case(name)
    })
}

/// `{"error": "<motif>"}`.
fn error(status: StatusCode, reason: impl Into<String>) -> Response {
    (status, axum::Json(json!({ "error": reason.into() }))).into_response()
}

/// Le corps, ou `None` s'il dépasse la limite de la route (413) ; un corps illisible est traité comme vide.
fn within_limit(body: Result<Bytes, BytesRejection>) -> Option<Bytes> {
    match body {
        Ok(body) => Some(body),
        Err(rejection) if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => None,
        Err(_) => Some(Bytes::new()),
    }
}

/// Empreinte courte d'un secret pour les journaux : de quoi suivre un
/// appareil d'une ligne à l'autre, pas de quoi lui écrire.
pub fn log_id(secret: &str) -> String {
    let digest = Sha256::digest(secret.as_bytes());
    hex::encode(digest)[..12].to_string()
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).map(|value| value.to_str().unwrap_or("\u{fffd}"))
}

/// Jeton d'appareil plausible : 64 à 200 hexadécimaux pour APNs, 20 à 4096
/// caractères `A-Za-z0-9_:-.` pour FCM.
fn valid_device_token(platform: Platform, token: &str) -> bool {
    match platform {
        Platform::Apns => {
            (64..=200).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_hexdigit())
        }
        Platform::Fcm => {
            (20..=4096).contains(&token.len())
                && token.bytes().all(|b| b.is_ascii_alphanumeric() || b"_:-.".contains(&b))
        }
    }
}

/// En-tête `Topic` : 1 à 32 caractères base64url (RFC 8030 §5.4).
fn valid_topic(topic: &str) -> bool {
    (1..=32).contains(&topic.len())
        && topic.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn json_field<'a>(body: &'a Option<Value>, name: &str) -> Option<&'a Value> {
    body.as_ref().and_then(|value| value.get(name))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

/// Ouverte aux applications, qui n'ont pas de jeton d'instance : une
/// inscription seule ne permet pas d'envoyer, seule une instance le peut. Ce
/// qui la borne : les quotas par adresse et par réseau, 32 clés par appareil,
/// une durée de vie sans usage, et un total où les inscriptions jamais servies
/// cèdent la place.
async fn register(
    State(relay): State<Arc<Relay>>,
    client: Client,
    Asked(asked): Asked,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let response = enroll(&relay, client, asked, body).await;
    relay.metrics.registered(asked, response.status().as_u16());
    response
}

async fn enroll(
    relay: &Arc<Relay>,
    Client(client): Client,
    asked: Option<usize>,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let Some(body) = within_limit(body) else {
        return error(StatusCode::PAYLOAD_TOO_LARGE, "body too large");
    };
    if relay.register_limit.check(&client).is_err() {
        return error(StatusCode::TOO_MANY_REQUESTS, "rate limited");
    }
    let body: Option<Value> = serde_json::from_slice(&body).ok();
    let platform = json_field(&body, "platform").and_then(Value::as_str);
    let Some(platform) = platform.and_then(Platform::parse) else {
        return error(StatusCode::BAD_REQUEST, "platform must be apns or fcm");
    };
    if relay.sender(platform).is_none() {
        let reason = format!("{} is not enabled on this relay", platform.as_str());
        return error(StatusCode::BAD_REQUEST, reason);
    }
    let device_token = json_field(&body, "deviceToken").and_then(Value::as_str);
    let Some(device_token) = device_token.filter(|t| valid_device_token(platform, t)) else {
        return error(StatusCode::BAD_REQUEST, "invalid deviceToken");
    };
    let server_key = json_field(&body, "applicationServerKey").and_then(Value::as_str);
    let Some(server_key) = server_key.filter(|key| vapid::is_p256_public_key(key)) else {
        let reason = "applicationServerKey must be an uncompressed P-256 key, base64url";
        return error(StatusCode::BAD_REQUEST, reason);
    };
    let sandbox = json_field(&body, "sandbox") == Some(&Value::Bool(true));
    if sandbox && platform != Platform::Apns {
        return error(StatusCode::BAD_REQUEST, "sandbox applies to apns only");
    }
    // L'application de l'appareil, quand le relais en sert plusieurs ; les apps d'avant n'envoient rien.
    let bundle_id = match json_field(&body, "bundleId") {
        None => None,
        Some(Value::String(id)) if platform == Platform::Apns => {
            if !relay.providers.bundle_ids.iter().any(|known| known == id) {
                return error(StatusCode::BAD_REQUEST, "unknown bundleId");
            }
            Some(id.as_str())
        }
        Some(_) => {
            return error(StatusCode::BAD_REQUEST, "bundleId applies to apns only, as a string");
        }
    };
    let now = now_ms();
    relay.sweep(now);
    let known = match relay.store.has(platform, device_token, server_key).await {
        Ok(known) => known,
        Err(failure) => {
            tracing::error!("registration not read: {failure:#}");
            return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
        }
    };
    // Un téléphone déjà inscrit n'est retenu ni par ses voisins, ni par un relais plein.
    if !known {
        if let Some(network) = network_of(&client)
            && relay.network_limit.check(&network).is_err()
        {
            if relay.refusal_lines.check(&network).is_ok() {
                tracing::warn!(%network, "registrations rate limited");
            }
            return error(StatusCode::TOO_MANY_REQUESTS, "rate limited");
        }
        let max = relay.bounds.max_registrations;
        // La place faite est pour cette inscription-ci : une voisine qui la prend entre-temps ne la fait pas refuser.
        while relay.store.count() >= max {
            let _one = relay.making_room.lock().await;
            if relay.store.count() < max {
                continue;
            }
            if relay.make_room(max).await > 0 {
                if relay.full_lines.check("freed").is_ok() {
                    tracing::error!(
                        max,
                        "relay full, deleting registrations that never got a push"
                    );
                }
                break;
            }
            if relay.full_lines.check("refused").is_ok() {
                tracing::error!(max, "registration refused, relay full");
            }
            return error(StatusCode::SERVICE_UNAVAILABLE, "relay full, try again later");
        }
    }
    let registered =
        relay.store.register(platform, device_token, server_key, sandbox, bundle_id, now).await;
    relay.watch_size();
    let registration = match registered {
        Ok(registration) => registration,
        Err(failure) => {
            tracing::error!("registration not stored: {failure:#}");
            return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
        }
    };
    // Sous le nom demandé : l'instance refuse une adresse d'un autre nom que le sien.
    let origin = &relay.origins[asked.unwrap_or(0)];
    let endpoint = format!("{origin}/push/{}", registration.token);
    let body = json!({ "endpoint": endpoint, "token": registration.token });
    (StatusCode::CREATED, axum::Json(body)).into_response()
}

/// Seul l'appareil peut se désinscrire : il le prouve avec son propre jeton,
/// que l'instance ne voit jamais.
async fn unregister(
    State(relay): State<Arc<Relay>>,
    Client(client): Client,
    Path(token): Path<String>,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let Some(body) = within_limit(body) else {
        return error(StatusCode::PAYLOAD_TOO_LARGE, "body too large");
    };
    if relay.register_limit.check(&client).is_err() {
        return error(StatusCode::TOO_MANY_REQUESTS, "rate limited");
    }
    let body: Option<Value> = serde_json::from_slice(&body).ok();
    let given = json_field(&body, "deviceToken").and_then(Value::as_str);
    let registration = match relay.store.get(&token).await {
        Ok(registration) => registration,
        Err(failure) => {
            tracing::error!("registration not read: {failure:#}");
            return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
        }
    };
    let (Some(registration), Some(given)) = (registration, given) else {
        return error(StatusCode::NOT_FOUND, "not found");
    };
    let expected = registration.device_token.as_bytes();
    let same = given.len() == expected.len() && bool::from(given.as_bytes().ct_eq(expected));
    if !same {
        return error(StatusCode::NOT_FOUND, "not found");
    }
    if let Err(failure) = relay.store.delete(&registration.token).await {
        tracing::error!("registration not deleted: {failure:#}");
        return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
    }
    relay.metrics.deleted("unregistered", 1);
    StatusCode::NO_CONTENT.into_response()
}

/// Quota d'envois par minute de l'instance, dit à celles qui ont un jeton :
/// elles se règlent dessus. 0 : pas de limite.
pub const LIMIT_HEADER: &str = "x-push-limit";

async fn push(
    State(relay): State<Arc<Relay>>,
    client: Client,
    Asked(asked): Asked,
    path: Path<String>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let limit = relay.instance_limit.limit();
    let start = Instant::now();
    let mut counted = metrics::Push { origin: asked, ..Default::default() };
    let mut response = deliver(&relay, client, path, headers, body, &mut counted).await;
    relay.metrics.pushed(&counted, response.status().as_u16(), start.elapsed(), now_ms());
    if response.status() == StatusCode::CREATED || response.headers().contains_key(RETRY_AFTER) {
        response.headers_mut().insert(LIMIT_HEADER, HeaderValue::from(limit));
    }
    response
}

async fn deliver(
    relay: &Arc<Relay>,
    Client(client): Client,
    Path(token): Path<String>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
    counted: &mut metrics::Push,
) -> Response {
    let too_large = format!("payload larger than {MAX_CIPHERTEXT} bytes");
    let Some(body) = within_limit(body) else {
        return error(StatusCode::PAYLOAD_TOO_LARGE, too_large);
    };
    // D'abord, avant de chercher quoi que ce soit sur l'adresse : un
    // expéditeur inconnu n'apprend rien, pas même si elle existe. 401 ne fait
    // pas oublier l'abonnement à packages/push.
    let authorization = header(&headers, AUTHORIZATION.as_str());
    // 403, jamais 404 ni 410 : le serveur coupé garde ses téléphones, lever la coupure suffit.
    if vapid::claimed_key(authorization).is_some_and(|key| relay.is_blocked(key)) {
        return error(StatusCode::FORBIDDEN, "server blocked on this relay");
    }
    let by_token = relay.instances.check(header(&headers, INSTANCE_TOKEN_HEADER));
    let known = match by_token {
        Some(name) => Some(name),
        None => match relay.known_signer(authorization).await {
            Ok(known) => known,
            Err(failure) => {
                tracing::error!("instance key not read: {failure:#}");
                return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
            }
        },
    };
    let Some(instance) = known else {
        if relay.refusal_lines.check(&client).is_ok() {
            tracing::warn!(client = %client, "instance token refused");
        }
        return error(StatusCode::UNAUTHORIZED, "instance token required");
    };

    // 404 et 410 font oublier l'abonnement à l'expéditeur : « adresse morte ».
    let registration = match relay.store.get(&token).await {
        Ok(Some(registration)) => registration,
        Ok(None) => return error(StatusCode::NOT_FOUND, "no such subscription"),
        Err(failure) => {
            tracing::error!("registration not read: {failure:#}");
            return error(StatusCode::INTERNAL_SERVER_ERROR, "internal error");
        }
    };
    let endpoint = log_id(&token);
    let device = log_id(&registration.device_token);
    let platform = registration.platform.as_str();
    counted.platform = Some(platform);

    let now_s = now_ms() / 1000;
    let checked =
        vapid::check_vapid(authorization, &registration.server_key, &relay.origins, now_s);
    if let Ok(origin) = checked {
        counted.origin = Some(origin);
    }
    if let Err(reason) = checked {
        tracing::warn!(%instance, %endpoint, %device, platform, reason, "vapid refused");
        let status = if reason.starts_with("key differs") {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::UNAUTHORIZED
        };
        return error(status, reason);
    }
    relay.sweep(now_ms());
    // Le carnet du relais ne doit jamais coûter une notification : un échec se journalise, l'envoi continue.
    match relay.store.saw_instance_key(&registration.server_key, now_ms()).await {
        Ok(true) => {
            // De quoi la couper plus tard : `RELAY_BLOCKED_KEYS` prend cette empreinte.
            tracing::info!(%instance, key = log_id(&registration.server_key), "instance key noted");
        }
        Ok(false) => {}
        Err(failure) => tracing::error!("instance key not noted: {failure:#}"),
    }
    // Dans cet ordre, et pas plus loin que le premier quota épuisé.
    let device_key = format!("{platform}:{}", registration.device_token);
    let urgent = Urgency::of(header(&headers, "urgency"));
    let within = relay
        .token_limit
        .check(&token)
        .and_then(|()| relay.device_limit.check(&device_key))
        .and_then(|()| relay.instance_limit.check(&instance, &device_key, urgent));
    if let Err(seconds) = within {
        tracing::warn!(%instance, %endpoint, %device, platform, "push rate limited");
        let mut response = error(StatusCode::TOO_MANY_REQUESTS, "rate limited");
        response.headers_mut().insert(RETRY_AFTER, HeaderValue::from(seconds));
        return response;
    }

    let ttl = header(&headers, "ttl")
        .filter(|ttl| (1..=10).contains(&ttl.len()) && ttl.bytes().all(|b| b.is_ascii_digit()));
    let Some(ttl) = ttl.and_then(|ttl| ttl.parse::<u64>().ok()) else {
        return error(StatusCode::BAD_REQUEST, "TTL header required");
    };
    let ttl_secs = ttl.min(MAX_TTL_SECS);
    let encoding = header(&headers, CONTENT_ENCODING.as_str()).map(str::to_ascii_lowercase);
    if encoding.as_deref() != Some("aes128gcm") {
        return error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Content-Encoding must be aes128gcm");
    }
    let urgency = header(&headers, "urgency").unwrap_or("normal").to_ascii_lowercase();
    if !URGENCIES.contains(&urgency.as_str()) {
        return error(StatusCode::BAD_REQUEST, "invalid Urgency");
    }
    let topic = header(&headers, "topic");
    if topic.is_some_and(|topic| !valid_topic(topic)) {
        return error(StatusCode::BAD_REQUEST, "invalid Topic");
    }

    if body.len() > MAX_CIPHERTEXT {
        return error(StatusCode::PAYLOAD_TOO_LARGE, too_large);
    }
    if body.len() < MIN_AES128GCM || body[20] != 65 {
        return error(StatusCode::BAD_REQUEST, "body is not an aes128gcm message");
    }

    let Some(sender) = relay.sender(registration.platform) else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("{platform} is not enabled on this relay"),
        );
    };
    let message = Outgoing {
        token: &registration.device_token,
        body: &body,
        urgency: &urgency,
        ttl_secs,
        topic,
        sandbox: registration.sandbox,
        bundle_id: registration.bundle_id.as_deref(),
        // Zéro et rien d'autre : un compte dirait au relais et à Apple combien de courrier attend.
        clear_badge: topic == Some(SYNC_TOPIC) && header(&headers, "x-app-badge") == Some("0"),
    };
    let outcome = send_with_backoff(&**sender, &message, &relay.backoff).await;
    let failure = match outcome.result {
        Ok(()) => {
            // Un enregistrement sans application que l'une d'elles a prise : à garder pour cet appareil.
            if let Some(found) = outcome.found.as_deref()
                && let Err(problem) = relay.store.set_bundle_id(&token, found).await
            {
                tracing::error!("bundle id not stored: {problem:#}");
            }
            counted.device = Some(metrics::fingerprint(&device_key));
            relay.deletions(registration.platform).delivered(now_ms());
            relay.unproven.store(0, Ordering::Relaxed);
            // Dans sa propre tâche : l'instance peut raccrocher, la remise a eu lieu.
            let noting = relay.clone();
            let _ = tokio::spawn(async move {
                if let Err(problem) = noting.store.delivered(&token, now_ms()).await {
                    tracing::error!("delivery not noted: {problem:#}");
                }
            })
            .await;
            return StatusCode::CREATED.into_response();
        }
        Err(failure) => failure,
    };
    if failure == SendError::Gone {
        // Jamais servie : personne ne perd rien. Déjà servie : dans la limite du garde-fou.
        let deletable = match relay.store.is_served(&token).await {
            Ok(served) => !served || relay.deletions(registration.platform).may_delete(now_ms()),
            Err(problem) => {
                tracing::error!("registration not read: {problem:#}");
                false
            }
        };
        if !deletable {
            relay.alert(registration.platform, "too many phones reported gone, no longer deleting");
            counted.result = Some("kept");
            return error(StatusCode::BAD_GATEWAY, "device refused, registration kept");
        }
        if let Err(problem) = relay.store.delete(&token).await {
            tracing::error!("registration not deleted: {problem:#}");
        }
        relay.metrics.deleted("gone", 1);
        tracing::info!(
            %instance, %endpoint, %device, platform,
            "device gone, registration deleted"
        );
        return error(StatusCode::GONE, "subscription expired");
    }
    counted.result = match failure {
        SendError::Misconfigured | SendError::Internal => Some("misconfigured"),
        SendError::Unproven => Some("kept"),
        _ => None,
    };
    match failure {
        SendError::Misconfigured => relay.alert(
            registration.platform,
            "wrong app id or Firebase project, nothing is deleted: check the settings",
        ),
        SendError::Internal => {
            relay
                .alert(registration.platform, "the provider refuses the credentials of this relay");
        }
        // Une fois, c'est un téléphone désinstallé ; plusieurs de suite, c'est nous.
        SendError::Unproven
            if relay.unproven.fetch_add(1, Ordering::Relaxed) + 1 >= UNPROVEN_ALERT =>
        {
            let what = "phones reported gone and none reached yet: check the settings";
            relay.alert(registration.platform, what);
        }
        _ => {}
    }
    let attempts = outcome.attempts;
    tracing::error!(
        %instance, %endpoint, %device, platform, ?failure, attempts,
        "provider refused"
    );
    if let SendError::Unavailable { throttled: true, retry_after } = failure {
        let mut response = error(StatusCode::TOO_MANY_REQUESTS, "push provider throttled");
        let seconds = retry_after.unwrap_or(60);
        response.headers_mut().insert(RETRY_AFTER, HeaderValue::from(seconds));
        return response;
    }
    error(StatusCode::BAD_GATEWAY, "push provider failed")
}
