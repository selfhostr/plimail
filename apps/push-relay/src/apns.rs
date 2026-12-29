//! Remise des messages à Apple Push Notification service (APNs, HTTP/2).
//!
//! Comme pour FCM, le message Web Push reste chiffré de bout en bout : le relais
//! le glisse tel quel dans la charge utile, sous la clé `p` (base64url).
//! Le texte visible est générique ; une Notification Service
//! Extension de l'application (`mutable-content`) déchiffre le corps
//! (`aes128gcm`, RFC 8291, avec la clé du téléphone) et remplace ce texte.
//!
//! L'authentification est celle par jeton : un JWT ES256 signé avec la clé
//! `.p8` du compte développeur (identifiant de clé et d'équipe), gardé en cache
//! une quarantaine de minutes (Apple refuse un jeton de plus d'une heure, et
//! un renouvellement plus d'une fois par vingt minutes).

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::fcm::{Outgoing, PushSender, SendError, secure_or_loopback};

/// Taille maximale de la charge utile d'une notification APNs.
pub const APNS_PAYLOAD_MAX: usize = 4096;
pub const HOST_PRODUCTION: &str = "https://api.push.apple.com";
pub const HOST_SANDBOX: &str = "https://api.sandbox.push.apple.com";
/// Durée de vie du jeton d'authentification en cache (comme Plimail : 40 min).
const TOKEN_LIFETIME: Duration = Duration::from_secs(40 * 60);
const SEND_TIMEOUT: Duration = Duration::from_secs(15);
/// Titre affiché par une notification Plimail si l'extension échoue.
const TITLE: &str = "New mail";

/// Réglages APNs d'une application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApnsSettings {
    /// Clé privée `.p8` (`APNS_KEY_FILE`).
    pub key_path: std::path::PathBuf,
    /// Identifiant de la clé (10 caractères).
    pub key_id: String,
    /// Identifiant d'équipe (10 caractères).
    pub team_id: String,
    /// Identifiant de l'application (`APNS_BUNDLE_ID`).
    pub topic: String,
    /// Autres identifiants d'application servis (`APNS_OTHER_BUNDLE_IDS`),
    /// pendant le passage d'une application à un nouvel identifiant. Vide : le relais ne sert que `topic`.
    pub other_topics: Vec<String>,
    /// Remplace `https://api.push.apple.com` (`APNS_URL`, tests).
    pub production_url: Option<String>,
    /// Remplace `https://api.sandbox.push.apple.com` (`APNS_SANDBOX_URL`, tests).
    pub sandbox_url: Option<String>,
}

/// Revendications du jeton d'authentification : l'équipe et l'heure d'émission.
pub fn claims(team_id: &str, issued_at: u64) -> Value {
    json!({ "iss": team_id, "iat": issued_at })
}

/// Charge utile envoyée à APNs. Les routes bornent le corps à 3000 octets, ce qui tient dans 4 Ko.
pub fn payload(body: &[u8]) -> Value {
    json!({
        "aps": { "alert": { "title": TITLE }, "mutable-content": 1 },
        "p": URL_SAFE_NO_PAD.encode(body),
    })
}

/// Valeur de `Topic` qui marque une poussée silencieuse « quelque chose a
/// changé » (courrier lu, déplacé ou supprimé ailleurs) : APNs la reçoit en `background`, priorité 5.
pub const SYNC_TOPIC: &str = "sync";

/// Vrai pour une poussée silencieuse. Celle qui met la pastille à zéro n'en est pas une.
pub fn is_background(message: &Outgoing<'_>) -> bool {
    message.topic == Some(SYNC_TOPIC) && !message.clear_badge
}

/// Poussée silencieuse : pas d'alerte, iOS réveille l'application.
pub fn background_payload(body: &[u8]) -> Value {
    json!({ "aps": { "content-available": 1 }, "p": URL_SAFE_NO_PAD.encode(body) })
}

