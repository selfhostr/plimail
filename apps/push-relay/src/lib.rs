//! Relais de notifications des applications Plimail (iOS et Android).
//!
//! Une instance Plimail sait envoyer des notifications Web Push (RFC 8030,
//! chiffrées selon la RFC 8291, signées VAPID selon la RFC 8292). Une
//! application mobile n'a pas de Push API : elle s'inscrit auprès de ce
//! relais, qui lui remet une adresse Web Push ordinaire, et transmet chaque
//! message reçu sur cette adresse à Firebase Cloud Messaging (Android) ou à
//! APNs (iOS), sans le déchiffrer.

pub mod apns;
pub mod backoff;
pub mod config;
pub mod fcm;
pub mod guard;
pub mod instances;
pub mod limit;
pub mod metrics;
pub mod routes;
pub mod store;
pub mod vapid;

#[cfg(test)]
mod testing;
#[cfg(test)]
mod tests;
