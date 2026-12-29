//! Remise des messages à Firebase Cloud Messaging (API HTTP v1).
//!
//! Le message Web Push reste chiffré de bout en bout : le relais le transmet
//! tel quel, en base64url, dans un message « data » que seule l'application sait
//! déchiffrer (RFC 8291, avec la clé du téléphone). FCM ne voit qu'un blob.
//!
//! L'authentification passe par un compte de service Google : une assertion
//! RS256 signée avec sa clé privée est échangée contre un jeton d'accès OAuth2
//! d'une heure, gardé en mémoire jusqu'à son expiration.

use std::net::IpAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;

/// Durée de conservation maximale acceptée par FCM (28 jours).
pub const FCM_TTL_MAX_SECS: u64 = 28 * 86_400;
/// Adresse de l'API FCM ; `FCM_URL` la remplace dans les tests.
pub const DEFAULT_BASE_URL: &str = "https://fcm.googleapis.com";

const SCOPE: &str = "https://www.googleapis.com/auth/firebase.messaging";
const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
const ASSERTION_LIFETIME_SECS: u64 = 3600;
/// Un jeton d'accès est renouvelé un peu avant son expiration annoncée.
const TOKEN_MARGIN: Duration = Duration::from_secs(120);
const SEND_TIMEOUT: Duration = Duration::from_secs(15);

/// Un message à remettre.
#[derive(Debug, Clone, Copy)]
pub struct Outgoing<'a> {
    /// Jeton du téléphone (FCM ou APNs).
    pub token: &'a str,
    /// Corps Web Push chiffré (`aes128gcm`), tel que reçu.
    pub body: &'a [u8],
    /// Urgence Web Push (`very-low`, `low`, `normal`, `high`).
    pub urgency: &'a str,
    /// Durée de conservation, en secondes.
    pub ttl_secs: u64,
    /// En-tête Web Push `Topic` : clé de regroupement (`collapse_key` FCM,
    /// `apns-collapse-id`).
    pub topic: Option<&'a str>,
    /// APNs : passerelle de développement pour cet enregistrement.
    pub sandbox: bool,
    /// APNs : l'application (`apns-topic`) que l'enregistrement a nommée ; `None` pour un
    /// enregistrement qui n'en nomme aucune (l'application par défaut, puis les autres, une fois chacune).
    pub bundle_id: Option<&'a str>,
    /// APNs : plus rien à lire, la pastille de l'icône passe à zéro (`X-App-Badge: 0`).
    pub clear_badge: bool,
}

/// Échec d'une remise, déjà traduit en ce que le relais répond au serveur.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendError {
    /// Jeton mort ou inconnu : 410, le serveur oublie l'abonnement.
    Gone,
    /// Service saturé ou indisponible : 502, réessayer plus tard.
    /// `retry_after` : le `Retry-After` du service, en secondes, s'il en a
    /// donné un ; `throttled` : le service a signalé un quota (429).
    Unavailable { retry_after: Option<u64>, throttled: bool },
    /// Message refusé pour une autre raison que le jeton : 502.
    Rejected,
    /// Le relais n'a pas pu s'authentifier auprès du service : 502.
    Internal,
    /// Le service refuse notre projet ou notre application : 502 et alerte. Le
    /// téléphone n'y est pour rien, son inscription reste.
    Misconfigured,
    /// Le service dit le jeton mort, mais il n'a encore rien pris avec ces
    /// identifiants depuis le démarrage : pas cru, 502, l'inscription reste.
    Unproven,
}

impl SendError {
    /// Panne passagère sans délai annoncé (réseau, 5xx sans `Retry-After`).
    pub const fn unavailable() -> Self {
        Self::Unavailable { retry_after: None, throttled: false }
    }
}

