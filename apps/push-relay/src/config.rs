//! Configuration, lue dans l'environnement au démarrage. Le `relay.env` des
//! versions d'avant (Node, puis Rust commun) démarre tel quel.

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use axum::http::HeaderName;
use reqwest::Url;

use crate::apns::ApnsSettings;
use crate::instances::InstanceAuth;
use crate::routes::{Bounds, Limits};
use crate::vapid::is_p256_public_key;

/// Compte de service Google.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FcmSettings {
    /// `FCM_SERVICE_ACCOUNT_FILE`.
    pub service_account_file: PathBuf,
    /// Remplace `https://fcm.googleapis.com` (`FCM_URL`, tests).
    pub base_url: Option<String>,
}

#[derive(Debug)]
pub struct Config {
    /// `RELAY_LISTEN`, sinon `0.0.0.0:$PORT`, sinon `0.0.0.0:3001`.
    pub listen: SocketAddr,
    /// `RELAY_METRICS_LISTEN` : adresse des compteurs, `None` s'ils ne sont pas servis.
    pub metrics_listen: Option<SocketAddr>,
    /// `RELAY_PUBLIC_URL`, puis `RELAY_OTHER_PUBLIC_URLS` : les origines
    /// publiques du relais, bases des adresses d'envoi et audiences VAPID.
    pub origins: Vec<String>,
    /// `RELAY_DB` : le fichier SQLite.
    pub db_path: String,
    /// `RELAY_INSTANCES`.
    pub instances: InstanceAuth,
    /// `RELAY_BLOCKED_KEYS` : clés de serveur coupées, entières ou par leur
    /// empreinte de 12 caractères (celle des journaux).
    pub blocked_keys: Vec<String>,
    /// `RELAY_CLIENT_IP_HEADER`, ou `X-Forwarded-For` avec `TRUST_PROXY=true`.
    pub client_ip_header: Option<HeaderName>,
    /// `PLIMAIL_RATE_*` (par minute, 0 = sans limite).
    pub limits: Limits,
    /// `RELAY_MAX_REGISTRATIONS`, `RELAY_REGISTRATION_TTL_DAYS`, `RELAY_MAX_DELETIONS`.
    pub bounds: Bounds,
    pub apns: Option<ApnsSettings>,
    pub fcm: Option<FcmSettings>,
}

const APNS_IDS: [&str; 4] = ["APNS_TEAM_ID", "APNS_KEY_ID", "APNS_KEY_FILE", "APNS_BUNDLE_ID"];

/// L'origine d'une adresse publique ; tout le reste (chemin, identifiants) est une erreur.
fn origin(name: &str, raw: &str) -> Result<String> {
    let url = Url::parse(raw).with_context(|| format!("{name} is not a valid URL"))?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        bail!("{name} must be an http(s) origin, without a path");
    }
    Ok(url.origin().ascii_serialization())
}

/// Valeurs séparées par des virgules, sans les vides.
fn list(raw: Option<String>) -> Vec<String> {
    let raw = raw.unwrap_or_default();
    raw.split(',').map(str::trim).filter(|v| !v.is_empty()).map(str::to_string).collect()
}

