//! Compteurs, au format texte de Prometheus, sur un port privé
//! (`RELAY_METRICS_LISTEN`). En mémoire : un redémarrage les remet à zéro. Ni
//! jeton, ni adresse, ni instance : des noms de relais et des nombres.

use std::collections::{BTreeMap, HashSet};
use std::fmt::Write;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::http::header::CONTENT_TYPE;
use axum::routing::get;

use crate::routes::{Relay, now_ms};

const DAY_MS: i64 = 86_400_000;

/// Ce qu'on retient d'un envoi, rempli à mesure qu'il avance.
#[derive(Default)]
pub struct Push {
    /// Le nom visé : celui de la signature une fois vérifiée, celui de `Host` avant.
    pub origin: Option<usize>,
    pub platform: Option<&'static str>,
    pub result: Option<&'static str>,
    /// Empreinte de l'appareil, pour compter les téléphones distincts.
    pub device: Option<u64>,
}

#[derive(Default)]
struct Counts {
    pushes: BTreeMap<(String, &'static str, &'static str), u64>,
    registrations: BTreeMap<(String, &'static str), u64>,
    deletions: BTreeMap<&'static str, u64>,
    seconds: f64,
    timed: u64,
    last_delivery_ms: i64,
    day: i64,
    /// Par nom, ce jour : envois remis et téléphones atteints.
    today: BTreeMap<String, (u64, HashSet<u64>)>,
}

pub struct Metrics {
    /// Noms du relais, sans `https://`.
    names: Vec<String>,
    counts: Mutex<Counts>,
}

pub fn fingerprint(device: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    device.hash(&mut hasher);
    hasher.finish()
}

impl Metrics {
    pub fn new(origins: &[String]) -> Self {
        let name = |origin: &String| origin.split("://").last().unwrap_or_default().to_string();
        let names: Vec<String> = origins.iter().map(name).collect();
        // Chaque nom paraît dès le début, à zéro : « absent » ne se confond pas avec « plus servi ».
        let counts = Counts {
            day: now_ms() / DAY_MS,
            today: names.iter().map(|name| (name.clone(), Default::default())).collect(),
            ..Counts::default()
        };
        Self { names, counts: Mutex::new(counts) }
    }

    fn counts(&self) -> std::sync::MutexGuard<'_, Counts> {
        self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn name(&self, origin: Option<usize>) -> String {
        origin.and_then(|at| self.names.get(at)).cloned().unwrap_or_else(|| "other".into())
    }

    /// Un jour nouveau repart de zéro ; le précédent reste dans le journal.
    fn turn(&self, counts: &mut Counts, day: i64) {
        if counts.day != day {
            log_day(counts);
            counts.day = day;
            counts.today = self.names.iter().map(|n| (n.clone(), Default::default())).collect();
        }
    }

    pub fn pushed(&self, push: &Push, status: u16, took: Duration, now_ms: i64) {
        let result = push.result.unwrap_or(match status {
            201 => "delivered",
            401 | 403 => "unauthorized",
            404 => "unknown",
            410 => "gone",
            429 => "limited",
            400..=499 => "invalid",
            503 => "disabled",
            _ => "failed",
        });
        let name = self.name(push.origin);
        let mut counts = self.counts();
        self.turn(&mut counts, now_ms / DAY_MS);
        if result == "delivered" {
            counts.seconds += took.as_secs_f64();
            counts.timed += 1;
            counts.last_delivery_ms = now_ms;
            let today = counts.today.entry(name.clone()).or_default();
            today.0 += 1;
            today.1.extend(push.device);
        }
        *counts.pushes.entry((name, push.platform.unwrap_or("none"), result)).or_default() += 1;
    }

    pub fn registered(&self, origin: Option<usize>, status: u16) {
        let result = match status {
            201 => "accepted",
            429 => "limited",
            400..=499 => "invalid",
            _ => "failed",
        };
        *self.counts().registrations.entry((self.name(origin), result)).or_default() += 1;
    }

    pub fn deleted(&self, why: &'static str, count: i64) {
        *self.counts().deletions.entry(why).or_default() += count.max(0) as u64;
    }

    /// À l'arrêt : le compte du jour, qui serait perdu.
    pub fn log_today(&self) {
        log_day(&self.counts());
    }

    fn render(&self, relay: &Relay) -> String {
        let mut counts = self.counts();
        self.turn(&mut counts, now_ms() / DAY_MS);
        let mut out = String::new();
        let mut family = |name: &str, kind: &str, rows: Vec<(String, String)>| {
            let _ = writeln!(out, "# TYPE {name} {kind}");
            for (labels, value) in rows {
                let _ = writeln!(out, "{name}{labels} {value}");
            }
        };
        let pushes = counts.pushes.iter().map(|((name, platform, result), n)| {
            let labels = format!("{{name=\"{name}\",platform=\"{platform}\",result=\"{result}\"}}");
            (labels, n.to_string())
        });
        family("relay_pushes_total", "counter", pushes.collect());
        let registered = counts.registrations.iter().map(|((name, result), n)| {
            (format!("{{name=\"{name}\",result=\"{result}\"}}"), n.to_string())
        });
        family("relay_registrations_total", "counter", registered.collect());
        let today = |value: fn(&(u64, HashSet<u64>)) -> usize| {
            counts
                .today
                .iter()
                .map(|(name, day)| (format!("{{name=\"{name}\"}}"), value(day).to_string()))
                .collect()
        };
        family("relay_today_deliveries", "gauge", today(|day| day.0 as usize));
        family("relay_today_devices", "gauge", today(|day| day.1.len()));
        let deleted = counts.deletions.iter();
        let deleted = deleted.map(|(why, n)| (format!("{{reason=\"{why}\"}}"), n.to_string()));
        family("relay_deletions_total", "counter", deleted.collect());
        let stopped = relay.deletions_stopped().into_iter().map(|(platform, stopped)| {
            (format!("{{platform=\"{platform}\"}}"), u8::from(stopped).to_string())
        });
        family("relay_deletions_stopped", "gauge", stopped.collect());
        let one = |value: String| vec![(String::new(), value)];
        family("relay_registrations", "gauge", one(relay.store().count().to_string()));
        family("relay_delivery_seconds_sum", "counter", one(format!("{:.3}", counts.seconds)));
        family("relay_delivery_seconds_count", "counter", one(counts.timed.to_string()));
        let last = counts.last_delivery_ms / 1000;
        family("relay_last_delivery_timestamp_seconds", "gauge", one(last.to_string()));
        out
    }
}

fn log_day(counts: &Counts) {
    for (name, (deliveries, devices)) in &counts.today {
        let devices = devices.len();
        tracing::info!(name, deliveries, devices, "deliveries of the day");
    }
}

/// `GET /metrics`, à servir sur un port que rien d'extérieur n'atteint.
pub fn router(relay: Arc<Relay>) -> Router {
    Router::new().route(
        "/metrics",
        get(move || {
            let body = relay.metrics().render(&relay);
            async move { ([(CONTENT_TYPE, "text/plain; version=0.0.4")], body) }
        }),
    )
}