/// Ce qui remet un message ; un faux le remplace dans les tests.
#[async_trait]
pub trait PushSender: Send + Sync {
    async fn send(&self, message: &Outgoing<'_>) -> Result<(), SendError>;

    /// Comme `send`, et dit l'application qui a pris un message d'un enregistrement qui n'en nommait aucune
    /// (APNs servant plusieurs applications) : à garder pour cet appareil.
    async fn send_found(&self, message: &Outgoing<'_>) -> Result<Option<String>, SendError> {
        self.send(message).await.map(|()| None)
    }
}

/// Corps de la requête `messages:send` : `data = {p: base64url}`, priorité
/// `high` pour les urgences `normal` et `high`.
pub fn message_body(message: &Outgoing<'_>) -> Value {
    let ttl = format!("{}s", message.ttl_secs.min(FCM_TTL_MAX_SECS));
    let high = matches!(message.urgency, "normal" | "high");
    let data = json!({ "p": URL_SAFE_NO_PAD.encode(message.body) });
    let mut android = json!({ "priority": if high { "high" } else { "normal" }, "ttl": ttl });
    if let Some(topic) = message.topic {
        android["collapse_key"] = Value::from(topic);
    }
    json!({ "message": { "token": message.token, "data": data, "android": android } })
}

/// Traduit une réponse d'erreur de FCM.
///
/// Un jeton désinscrit (`UNREGISTERED`) ou invalide (`INVALID_ARGUMENT` portant
/// sur `message.token`) ne servira plus jamais : `Gone`. Un jeton d'un autre
/// projet (`SENDER_ID_MISMATCH`) et un 404 qui ne parle pas du jeton (projet
/// inconnu) accusent nos réglages, pas le téléphone : `Misconfigured`. Quota
/// (429) et pannes (5xx) sont passagers. Le reste est un refus du message.
pub fn classify(status: u16, body: &str, retry_after: Option<&str>) -> SendError {
    let error = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| value.get("error").cloned())
        .unwrap_or(Value::Null);
    let details = error.get("details").and_then(Value::as_array).cloned().unwrap_or_default();
    let fcm_code = details.iter().find_map(|d| d.get("errorCode").and_then(Value::as_str));
    let token_field = details.iter().any(violates_token);
    let message = error.get("message").and_then(Value::as_str).unwrap_or_default();
    let delay = retry_after.and_then(|value| value.trim().parse::<u64>().ok());
    let throttled = status == 429 || fcm_code == Some("QUOTA_EXCEEDED");
    let unavailable = SendError::Unavailable { retry_after: delay, throttled };

    match (status, fcm_code) {
        (_, Some("UNREGISTERED")) => SendError::Gone,
        (_, Some("SENDER_ID_MISMATCH")) | (404, _) => SendError::Misconfigured,
        (400, _) if token_field || message.contains("registration token") => SendError::Gone,
        (429 | 500..=599, _) => unavailable,
        (_, Some("QUOTA_EXCEEDED" | "UNAVAILABLE" | "INTERNAL")) => unavailable,
        (401 | 403, _) | (_, Some("THIRD_PARTY_AUTH_ERROR")) => SendError::Internal,
        _ => SendError::Rejected,
    }
}

/// Vrai si un détail `google.rpc.BadRequest` désigne le jeton du message.
fn violates_token(detail: &Value) -> bool {
    let Some(violations) = detail.get("fieldViolations").and_then(Value::as_array) else {
        return false;
    };
    let mut fields = violations.iter().filter_map(|v| v.get("field").and_then(Value::as_str));
    fields.any(|field| field.contains("token"))
}

/// Vrai pour une adresse `https://`, ou `http://` vers la machine elle-même
/// (les faux services des tests) : une assertion signée ou un jeton d'accès
/// ne circule jamais en clair sur le réseau.
pub fn secure_or_loopback(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    match parsed.scheme() {
        "https" => true,
        "http" => {
            let host = host.trim_start_matches('[').trim_end_matches(']');
            host.eq_ignore_ascii_case("localhost")
                || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
        }
        _ => false,
    }
}

/// Compte de service Google, tel que téléchargé depuis la console Firebase.
#[derive(Deserialize)]
struct ServiceAccount {
    project_id: String,
    client_email: String,
    private_key: String,
    #[serde(default)]
    private_key_id: Option<String>,
    #[serde(default)]
    token_uri: Option<String>,
}

struct AccessToken {
    value: String,
    expires_at: Instant,
}

/// Client FCM réel.
pub struct FcmHttp {
    http: reqwest::Client,
    project_id: String,
    client_email: String,
    key_id: Option<String>,
    key: EncodingKey,
    token_uri: String,
    send_url: String,
    token: Mutex<Option<AccessToken>>,
    /// FCM a pris un message pour ce projet : ses « disparu » sont croyables.
    proven: AtomicBool,
}

