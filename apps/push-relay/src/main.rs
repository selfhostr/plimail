//! Point d'entrée du relais : configuration, clients APNs et FCM, écoute HTTP.

use std::io::IsTerminal;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use plimail_push_relay::apns::ApnsHttp;
use plimail_push_relay::config::Config;
use plimail_push_relay::fcm::{FcmHttp, PushSender};
use plimail_push_relay::routes::{Providers, Relay, router};
use plimail_push_relay::store::{Store, backup};
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<()> {
    let filter = std::env::var("RUST_LOG")
        .ok()
        .and_then(|directives| EnvFilter::try_new(directives).ok())
        .unwrap_or_else(|| EnvFilter::new("info,hyper=warn,sqlx=warn"));
    // Couleurs seulement sur un terminal : `docker logs` et les tests lisent du texte brut.
    let ansi = std::io::stdout().is_terminal();
    tracing_subscriber::fmt().with_env_filter(filter).with_target(false).with_ansi(ansi).init();

    // `plimail-push-relay backup FICHIER` : copie `RELAY_DB`, relais en marche ou non.
    let mut arguments = std::env::args().skip(1);
    if let Some(command) = arguments.next() {
        let (true, Some(to)) = (command == "backup", arguments.next()) else {
            anyhow::bail!("usage: plimail-push-relay [backup FILE]");
        };
        let from = std::env::var("RELAY_DB").context("RELAY_DB is required")?;
        println!("{}", backup(&from, &to).await?);
        return Ok(());
    }

    let config = Config::from_env()?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("plimail-push-relay/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .context("building the HTTP client")?;
    let mut providers = Providers { apns: None, fcm: None, bundle_ids: Vec::new() };
    if let Some(settings) = &config.apns {
        providers.bundle_ids.push(settings.topic.clone());
        providers.bundle_ids.extend(settings.other_topics.iter().cloned());
        let apns = ApnsHttp::from_settings(http.clone(), settings)?;
        providers.apns = Some(Arc::new(apns) as Arc<dyn PushSender>);
    }
    if let Some(settings) = &config.fcm {
        let fcm = FcmHttp::from_file(
            http.clone(),
            &settings.service_account_file,
            settings.base_url.as_deref(),
        )?;
        providers.fcm = Some(Arc::new(fcm) as Arc<dyn PushSender>);
    }
    let platforms: Vec<&str> =
        [providers.apns.as_ref().map(|_| "apns"), providers.fcm.as_ref().map(|_| "fcm")]
            .into_iter()
            .flatten()
            .collect();

    let store = Store::open(&config.db_path).await?;
    let instances = config.instances.len();
    let relay = Relay::new(
        store,
        providers,
        config.instances,
        config.origins.clone(),
        config.limits,
        config.client_ip_header,
    )
    .with_bounds(config.bounds)
    .with_blocked_keys(config.blocked_keys);
    let relay = Arc::new(relay);

    let (listen, origins) = (config.listen, config.origins);
    info!(?origins, %listen, ?platforms, instances, "push relay starting");
    if let Some(address) = config.metrics_listen {
        let listener = tokio::net::TcpListener::bind(address)
            .await
            .with_context(|| format!("listening on {address} for the counters"))?;
        let counters = plimail_push_relay::metrics::router(relay.clone());
        info!(%address, "counters served");
        tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, counters).await {
                warn!(%error, "counters no longer served");
            }
        });
    }
    let listener = tokio::net::TcpListener::bind(listen)
        .await
        .with_context(|| format!("listening on {listen}"))?;
    let served = axum::serve(
        listener,
        router(relay.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .context("serving HTTP");
    relay.metrics().log_today();
    // La base SQLite est fermée proprement (WAL reporté dans le fichier).
    relay.store().close().await;
    served
}

/// Attend `SIGTERM` (arrêt de conteneur) ou `Ctrl+C`.
async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => warn!(%error, "cannot listen for SIGTERM"),
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => info!("interrupt received"),
        _ = terminate => info!("SIGTERM received"),
    }
}