/// Une clé de serveur, ou son empreinte des journaux.
fn valid_blocked_key(key: &str) -> bool {
    let hash = key.len() == 12 && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    hash || is_p256_public_key(key)
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Lecture depuis une fonction quelconque, pour les tests.
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let value = |name: &str| get(name).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        let required = |name: &str| value(name).with_context(|| format!("{name} is required"));

        let listen = match (value("RELAY_LISTEN"), value("PORT")) {
            (Some(raw), _) => {
                raw.parse::<SocketAddr>().with_context(|| format!("RELAY_LISTEN {raw:?}"))?
            }
            (None, Some(port)) => {
                let port = port.parse::<u16>().with_context(|| format!("PORT {port:?}"))?;
                SocketAddr::from(([0, 0, 0, 0], port))
            }
            (None, None) => SocketAddr::from(([0, 0, 0, 0], 3001)),
        };
        let metrics_listen = value("RELAY_METRICS_LISTEN")
            .map(|raw| raw.parse().with_context(|| format!("RELAY_METRICS_LISTEN {raw:?}")))
            .transpose()?;
        let trust_proxy = matches!(value("TRUST_PROXY").as_deref(), Some("true" | "1"));
        let client_ip_header = match value("RELAY_CLIENT_IP_HEADER") {
            Some(name) => Some(
                HeaderName::from_bytes(name.to_ascii_lowercase().as_bytes())
                    .context("RELAY_CLIENT_IP_HEADER is not a valid header name")?,
            ),
            None if trust_proxy => Some(HeaderName::from_static("x-forwarded-for")),
            None => None,
        };

        let rate = |name: &str, default: u32| -> Result<u32> {
            match value(name) {
                None => Ok(default),
                Some(raw) => raw.parse::<u32>().with_context(|| format!("{name} must be a number")),
            }
        };
        let base = Limits::default();
        let limits = Limits {
            register_per_minute: rate(
                "PLIMAIL_RATE_REGISTER_PER_MINUTE",
                base.register_per_minute,
            )?,
            register_per_network_per_minute: rate(
                "PLIMAIL_RATE_REGISTER_PER_NETWORK",
                base.register_per_network_per_minute,
            )?,
            push_per_instance_per_minute: rate(
                "PLIMAIL_RATE_PUSH_PER_INSTANCE",
                base.push_per_instance_per_minute,
            )?,
            push_per_token_per_minute: rate(
                "PLIMAIL_RATE_PUSH_PER_TOKEN",
                base.push_per_token_per_minute,
            )?,
            push_per_device_per_minute: rate(
                "PLIMAIL_RATE_PUSH_PER_DEVICE",
                base.push_per_device_per_minute,
            )?,
        };
        let positive = |name: &str| -> Result<Option<i64>> {
            let Some(raw) = value(name) else { return Ok(None) };
            match raw.parse::<u32>() {
                Ok(number) if number > 0 => Ok(Some(i64::from(number))),
                _ => bail!("{name} must be a positive integer"),
            }
        };
        let base = Bounds::default();
        let bounds = Bounds {
            max_registrations: positive("RELAY_MAX_REGISTRATIONS")?
                .unwrap_or(base.max_registrations),
            ttl_ms: positive("RELAY_REGISTRATION_TTL_DAYS")?
                .map_or(base.ttl_ms, |days| days * 86_400_000),
            max_deletions: rate("RELAY_MAX_DELETIONS", base.max_deletions)?,
        };

        let apns = match APNS_IDS.map(value) {
            [None, None, None, None] => None,
            [Some(team_id), Some(key_id), Some(key_path), Some(topic)] => Some(ApnsSettings {
                key_path: PathBuf::from(key_path),
                key_id,
                team_id,
                topic,
                other_topics: list(value("APNS_OTHER_BUNDLE_IDS")),
                production_url: value("APNS_URL"),
                sandbox_url: value("APNS_SANDBOX_URL"),
            }),
            _ => bail!("APNs needs all of {}", APNS_IDS.join(", ")),
        };
        let fcm = value("FCM_SERVICE_ACCOUNT_FILE").map(|path| FcmSettings {
            service_account_file: PathBuf::from(path),
            base_url: value("FCM_URL"),
        });
        if apns.is_none() && fcm.is_none() {
            bail!("configure APNs (APNS_*) or FCM (FCM_SERVICE_ACCOUNT_FILE), or both");
        }

        let mut origins = vec![origin("RELAY_PUBLIC_URL", &required("RELAY_PUBLIC_URL")?)?];
        for other in list(value("RELAY_OTHER_PUBLIC_URLS")) {
            let other = origin("RELAY_OTHER_PUBLIC_URLS", &other)?;
            if !origins.contains(&other) {
                origins.push(other);
            }
        }
        let blocked_keys = list(value("RELAY_BLOCKED_KEYS"));
        if let Some(bad) = blocked_keys.iter().find(|key| !valid_blocked_key(key)) {
            bail!("RELAY_BLOCKED_KEYS: {bad:?} is neither a server key nor its 12-character hash");
        }

        Ok(Self {
            listen,
            metrics_listen,
            origins,
            blocked_keys,
            db_path: value("RELAY_DB").unwrap_or_else(|| "./relay.sqlite".to_string()),
            instances: InstanceAuth::parse(&required("RELAY_INSTANCES")?)
                .map_err(anyhow::Error::msg)?,
            client_ip_header,
            limits,
            bounds,
            apns,
            fcm,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::instances::hash_instance_token;

    /// Un `relay.env` complet, avec les changements de `over` (vide : la variable manque).
    fn config(over: &[(&str, &str)]) -> Result<Config> {
        let instances = format!("home:{}", hex::encode(hash_instance_token(&"a".repeat(40))));
        let mut vars: HashMap<&str, &str> = HashMap::from([
            ("RELAY_PUBLIC_URL", "https://push.example.org"),
            ("PORT", "3001"),
            ("RELAY_DB", "/data/relay.sqlite"),
            ("TRUST_PROXY", "true"),
            ("RELAY_INSTANCES", instances.as_str()),
            ("FCM_SERVICE_ACCOUNT_FILE", "/run/secrets/fcm-service-account.json"),
            ("APNS_TEAM_ID", "TEAM123456"),
            ("APNS_KEY_ID", "KEY1234567"),
            ("APNS_KEY_FILE", "/run/secrets/apns.p8"),
            ("APNS_BUNDLE_ID", "sh.plimail.app"),
        ]);
        vars.extend(over.iter().copied());
        Config::from_lookup(|name| vars.get(name).map(|value| value.to_string()))
    }

    fn refusal(over: &[(&str, &str)]) -> String {
        config(over).unwrap_err().to_string()
    }

    #[test]
    fn un_relay_env_d_avant_demarre_tel_quel() {
        let config = config(&[]).unwrap();
        assert_eq!(config.listen, "0.0.0.0:3001".parse().unwrap());
        assert_eq!(config.origins, ["https://push.example.org"]);
        assert!(config.blocked_keys.is_empty());
        assert_eq!(config.client_ip_header.unwrap().as_str(), "x-forwarded-for");
        assert_eq!(config.db_path, "/data/relay.sqlite");
        assert_eq!(config.instances.check(Some(&"a".repeat(40))).as_deref(), Some("home"));
        assert_eq!(config.limits, Limits::default());
        assert_eq!(config.bounds, Bounds::default());
        let apns = config.apns.unwrap();
        assert_eq!(apns.topic, "sh.plimail.app");
        assert!(apns.other_topics.is_empty());
        assert_eq!(apns.key_path, PathBuf::from("/run/secrets/apns.p8"));
        let file = PathBuf::from("/run/secrets/fcm-service-account.json");
        assert_eq!(config.fcm.unwrap().service_account_file, file);
    }

    #[test]
    fn les_bornes_des_inscriptions_se_reglent() {
        let bounds = |name, raw| config(&[(name, raw)]).map(|config| config.bounds);
        assert_eq!(bounds("RELAY_MAX_REGISTRATIONS", "5000").unwrap().max_registrations, 5000);
        assert_eq!(bounds("RELAY_REGISTRATION_TTL_DAYS", "30").unwrap().ttl_ms, 30 * 86_400_000);
        assert_eq!(bounds("RELAY_MAX_DELETIONS", "0").unwrap().max_deletions, 0);
        assert_eq!(bounds("RELAY_MAX_REGISTRATIONS", " ").unwrap(), Bounds::default());
        for raw in ["0", "-1", "many", "1.5"] {
            assert!(bounds("RELAY_MAX_REGISTRATIONS", raw).is_err(), "{raw}");
            assert!(bounds("RELAY_REGISTRATION_TTL_DAYS", raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn les_autres_applications_apns_se_lisent_dans_la_variable() {
        let config = config(&[("APNS_OTHER_BUNDLE_IDS", " io.selfhostr.plimail , ")]).unwrap();
        assert_eq!(config.apns.unwrap().other_topics, ["io.selfhostr.plimail"]);
    }

    #[test]
    fn les_autres_noms_et_les_cles_coupees_se_lisent_dans_leurs_listes() {
        let names = "https://push.example.net/, https://push.example.org";
        let other = config(&[("RELAY_OTHER_PUBLIC_URLS", names)]).unwrap();
        assert_eq!(other.origins, ["https://push.example.org", "https://push.example.net"]);
        assert!(refusal(&[("RELAY_OTHER_PUBLIC_URLS", "push.example.net")]).contains("URL"));
        let blocked = config(&[("RELAY_BLOCKED_KEYS", "0123456789ab,")]).unwrap();
        assert_eq!(blocked.blocked_keys, ["0123456789ab"]);
        assert!(refusal(&[("RELAY_BLOCKED_KEYS", "home")]).contains("RELAY_BLOCKED_KEYS"));
    }

    #[test]
    fn les_reglages_invalides_arretent_le_demarrage() {
        assert!(refusal(&[("RELAY_PUBLIC_URL", "")]).contains("RELAY_PUBLIC_URL"));
        assert!(refusal(&[("RELAY_INSTANCES", "")]).contains("RELAY_INSTANCES"));
        assert!(refusal(&[("RELAY_INSTANCES", "home:notahash")]).contains("name:sha256hex"));
        for url in ["ftp://push.example.org", "https://a:b@push.example.org", "https://a.org/relay"]
        {
            assert!(refusal(&[("RELAY_PUBLIC_URL", url)]).contains("origin"), "{url}");
        }
        assert!(config(&[("PLIMAIL_RATE_PUSH_PER_TOKEN", "many")]).is_err());
        assert!(config(&[("RELAY_CLIENT_IP_HEADER", "bad header")]).is_err());
        assert!(config(&[("PORT", "http")]).is_err());
        assert!(config(&[("RELAY_METRICS_LISTEN", "9464")]).is_err());
        assert!(config(&[]).unwrap().metrics_listen.is_none());
        // APNs : tout ou rien.
        assert!(refusal(&[("APNS_KEY_ID", "")]).contains("APNs needs all"));
        let no_apns = APNS_IDS.map(|name| (name, ""));
        assert!(config(&no_apns).unwrap().apns.is_none(), "FCM alone is enough");
        let none = [&no_apns[..], &[("FCM_SERVICE_ACCOUNT_FILE", "")]].concat();
        assert!(refusal(&none).contains("configure APNs"));
    }
}