impl std::fmt::Debug for FcmHttp {
    // Ni la clé privée ni le jeton d'accès.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FcmHttp")
            .field("project_id", &self.project_id)
            .field("client_email", &self.client_email)
            .finish_non_exhaustive()
    }
}

impl FcmHttp {
    /// Lit le compte de service (`FCM_SERVICE_ACCOUNT_FILE`). `base_url`
    /// remplace `https://fcm.googleapis.com` (tests).
    pub fn from_file(http: reqwest::Client, path: &Path, base_url: Option<&str>) -> Result<Self> {
        let raw = std::fs::read(path)
            .with_context(|| format!("reading the FCM service account {}", path.display()))?;
        Self::from_json(http, &raw, base_url)
    }

    fn from_json(http: reqwest::Client, raw: &[u8], base_url: Option<&str>) -> Result<Self> {
        let account: ServiceAccount =
            serde_json::from_slice(raw).context("the FCM service account is not valid JSON")?;
        if account.project_id.is_empty() || account.client_email.is_empty() {
            bail!("the FCM service account has no project_id or client_email");
        }
        let key = EncodingKey::from_rsa_pem(account.private_key.as_bytes())
            .context("the FCM service account private key is not a valid RSA PEM key")?;
        let token_uri = account.token_uri.unwrap_or_else(|| DEFAULT_TOKEN_URI.to_string());
        if !secure_or_loopback(&token_uri) {
            bail!("the FCM service account token_uri must be an https:// URL");
        }
        let base = base_url.unwrap_or(DEFAULT_BASE_URL).trim_end_matches('/');
        if !secure_or_loopback(base) {
            bail!("the FCM base URL must be an https:// URL");
        }
        let send_url = format!("{base}/v1/projects/{}/messages:send", account.project_id);
        Ok(Self {
            http,
            project_id: account.project_id,
            client_email: account.client_email,
            key_id: account.private_key_id,
            key,
            token_uri,
            send_url,
            token: Mutex::new(None),
            proven: AtomicBool::new(false),
        })
    }

    /// Jeton d'accès en cache, renouvelé s'il expire bientôt.
    async fn access_token(&self) -> Result<String, SendError> {
        let mut cached = self.token.lock().await;
        if let Some(token) = cached.as_ref()
            && token.expires_at > Instant::now() + TOKEN_MARGIN
        {
            return Ok(token.value.clone());
        }
        let fresh = self.fetch_token().await.map_err(|error| {
            tracing::error!("cannot obtain an FCM access token: {error:#}");
            SendError::Internal
        })?;
        let value = fresh.value.clone();
        *cached = Some(fresh);
        Ok(value)
    }

    async fn forget_token(&self) {
        *self.token.lock().await = None;
    }

    async fn fetch_token(&self) -> Result<AccessToken> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .context("system clock before 1970")?
            .as_secs();
        let claims = json!({
            "iss": self.client_email,
            "scope": SCOPE,
            "aud": self.token_uri,
            "iat": now,
            "exp": now + ASSERTION_LIFETIME_SECS,
        });
        let mut header = Header::new(Algorithm::RS256);
        header.kid = self.key_id.clone();
        let assertion =
            jsonwebtoken::encode(&header, &claims, &self.key).context("signing the assertion")?;

        let response = self
            .http
            .post(&self.token_uri)
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
                ("assertion", assertion.as_str()),
            ])
            .timeout(SEND_TIMEOUT)
            .send()
            .await
            .map_err(|error| anyhow!("token endpoint unreachable: {}", error.without_url()))?;
        let status = response.status();
        if !status.is_success() {
            // Le corps d'erreur de Google ne contient pas de secret, mais il
            // n'apporte rien de plus que le statut dans un journal.
            bail!("token endpoint answered {status}");
        }
        #[derive(Deserialize)]
        struct TokenResponse {
            access_token: String,
            #[serde(default)]
            expires_in: Option<u64>,
        }
        let body: TokenResponse = response.json().await.context("reading the token response")?;
        let lifetime = Duration::from_secs(body.expires_in.unwrap_or(3600));
        Ok(AccessToken { value: body.access_token, expires_at: Instant::now() + lifetime })
    }

    async fn post(&self, access_token: &str, body: &Value) -> Result<(), (u16, SendError)> {
        let response = self
            .http
            .post(&self.send_url)
            .bearer_auth(access_token)
            .json(body)
            .timeout(SEND_TIMEOUT)
            .send()
            .await
            .map_err(|error| {
                tracing::warn!("FCM unreachable: {}", error.without_url());
                (0, SendError::unavailable())
            })?;
        let status = response.status().as_u16();
        if response.status().is_success() {
            return Ok(());
        }
        let retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let detail = response.text().await.unwrap_or_default();
        Err((status, classify(status, &detail, retry_after.as_deref())))
    }
}

