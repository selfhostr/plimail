//! Instances Plimail autorisées à envoyer (`RELAY_INSTANCES`).
//!
//! Sans l'un de leurs jetons, personne ne peut envoyer : le relais n'est pas
//! une porte ouverte sur les identifiants APNs et FCM de l'application. Il ne
//! garde que les empreintes SHA-256 des jetons.

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// En-tête du jeton d'instance, envoyé par `packages/push` à côté de
/// l'`Authorization` VAPID.
pub const INSTANCE_TOKEN_HEADER: &str = "x-relay-token";

/// Empreinte SHA-256 d'un jeton d'instance.
pub fn hash_instance_token(token: &str) -> [u8; 32] {
    let digest = Sha256::digest(token.as_bytes());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Instances connues : nom et empreinte du jeton.
#[derive(Clone)]
pub struct InstanceAuth {
    entries: Vec<(String, [u8; 32])>,
}

impl std::fmt::Debug for InstanceAuth {
    // Les noms seulement.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.entries.iter().map(|(name, _)| name.as_str()).collect();
        f.debug_struct("InstanceAuth").field("names", &names).finish_non_exhaustive()
    }
}

fn valid_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

impl InstanceAuth {
    pub fn new(entries: Vec<(String, [u8; 32])>) -> Self {
        Self { entries }
    }

    /// `RELAY_INSTANCES` : paires `nom:sha256hex` séparées par des virgules ou
    /// des retours à la ligne. Une entrée mal formée ou en double est une
    /// erreur, pas une ligne ignorée. Messages identiques à ceux de Plimail.
    pub fn parse(spec: &str) -> Result<Self, String> {
        let mut entries: Vec<(String, [u8; 32])> = Vec::new();
        for part in spec.split([',', '\n']) {
            let item = part.trim();
            if item.is_empty() {
                continue;
            }
            let parsed = item.split_once(':').and_then(|(name, digest)| {
                let ok = valid_name(name) && digest.len() == 64;
                let hash: [u8; 32] = hex::decode(digest).ok()?.try_into().ok()?;
                ok.then(|| (name.to_string(), hash))
            });
            let Some((name, hash)) = parsed else {
                let head: String = item.chars().take(20).collect();
                return Err(format!("RELAY_INSTANCES: \"{head}…\" is not name:sha256hex"));
            };
            if entries.iter().any(|(known, _)| *known == name) {
                return Err(format!("RELAY_INSTANCES: {name} appears twice"));
            }
            entries.push((name, hash));
        }
        if entries.is_empty() {
            return Err("RELAY_INSTANCES lists no instance".to_string());
        }
        Ok(Self { entries })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Nom de l'instance, ou `None`. Compare chaque entrée en temps constant,
    /// quelle que soit celle qui correspond.
    pub fn check(&self, token: Option<&str>) -> Option<String> {
        let token = token?;
        // Longueur en caractères, comme `token.length` en JavaScript (l'en-tête
        // est de l'ASCII).
        if !(32..=512).contains(&token.chars().count()) {
            return None;
        }
        let given = hash_instance_token(token);
        let mut found: Option<&str> = None;
        for (name, hash) in &self.entries {
            let matches = bool::from(given[..].ct_eq(&hash[..]));
            if matches && found.is_none() {
                found = Some(name);
            }
        }
        found.map(str::to_string)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = "instance-one-token-0123456789abcdefghij";
    const TWO: &str = "instance-two-token-0123456789abcdefghij";

    /// Port de « parses name:sha256hex entries and refuses a malformed or
    /// duplicate one ».
    #[test]
    fn lit_nom_et_empreinte_et_refuse_une_entree_mal_formee_ou_en_double() {
        let hex = hex::encode(hash_instance_token(ONE));
        let spec = format!("one:{hex},\n two:{}\n", "0".repeat(64));
        let parsed = InstanceAuth::parse(&spec).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed.check(Some(ONE)).as_deref(), Some("one"));
        assert_eq!(parsed.check(Some(TWO)), None);
        let malformed = InstanceAuth::parse("one:abc").unwrap_err();
        assert!(malformed.contains("name:sha256hex"), "{malformed}");
        let twice = InstanceAuth::parse(&format!("one:{hex},one:{hex}")).unwrap_err();
        assert!(twice.contains("twice"), "{twice}");
        let empty = InstanceAuth::parse(" , ").unwrap_err();
        assert!(empty.contains("no instance"), "{empty}");
        // Majuscules hexadécimales acceptées, comme /[0-9a-fA-F]{64}/.
        let upper = InstanceAuth::parse(&format!("up:{}", hex.to_uppercase())).unwrap();
        assert_eq!(upper.check(Some(ONE)).as_deref(), Some("up"));
        assert!(InstanceAuth::parse(&format!("bad name:{hex}")).is_err());
        assert!(InstanceAuth::parse(&format!("{}:{hex}", "n".repeat(65))).is_err());
    }

    #[test]
    fn un_jeton_trop_court_ou_trop_long_est_refuse_sans_calcul() {
        let short = "s".repeat(31);
        let long = "l".repeat(513);
        let auth = InstanceAuth::new(vec![
            ("short".into(), hash_instance_token(&short)),
            ("long".into(), hash_instance_token(&long)),
        ]);
        assert_eq!(auth.check(Some(short.as_str())), None);
        assert_eq!(auth.check(Some(long.as_str())), None);
        assert_eq!(auth.check(None), None);
        assert_eq!(auth.check(Some("")), None);
    }

    #[test]
    fn la_trace_de_debogage_ne_montre_que_les_noms() {
        let auth = InstanceAuth::new(vec![("home".into(), hash_instance_token(ONE))]);
        let debug = format!("{auth:?}");
        assert!(debug.contains("home"));
        assert!(!debug.contains(&hex::encode(hash_instance_token(ONE))));
    }
}