/// Pastille à zéro, sans texte ni son. iOS l'applique lui-même, application fermée ou batterie faible comprises, et
/// Apple ne rationne pas ce type (`alert`) comme les poussées d'arrière-plan (deux ou trois par heure).
/// `content-available` réveille en plus l'application quand iOS le veut bien : elle retire ses notifications lues.
pub fn clear_badge_payload(body: &[u8]) -> Value {
    json!({ "aps": { "badge": 0, "content-available": 1 }, "p": URL_SAFE_NO_PAD.encode(body) })
}

/// Priorité APNs : 10 remet tout de suite, 5 tient compte de la batterie.
pub fn priority(urgency: &str) -> &'static str {
    if matches!(urgency, "very-low" | "low") { "5" } else { "10" }
}

/// `apns-expiration` : une date absolue ; un TTL de 0 donne « 0 », qui veut
/// dire « maintenant ou jamais », ce que demande `TTL: 0`.
pub fn expiration(now_secs: u64, ttl_secs: u64) -> String {
    if ttl_secs == 0 { "0".to_string() } else { (now_secs + ttl_secs).to_string() }
}

/// Traduit une réponse d'erreur d'APNs (`{"reason": "..."}`).
///
/// Jeton d'appareil inconnu (`BadDeviceToken`) ou éteint (`Unregistered`,
/// `ExpiredToken`) : il ne servira plus, `Gone`. Jeton d'une autre application
/// (`DeviceTokenNotForTopic`) ou identifiant d'application refusé : ce sont nos
/// réglages, `Misconfigured`. Quota (429) et pannes (5xx) sont passagers. Un
/// jeton d'authentification refusé (`403`) est un problème du relais.
pub fn classify(status: u16, body: &str, retry_after: Option<&str>) -> SendError {
    let reason = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| value.get("reason").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let delay = retry_after.and_then(|value| value.trim().parse::<u64>().ok());
    let throttled = status == 429 || reason == "TooManyRequests";
    let unavailable = SendError::Unavailable { retry_after: delay, throttled };
    match (status, reason.as_str()) {
        (400 | 410, "BadDeviceToken" | "Unregistered" | "ExpiredToken") => SendError::Gone,
        (
            _,
            "DeviceTokenNotForTopic"
            | "BadTopic"
            | "MissingTopic"
            | "TopicDisallowed"
            | "BadCertificateEnvironment"
            | "BadEnvironmentKeyInToken",
        ) => SendError::Misconfigured,
        (403, _)
        | (_, "InvalidProviderToken" | "ExpiredProviderToken" | "MissingProviderToken") => {
            SendError::Internal
        }
        (429 | 500..=599, _) | (_, "TooManyRequests" | "ServiceUnavailable" | "Shutdown") => {
            unavailable
        }
        _ => SendError::Rejected,
    }
}

struct AuthToken {
    value: String,
    issued: Instant,
}

/// Client APNs réel, pour une application.
pub struct ApnsHttp {
    http: reqwest::Client,
    /// Client HTTP/2 en clair (« prior knowledge ») pour une passerelle
    /// `http://` : les faux APNs des tests. Jamais utilisé avec Apple.
    h2c: Option<reqwest::Client>,
    production: String,
    sandbox: String,
    topic: String,
    other_topics: Vec<String>,
    team_id: String,
    key_id: String,
    key: EncodingKey,
    token: Mutex<Option<AuthToken>>,
    /// (bac à sable, application) dont Apple a pris un message : ses
    /// « disparu » y sont croyables.
    proven: std::sync::Mutex<HashSet<(bool, String)>>,
}

impl std::fmt::Debug for ApnsHttp {
    // Ni la clé privée ni le jeton d'authentification.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ApnsHttp")
            .field("production", &self.production)
            .field("sandbox", &self.sandbox)
            .field("topic", &self.topic)
            .field("other_topics", &self.other_topics)
            .field("team_id", &self.team_id)
            .field("key_id", &self.key_id)
            .finish_non_exhaustive()
    }
}