impl FcmHttp {
    async fn deliver(&self, message: &Outgoing<'_>) -> Result<(), SendError> {
        let body = message_body(message);
        let token = self.access_token().await?;
        match self.post(&token, &body).await {
            Ok(()) => Ok(()),
            // Jeton d'accès révoqué avant son terme : un seul nouvel essai.
            Err((401, _)) => {
                self.forget_token().await;
                let token = self.access_token().await?;
                self.post(&token, &body).await.map_err(|(status, error)| {
                    tracing::warn!(status, ?error, "FCM refused the message after a token refresh");
                    error
                })
            }
            Err((status, error)) => {
                // Le statut et la classe d'erreur seulement : ni jeton ni corps.
                tracing::warn!(status, ?error, "FCM refused the message");
                Err(error)
            }
        }
    }
}

#[async_trait]
impl PushSender for FcmHttp {
    async fn send(&self, message: &Outgoing<'_>) -> Result<(), SendError> {
        match self.deliver(message).await {
            Ok(()) => {
                self.proven.store(true, Ordering::Relaxed);
                Ok(())
            }
            Err(SendError::Gone) if !self.proven.load(Ordering::Relaxed) => {
                Err(SendError::Unproven)
            }
            Err(error) => Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fcm_error(status: &str, code: Option<&str>, field: Option<&str>) -> String {
        let mut details = Vec::new();
        if let Some(code) = code {
            details.push(json!({
                "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                "errorCode": code,
            }));
        }
        if let Some(field) = field {
            details.push(json!({
                "@type": "type.googleapis.com/google.rpc.BadRequest",
                "fieldViolations": [{ "field": field, "description": "Invalid value" }],
            }));
        }
        let error = json!({ "code": 400, "message": "x", "status": status, "details": details });
        json!({ "error": error }).to_string()
    }

    #[test]
    fn un_jeton_mort_donne_410() {
        let unregistered = fcm_error("NOT_FOUND", Some("UNREGISTERED"), None);
        assert_eq!(classify(404, &unregistered, None), SendError::Gone);
        let invalid = fcm_error("INVALID_ARGUMENT", None, Some("message.token"));
        assert_eq!(classify(400, &invalid, None), SendError::Gone);
    }

    #[test]
    fn un_mauvais_projet_n_accuse_jamais_le_telephone() {
        let mismatch = fcm_error("PERMISSION_DENIED", Some("SENDER_ID_MISMATCH"), None);
        assert_eq!(classify(403, &mismatch, None), SendError::Misconfigured);
        let no_project = fcm_error("NOT_FOUND", None, None);
        assert_eq!(classify(404, &no_project, None), SendError::Misconfigured);
        assert_eq!(classify(404, "<html>", None), SendError::Misconfigured);
    }

    #[test]
    fn un_argument_invalide_hors_jeton_est_un_refus() {
        let other = fcm_error("INVALID_ARGUMENT", Some("INVALID_ARGUMENT"), Some("message.data"));
        assert_eq!(classify(400, &other, None), SendError::Rejected);
        assert_eq!(classify(400, "not json", None), SendError::Rejected);
    }

    #[test]
    fn quota_et_pannes_donnent_un_delai() {
        let quota = fcm_error("RESOURCE_EXHAUSTED", Some("QUOTA_EXCEEDED"), None);
        let throttled = SendError::Unavailable { retry_after: Some(30), throttled: true };
        assert_eq!(classify(429, &quota, Some("30")), throttled);
        assert_eq!(classify(503, "", None), SendError::unavailable());
        // Une date HTTP n'est pas lue : délai par défaut.
        let date = Some("Wed, 21 Oct 2026 07:28:00 GMT");
        assert_eq!(classify(500, "", date), SendError::unavailable());
        let long = classify(503, "", Some("99999"));
        assert_eq!(long, SendError::Unavailable { retry_after: Some(99_999), throttled: false });
    }

    #[test]
    fn nos_identifiants_refuses_sont_une_erreur_interne() {
        assert_eq!(classify(401, "", None), SendError::Internal);
        let third = fcm_error("UNAUTHENTICATED", Some("THIRD_PARTY_AUTH_ERROR"), None);
        assert_eq!(classify(401, &third, None), SendError::Internal);
    }

    fn outgoing<'a>(body: &'a [u8], urgency: &'a str, ttl_secs: u64) -> Outgoing<'a> {
        Outgoing {
            token: "tok",
            body,
            urgency,
            ttl_secs,
            topic: None,
            sandbox: false,
            bundle_id: None,
            clear_badge: false,
        }
    }

    #[test]
    fn le_message_porte_p_en_base64url_et_la_cle_de_regroupement() {
        let body = [0xfb, 0xff, 0x01];
        let message = Outgoing { topic: Some("inbox"), ..outgoing(&body, "high", 120) };
        assert_eq!(
            message_body(&message),
            json!({ "message": {
                "token": "tok",
                "data": { "p": "-_8B" },
                "android": { "priority": "high", "ttl": "120s", "collapse_key": "inbox" },
            }})
        );
        let low = message_body(&outgoing(&body, "low", 0));
        assert_eq!(low["message"]["android"], json!({ "priority": "normal", "ttl": "0s" }));
        let normal = message_body(&outgoing(&body, "normal", 0));
        assert_eq!(normal["message"]["android"]["priority"], "high");
    }

    #[test]
    fn les_adresses_en_clair_ne_visent_que_la_machine() {
        assert!(secure_or_loopback("https://oauth2.googleapis.com/token"));
        assert!(secure_or_loopback("http://127.0.0.1:4000/token"));
        assert!(secure_or_loopback("http://localhost:4000"));
        assert!(secure_or_loopback("http://[::1]:4000"));
        assert!(!secure_or_loopback("http://oauth2.googleapis.com/token"));
        assert!(!secure_or_loopback("http://10.0.0.1/token"));
        assert!(!secure_or_loopback("ftp://localhost/"));
        assert!(!secure_or_loopback("not a url"));
    }

    #[test]
    fn un_compte_de_service_invalide_est_refuse() {
        let http = reqwest::Client::new();
        assert!(FcmHttp::from_json(http.clone(), b"{}", None).is_err());
        let bad_key = json!({
            "project_id": "p", "client_email": "a@p.iam.gserviceaccount.com",
            "private_key": "not a key",
        });
        assert!(FcmHttp::from_json(http, bad_key.to_string().as_bytes(), None).is_err());
    }

    /// Un client pour un faux FCM, son jeton d'accès déjà obtenu.
    async fn client(answers: &[(u16, &str)]) -> FcmHttp {
        let access = AccessToken {
            value: "t".into(),
            expires_at: Instant::now() + Duration::from_secs(3600),
        };
        FcmHttp {
            http: reqwest::Client::new(),
            project_id: "p".into(),
            client_email: "a@example.org".into(),
            key_id: None,
            key: EncodingKey::from_secret(b"unused"),
            token_uri: "http://127.0.0.1:9/token".into(),
            send_url: crate::testing::fake_provider(answers).await,
            token: Mutex::new(Some(access)),
            proven: AtomicBool::new(false),
        }
    }

    #[tokio::test]
    async fn un_disparu_n_est_cru_qu_apres_une_remise() {
        let gone = fcm_error("NOT_FOUND", Some("UNREGISTERED"), None);
        let fcm = client(&[(404, &gone), (200, "{}"), (404, &gone)]).await;
        let message = outgoing(&[1], "high", 60);
        assert_eq!(fcm.send(&message).await, Err(SendError::Unproven));
        assert_eq!(fcm.send(&message).await, Ok(()));
        assert_eq!(fcm.send(&message).await, Err(SendError::Gone));
    }
}