impl ApnsHttp {
    /// Lit la clé `.p8`.
    pub fn from_settings(http: reqwest::Client, settings: &ApnsSettings) -> Result<Self> {
        let raw = std::fs::read(&settings.key_path).with_context(|| {
            format!("reading the APNs key {}", display_path(&settings.key_path))
        })?;
        Self::new(http, settings, &raw)
    }

    fn new(http: reqwest::Client, settings: &ApnsSettings, pem: &[u8]) -> Result<Self> {
        if settings.key_id.is_empty() || settings.team_id.is_empty() || settings.topic.is_empty() {
            bail!("APNs needs a key id, a team id and a topic");
        }
        let key = EncodingKey::from_ec_pem(pem)
            .context("the APNs key is not a valid EC private key in PEM (.p8)")?;
        let production =
            settings.production_url.as_deref().unwrap_or(HOST_PRODUCTION).trim_end_matches('/');
        let sandbox = settings.sandbox_url.as_deref().unwrap_or(HOST_SANDBOX).trim_end_matches('/');
        for base in [production, sandbox] {
            if !secure_or_loopback(base) {
                bail!("the APNs gateway {base:?} must be an https:// URL");
            }
        }
        let cleartext = [production, sandbox].iter().any(|base| base.starts_with("http://"));
        let h2c = if cleartext {
            let client = reqwest::Client::builder()
                .http2_prior_knowledge()
                .connect_timeout(Duration::from_secs(10))
                .build()
                .context("building the cleartext HTTP/2 client")?;
            Some(client)
        } else {
            None
        };
        Ok(Self {
            http,
            h2c,
            production: production.to_string(),
            sandbox: sandbox.to_string(),
            topic: settings.topic.clone(),
            other_topics: settings.other_topics.clone(),
            team_id: settings.team_id.clone(),
            key_id: settings.key_id.clone(),
            key,
            token: Mutex::new(None),
            proven: std::sync::Mutex::default(),
        })
    }

    /// Passerelle d'un message : celle de l'enregistrement.
    fn base(&self, message: &Outgoing<'_>) -> &str {
        if message.sandbox { &self.sandbox } else { &self.production }
    }

    fn client_for(&self, base: &str) -> &reqwest::Client {
        match &self.h2c {
            Some(h2c) if base.starts_with("http://") => h2c,
            _ => &self.http,
        }
    }

    /// Jeton d'authentification en cache, renouvelé après 40 minutes.
    async fn auth_token(&self) -> Result<String, SendError> {
        let mut cached = self.token.lock().await;
        if let Some(token) = cached.as_ref()
            && token.issued.elapsed() < TOKEN_LIFETIME
        {
            return Ok(token.value.clone());
        }
        let value = self.sign().map_err(|error| {
            tracing::error!("cannot sign the APNs token: {error:#}");
            SendError::Internal
        })?;
        *cached = Some(AuthToken { value: value.clone(), issued: Instant::now() });
        Ok(value)
    }

    async fn forget_token(&self) {
        *self.token.lock().await = None;
    }

    fn sign(&self) -> Result<String> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .context("system clock before 1970")?
            .as_secs();
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some(self.key_id.clone());
        jsonwebtoken::encode(&header, &claims(&self.team_id, now), &self.key)
            .context("signing the APNs token")
    }

    async fn post(
        &self,
        auth: &str,
        message: &Outgoing<'_>,
        body: &Value,
        topic: &str,
    ) -> Result<(), (u16, SendError, String)> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .unwrap_or_default();
        let base = self.base(message);
        let background = is_background(message);
        let mut request = self
            .client_for(base)
            .post(format!("{base}/3/device/{}", message.token))
            .bearer_auth(auth)
            .header("apns-topic", topic)
            .header("apns-push-type", if background { "background" } else { "alert" })
            .header("apns-priority", if background { "5" } else { priority(message.urgency) })
            .header("apns-expiration", expiration(now, message.ttl_secs));
        if let Some(topic) = message.topic {
            request = request.header("apns-collapse-id", topic);
        }
        let response = request.json(body).timeout(SEND_TIMEOUT).send().await.map_err(|error| {
            tracing::warn!("APNs unreachable: {}", error.without_url());
            (0, SendError::unavailable(), String::new())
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
        // Un jeton d'authentification expiré se renouvelle, il ne dit rien du téléphone.
        if status == 403 && detail.contains("ExpiredProviderToken") {
            let error = SendError::Unavailable { retry_after: Some(1), throttled: false };
            return Err((status, error, String::new()));
        }
        Err((status, classify(status, &detail, retry_after.as_deref()), reason_of(&detail)))
    }
}

fn display_path(path: &Path) -> String {
    path.display().to_string()
}

/// Le mot de `{"reason": "..."}` d'APNs, vide s'il n'y en a pas.
fn reason_of(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| value.get("reason").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default()
}

/// Apple dit que le jeton n'est pas celui de cette application : à essayer sous une autre.
fn wrong_app(reason: &str) -> bool {
    matches!(reason, "DeviceTokenNotForTopic" | "BadDeviceToken")
}

impl ApnsHttp {
    fn proven(&self) -> std::sync::MutexGuard<'_, HashSet<(bool, String)>> {
        self.proven.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Un envoi sous un `apns-topic`. Un jeton mort n'est cru que d'une
    /// passerelle qui a déjà pris un message : `BadDeviceToken` parle de la
    /// passerelle, les autres motifs de l'application.
    async fn attempt(
        &self,
        message: &Outgoing<'_>,
        body: &Value,
        topic: &str,
    ) -> Result<(), (SendError, String)> {
        let result = self.deliver(message, body, topic).await;
        match &result {
            Ok(()) => {
                let here = (message.sandbox, topic.to_string());
                let mut proven = self.proven();
                if !proven.contains(&here) {
                    proven.insert(here);
                }
            }
            Err((SendError::Gone, reason)) => {
                let any_app = reason == "BadDeviceToken";
                let trusted = self.proven().iter().any(|(sandbox, known)| {
                    *sandbox == message.sandbox && (any_app || known == topic)
                });
                if !trusted {
                    return Err((SendError::Unproven, reason.clone()));
                }
            }
            Err(_) => {}
        }
        result
    }

    /// Un envoi sous un `apns-topic`, avec son nouvel essai si le jeton d'authentification a expiré.
    async fn deliver(
        &self,
        message: &Outgoing<'_>,
        body: &Value,
        topic: &str,
    ) -> Result<(), (SendError, String)> {
        let auth = self.auth_token().await.map_err(|error| (error, String::new()))?;
        match self.post(&auth, message, body, topic).await {
            Ok(()) => Ok(()),
            // Jeton d'authentification expiré avant notre horloge : un seul nouvel essai.
            Err((403, SendError::Unavailable { .. }, _)) => {
                self.forget_token().await;
                let auth = self.auth_token().await.map_err(|error| (error, String::new()))?;
                self.post(&auth, message, body, topic).await.map_err(|(status, error, reason)| {
                    tracing::warn!(status, ?error, "APNs refused the message after a refresh");
                    (error, reason)
                })
            }
            Err((status, error, reason)) => {
                // Le statut et la classe d'erreur seulement : ni jeton ni corps.
                tracing::warn!(status, ?error, "APNs refused the message");
                Err((error, reason))
            }
        }
    }
}

#[async_trait]
impl PushSender for ApnsHttp {
    async fn send(&self, message: &Outgoing<'_>) -> Result<(), SendError> {
        self.send_found(message).await.map(|_| ())
    }

    /// L'application qu'un enregistrement nomme reçoit seule son message. Un enregistrement sans nom va à
    /// l'application par défaut ; si Apple dit que le jeton n'est pas la sienne (`DeviceTokenNotForTopic`,
    /// `BadDeviceToken`) et que d'autres applications sont servies, chacune est essayée une fois, et celle qui le
    /// prend est rendue pour être gardée. L'appareil n'est perdu que si toutes disent `BadDeviceToken`.
    async fn send_found(&self, message: &Outgoing<'_>) -> Result<Option<String>, SendError> {
        let body = if message.clear_badge {
            clear_badge_payload(message.body)
        } else if is_background(message) {
            background_payload(message.body)
        } else {
            payload(message.body)
        };
        // Une application nommée mais inconnue du relais est traitée comme sans nom : jamais envoyée au hasard.
        let named = message.bundle_id.filter(|id| {
            *id == self.topic || self.other_topics.iter().any(|other| other.as_str() == *id)
        });
        let topic = named.unwrap_or(&self.topic);
        let first = self.attempt(message, &body, topic).await;
        let (error, reason) = match first {
            Ok(()) => return Ok(None),
            Err(failure) => failure,
        };
        // Un seul identifiant servi : la réponse d'Apple suffit.
        if self.other_topics.is_empty() {
            return Err(error);
        }
        if named.is_some() || !wrong_app(&reason) {
            return Err(error);
        }
        // Disparu seulement si toutes les applications disent `BadDeviceToken` : la première a dit s'il faut le croire.
        let mut worst = error;
        for other in &self.other_topics {
            match self.attempt(message, &body, other).await {
                Ok(()) => return Ok(Some(other.clone())),
                Err((error, reason)) if wrong_app(&reason) => {
                    if reason != "BadDeviceToken" {
                        worst = error;
                    }
                }
                Err((error, _)) => return Err(error),
            }
        }
        Err(worst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn les_revendications_sont_l_equipe_et_l_heure() {
        let claims = claims("TEAM123456", 1_800_000_000);
        assert_eq!(claims, json!({ "iss": "TEAM123456", "iat": 1_800_000_000u64 }));
    }

    #[test]
    fn la_charge_porte_p_en_base64url() {
        let value = payload(&[0xfb, 0xff, 0x01]);
        let aps = json!({ "alert": { "title": "New mail" }, "mutable-content": 1 });
        assert_eq!(value, json!({ "aps": aps, "p": "-_8B" }));
        // Le plus gros corps accepté tient dans 4 Ko.
        let largest = payload(&[0xab; 3000]);
        assert!(largest.to_string().len() <= APNS_PAYLOAD_MAX);
    }

    #[test]
    fn la_priorite_suit_l_urgence_et_un_ttl_nul_expire_tout_de_suite() {
        assert_eq!(priority("high"), "10");
        assert_eq!(priority("normal"), "10");
        assert_eq!(priority("low"), "5");
        assert_eq!(priority("very-low"), "5");
        assert_eq!(expiration(1_800_000_000, 3600), "1800003600");
        assert_eq!(expiration(1_800_000_000, 0), "0");
    }

    #[test]
    fn un_jeton_mort_donne_gone() {
        let bad = r#"{"reason":"BadDeviceToken"}"#;
        assert_eq!(classify(400, bad, None), SendError::Gone);
        assert_eq!(classify(410, r#"{"reason":"Unregistered"}"#, None), SendError::Gone);
        assert_eq!(classify(410, r#"{"reason":"ExpiredToken"}"#, None), SendError::Gone);
        // Un 410 sans motif ne prouve rien.
        assert_eq!(classify(410, "", None), SendError::Rejected);
    }

    #[test]
    fn un_mauvais_identifiant_d_app_n_accuse_jamais_le_telephone() {
        for reason in ["DeviceTokenNotForTopic", "BadTopic", "MissingTopic", "TopicDisallowed"] {
            let body = json!({ "reason": reason }).to_string();
            for status in [400, 403, 410] {
                assert_eq!(classify(status, &body, None), SendError::Misconfigured, "{reason}");
            }
        }
    }

    #[test]
    fn nos_identifiants_refuses_sont_une_erreur_interne() {
        let invalid = r#"{"reason":"InvalidProviderToken"}"#;
        assert_eq!(classify(403, invalid, None), SendError::Internal);
        assert_eq!(classify(403, "", None), SendError::Internal);
    }

    #[test]
    fn quota_et_pannes_donnent_un_delai_le_reste_est_un_refus() {
        let busy = r#"{"reason":"TooManyRequests"}"#;
        assert_eq!(
            classify(429, busy, Some("30")),
            SendError::Unavailable { retry_after: Some(30), throttled: true }
        );
        assert_eq!(
            classify(503, r#"{"reason":"ServiceUnavailable"}"#, None),
            SendError::unavailable()
        );
        assert_eq!(classify(413, r#"{"reason":"PayloadTooLarge"}"#, None), SendError::Rejected);
        assert_eq!(classify(400, "not json", None), SendError::Rejected);
    }

    #[test]
    fn le_topic_sync_est_une_poussee_silencieuse() {
        let out = |topic| Outgoing {
            token: "t",
            body: &[0xfb, 0xff, 0x01],
            urgency: "normal",
            ttl_secs: 60,
            topic,
            sandbox: false,
            bundle_id: None,
            clear_badge: false,
        };
        assert!(is_background(&out(Some("sync"))));
        assert!(!is_background(&out(Some("inbox"))));
        assert!(!is_background(&out(None)));
        assert_eq!(
            background_payload(&[0xfb, 0xff, 0x01]),
            json!({ "aps": { "content-available": 1 }, "p": "-_8B" })
        );
        // La pastille à zéro n'est pas une poussée d'arrière-plan : Apple ne la rationne pas.
        let clear = Outgoing { clear_badge: true, ..out(Some("sync")) };
        assert!(!is_background(&clear));
        assert_eq!(
            clear_badge_payload(&[0xfb, 0xff, 0x01]),
            json!({ "aps": { "badge": 0, "content-available": 1 }, "p": "-_8B" })
        );
    }

    #[tokio::test]
    async fn la_pastille_a_zero_part_en_alerte_sans_texte_ni_son() {
        let (url, seen) = crate::testing::recording_provider().await;
        let apns = ApnsHttp { production: url, ..client(&[], &[TAKEN]).await };
        let clear = Outgoing { topic: Some("sync"), clear_badge: true, ..to(false, None) };
        let silent = Outgoing { clear_badge: false, ..clear };
        let later = Outgoing { urgency: "low", ..clear };
        for message in [&clear, &later, &silent] {
            assert_eq!(apns.send(message).await, Ok(()));
        }
        let seen = seen.lock().unwrap().clone();
        let head =
            |at: usize, name: &str| seen[at].0.get(name).unwrap().to_str().unwrap().to_owned();
        assert_eq!(head(0, "apns-push-type"), "alert");
        assert_eq!(head(0, "apns-priority"), "10");
        assert_eq!(head(0, "apns-collapse-id"), "sync");
        let aps = json!({ "badge": 0, "content-available": 1 });
        assert_eq!(seen[0].1, json!({ "aps": aps, "p": "AQ" }));
        assert_eq!(head(1, "apns-push-type"), "alert");
        assert_eq!(head(1, "apns-priority"), "5");
        assert_eq!(head(2, "apns-push-type"), "background");
        assert_eq!(head(2, "apns-priority"), "5");
        assert_eq!(seen[2].1, json!({ "aps": { "content-available": 1 }, "p": "AQ" }));
    }

    fn settings() -> ApnsSettings {
        ApnsSettings {
            key_path: "unused.p8".into(),
            key_id: "KEYID12345".into(),
            team_id: "TEAMID1234".into(),
            topic: "io.selfhostr.plimail".into(),
            other_topics: vec![],
            production_url: None,
            sandbox_url: None,
        }
    }

    #[test]
    fn une_cle_invalide_ou_des_reglages_vides_sont_refuses() {
        let http = reqwest::Client::new();
        assert!(ApnsHttp::new(http.clone(), &settings(), b"not a key").is_err());
        let empty = ApnsSettings { team_id: String::new(), ..settings() };
        assert!(ApnsHttp::new(http, &empty, b"not a key").is_err());
    }

    /// Un client pour un faux Apple, son jeton d'authentification déjà signé.
    async fn client(others: &[&str], answers: &[(u16, &str)]) -> ApnsHttp {
        let url = crate::testing::fake_provider(answers).await;
        ApnsHttp {
            http: reqwest::Client::new(),
            h2c: Some(reqwest::Client::builder().http2_prior_knowledge().build().unwrap()),
            production: url.clone(),
            sandbox: url,
            topic: "one".into(),
            other_topics: others.iter().map(|id| id.to_string()).collect(),
            team_id: "T".into(),
            key_id: "K".into(),
            key: EncodingKey::from_secret(b"unused"),
            token: Mutex::new(Some(AuthToken { value: "t".into(), issued: Instant::now() })),
            proven: std::sync::Mutex::default(),
        }
    }

    fn to(sandbox: bool, bundle_id: Option<&'static str>) -> Outgoing<'static> {
        let (token, body) = ("ab", &[1][..]);
        let (topic, clear_badge) = (None, false);
        Outgoing {
            token,
            body,
            urgency: "high",
            ttl_secs: 60,
            topic,
            sandbox,
            bundle_id,
            clear_badge,
        }
    }

    const BAD: (u16, &str) = (400, r#"{"reason":"BadDeviceToken"}"#);
    const OFF: (u16, &str) = (410, r#"{"reason":"Unregistered"}"#);
    const OTHER_APP: (u16, &str) = (400, r#"{"reason":"DeviceTokenNotForTopic"}"#);
    const TAKEN: (u16, &str) = (200, "");

    #[tokio::test]
    async fn un_disparu_n_est_cru_que_de_la_passerelle_et_de_l_app_qui_ont_deja_servi() {
        let apns = client(&["two"], &[BAD, OFF, TAKEN, BAD, OFF, BAD, OFF]).await;
        let one = to(false, Some("one"));
        assert_eq!(apns.send(&one).await, Err(SendError::Unproven));
        assert_eq!(apns.send(&one).await, Err(SendError::Unproven));
        assert_eq!(apns.send(&one).await, Ok(()));
        assert_eq!(apns.send(&one).await, Err(SendError::Gone));
        assert_eq!(apns.send(&one).await, Err(SendError::Gone));
        // L'autre passerelle et l'autre application n'ont encore rien pris.
        assert_eq!(apns.send(&to(true, Some("one"))).await, Err(SendError::Unproven));
        assert_eq!(apns.send(&to(false, Some("two"))).await, Err(SendError::Unproven));
    }

    #[tokio::test]
    async fn sans_nom_disparu_seulement_si_toutes_les_apps_le_disent() {
        let answers = [TAKEN, BAD, OTHER_APP, OTHER_APP, BAD, BAD, BAD, OTHER_APP, TAKEN];
        let apns = client(&["two"], &answers).await;
        let unnamed = to(false, None);
        assert_eq!(apns.send_found(&unnamed).await, Ok(None));
        assert_eq!(apns.send(&unnamed).await, Err(SendError::Misconfigured));
        assert_eq!(apns.send(&unnamed).await, Err(SendError::Misconfigured));
        assert_eq!(apns.send(&unnamed).await, Err(SendError::Gone));
        assert_eq!(apns.send_found(&unnamed).await, Ok(Some("two".into())));
        // Une seule application servie, et ce n'est pas celle du téléphone.
        let alone = client(&[], &[TAKEN, OTHER_APP]).await;
        assert_eq!(alone.send(&unnamed).await, Ok(()));
        assert_eq!(alone.send(&unnamed).await, Err(SendError::Misconfigured));
    }
}
