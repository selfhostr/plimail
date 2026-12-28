//! Vérification VAPID (RFC 8292) des envois. Les motifs de refus partent tels
//! quels dans les réponses `{"error": ...}`. La clé est comparée comme texte,
//! l'`aud` doit être exactement une origine du relais, l'expiration tolère une minute de
//! décalage des deux côtés et `sub` doit être une URI.

use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use serde_json::Value;

/// La RFC 8292 borne la durée d'un jeton VAPID à 24 heures.
const MAX_LIFETIME_S: f64 = 24.0 * 3600.0;
/// Décalage d'horloge toléré entre l'instance et le relais.
const SKEW_S: f64 = 60.0;

/// Décode du base64url comme `Buffer.from(s, 'base64url')` de Node : les deux
/// alphabets sont acceptés, les caractères inconnus ignorés, le décodage
/// s'arrête au premier `=`, les bits de fin sont tolérés et un caractère
/// isolé en fin est ignoré.
pub fn node_base64url(input: &str) -> Vec<u8> {
    let mut values = Vec::with_capacity(input.len());
    for byte in input.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => continue,
        };
        values.push(u32::from(value));
    }
    let mut out = Vec::with_capacity(values.len() * 3 / 4);
    for chunk in values.chunks(4) {
        let mut acc = 0u32;
        for (i, value) in chunk.iter().enumerate() {
            acc |= value << (18 - 6 * i);
        }
        let bytes = [(acc >> 16) as u8, (acc >> 8) as u8, acc as u8];
        match chunk.len() {
            4 => out.extend_from_slice(&bytes),
            3 => out.extend_from_slice(&bytes[..2]),
            2 => out.push(bytes[0]),
            _ => {}
        }
    }
    out
}

/// Point P-256 non compressé, la seule forme d'`applicationServerKey` qu'un
/// navigateur accepte (`isP256PublicKey`).
pub fn is_p256_public_key(key: &str) -> bool {
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return false;
    }
    let raw = node_base64url(key);
    raw.len() == 65 && raw[0] == 0x04 && VerifyingKey::from_sec1_bytes(&raw).is_ok()
}

/// `t` et `k` d'un en-tête `Authorization: vapid t=<jwt>, k=<clé>`.
fn token_and_key(header: Option<&str>) -> Result<(&str, &str), &'static str> {
    let header = header.filter(|h| !h.is_empty()).ok_or("missing Authorization")?;
    let rest = vapid_params(header).ok_or("Authorization is not vapid")?;

    let (mut token, mut key) = (None, None);
    for part in rest.split(',') {
        let Some(eq) = part.find('=').filter(|eq| *eq > 0) else {
            continue;
        };
        let value = part[eq + 1..].trim();
        match part[..eq].trim().to_lowercase().as_str() {
            "t" => token = Some(value),
            "k" => key = Some(value),
            _ => {}
        }
    }
    let token = token.filter(|t| !t.is_empty());
    let key = key.filter(|k| !k.is_empty());
    token.zip(key).ok_or("vapid needs t and k")
}

/// La clé que l'en-tête annonce. Rien n'est vérifié : `check_vapid` le fait.
pub fn claimed_key(header: Option<&str>) -> Option<&str> {
    token_and_key(header).ok().map(|(_, key)| key)
}

/// Vérifie `Authorization: vapid t=<jwt>, k=<clé>` (RFC 8292 §3) : l'`aud` doit
/// être l'une de `origins`, dont le rang est rendu. Sinon, le motif du refus.
pub fn check_vapid(
    header: Option<&str>,
    expected_key: &str,
    origins: &[String],
    now_s: i64,
) -> Result<usize, &'static str> {
    let (token, key) = token_and_key(header)?;
    if key != expected_key {
        return Err("key differs from the registered applicationServerKey");
    }

    let parts: Vec<&str> = token.split('.').collect();
    let &[h, p, s] = parts.as_slice() else {
        return Err("malformed JWT");
    };
    let decode = |part: &str| {
        let text = String::from_utf8_lossy(&node_base64url(part)).into_owned();
        serde_json::from_str::<Value>(&text).ok()
    };
    let (Some(head), Some(claims)) = (decode(h), decode(p)) else {
        return Err("malformed JWT");
    };
    if head.get("alg").and_then(Value::as_str) != Some("ES256") {
        return Err("alg must be ES256");
    }
    let sig = node_base64url(s);
    if sig.len() != 64 {
        return Err("bad signature");
    }
    let verifying = VerifyingKey::from_sec1_bytes(&node_base64url(key)).ok();
    let signature = Signature::from_slice(&sig).ok();
    let (Some(verifying), Some(signature)) = (verifying, signature) else {
        return Err("bad signature");
    };
    let signed = format!("{h}.{p}");
    if verifying.verify(signed.as_bytes(), &signature).is_err() {
        return Err("bad signature");
    }

    let aud = claims.get("aud").and_then(Value::as_str);
    let Some(origin) = origins.iter().position(|origin| Some(origin.as_str()) == aud) else {
        return Err("aud is not this relay");
    };
    let now = now_s as f64;
    let exp = claims.get("exp").and_then(Value::as_f64);
    let Some(exp) = exp.filter(|exp| *exp > now - SKEW_S) else {
        return Err("token expired");
    };
    if exp > now + MAX_LIFETIME_S + SKEW_S {
        return Err("exp more than 24 h ahead");
    }
    // La RFC 8292 demande mailto: ou https:, mais une instance dont l'APP_URL
    // est en http doit être servie aussi.
    if !claims.get("sub").and_then(Value::as_str).is_some_and(is_uri) {
        return Err("sub must be a URI");
    }
    Ok(origin)
}

/// `^vapid\s+(.+)$` (insensible à la casse) sur l'en-tête rogné : rend `(.+)`.
fn vapid_params(header: &str) -> Option<&str> {
    let header = header.trim();
    let scheme = header.get(..5)?;
    if !scheme.eq_ignore_ascii_case("vapid") {
        return None;
    }
    let after = &header[5..];
    if !after.starts_with(char::is_whitespace) {
        return None;
    }
    let rest = after.trim_start();
    (!rest.is_empty()).then_some(rest)
}

/// `^[a-z][a-z0-9+.-]*:\S` (insensible à la casse).
fn is_uri(sub: &str) -> bool {
    let Some((scheme, rest)) = sub.split_once(':') else {
        return false;
    };
    let mut chars = scheme.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
        && rest.chars().next().is_some_and(|c| !c.is_whitespace())
}

#[cfg(test)]
mod tests {
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use p256::ecdsa::SigningKey;
    use p256::ecdsa::signature::Signer;
    use serde_json::json;

    use super::*;
    use crate::testing::{public_key, signing_key};

    const AUD: &str = "https://push.example.org";
    const NOW: i64 = 1_800_000_000;

    fn header_with(key: &SigningKey, claims: Value, head: Value) -> String {
        let unsigned = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(head.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let signature: Signature = key.sign(unsigned.as_bytes());
        let signature = URL_SAFE_NO_PAD.encode(signature.to_bytes());
        format!("vapid t={unsigned}.{signature}, k={}", public_key(key))
    }

    fn claims() -> Value {
        json!({ "aud": AUD, "exp": NOW + 12 * 3600, "sub": "mailto:admin@example.org" })
    }

    fn header(key: &SigningKey, claims: Value) -> String {
        header_with(key, claims, json!({ "typ": "JWT", "alg": "ES256" }))
    }

    fn check<S: AsRef<str>>(header: Option<S>, key: &SigningKey) -> Result<(), &'static str> {
        let origins = ["https://other.example".to_string(), AUD.to_string()];
        let header = header.as_ref().map(AsRef::as_ref);
        check_vapid(header, &public_key(key), &origins, NOW).map(|origin| assert_eq!(origin, 1))
    }

    #[test]
    fn accepte_un_jeton_signe_par_la_cle_enregistree_pour_cette_audience() {
        let key = signing_key(1);
        assert_eq!(check(Some(&header(&key, claims())), &key), Ok(()));
        let mut http = claims();
        http["sub"] = json!("http://mail.lan");
        assert_eq!(check(Some(&header(&key, http)), &key), Ok(()));
    }

    #[test]
    fn refuse_les_en_tetes_absents_ou_d_un_autre_schema() {
        let key = signing_key(1);
        assert_eq!(check(None::<&str>, &key), Err("missing Authorization"));
        assert_eq!(check(Some(""), &key), Err("missing Authorization"));
        assert_eq!(check(Some("Bearer abc"), &key), Err("Authorization is not vapid"));
        assert_eq!(check(Some("vapid"), &key), Err("Authorization is not vapid"));
        assert_eq!(check(Some("vapid t=a.b.c"), &key), Err("vapid needs t and k"));
    }

    #[test]
    fn refuse_une_autre_cle_et_une_signature_d_une_autre_cle() {
        let key = signing_key(1);
        let other = signing_key(2);
        let reason = "key differs from the registered applicationServerKey";
        assert_eq!(check(Some(&header(&other, claims())), &key), Err(reason));
        let forged = header(&other, claims()).replace(&public_key(&other), &public_key(&key));
        assert_eq!(check(Some(&forged), &key), Err("bad signature"));
    }

    #[test]
    fn refuse_des_revendications_modifiees_et_un_autre_algorithme() {
        let key = signing_key(1);
        let good = header(&key, claims());
        let (t, k) = good.split_once(", ").unwrap();
        let parts: Vec<&str> = t["vapid t=".len()..].split('.').collect();
        let mut evil = claims();
        evil["aud"] = json!("https://evil.example");
        let p = URL_SAFE_NO_PAD.encode(evil.to_string());
        let tampered = format!("vapid t={}.{p}.{}, {k}", parts[0], parts[2]);
        assert_eq!(check(Some(&tampered), &key), Err("bad signature"));
        let none = header_with(&key, claims(), json!({ "alg": "none" }));
        assert_eq!(check(Some(&none), &key), Err("alg must be ES256"));
    }

    #[test]
    fn refuse_audience_expiration_et_sujet_invalides() {
        let key = signing_key(1);
        let cases: [(&str, Value, &str); 6] = [
            ("aud", json!("https://push.example.org:8443"), "aud is not this relay"),
            ("exp", json!(NOW - 120), "token expired"),
            ("exp", Value::Null, "token expired"),
            ("exp", json!(NOW + 25 * 3600), "exp more than 24 h ahead"),
            ("sub", Value::Null, "sub must be a URI"),
            ("sub", json!("admin"), "sub must be a URI"),
        ];
        for (field, value, reason) in cases {
            let mut patched = claims();
            if value.is_null() {
                patched.as_object_mut().unwrap().remove(field);
            } else {
                patched[field] = value;
            }
            assert_eq!(check(Some(&header(&key, patched)), &key), Err(reason), "{field}");
        }
        // Une minute de décalage tolérée des deux côtés.
        let mut skew = claims();
        skew["exp"] = json!(NOW - 30);
        assert_eq!(check(Some(&header(&key, skew)), &key), Ok(()));
        // L'audience doit être exacte : pas de barre oblique finale.
        let mut slash = claims();
        slash["aud"] = json!(format!("{AUD}/"));
        assert_eq!(check(Some(&header(&key, slash)), &key), Err("aud is not this relay"));
    }

    #[test]
    fn la_cle_doit_etre_un_point_p256_non_compresse() {
        let key = public_key(&signing_key(1));
        assert!(is_p256_public_key(&key));
        assert!(!is_p256_public_key(&key[..key.len() - 4]));
        // Pas sur la courbe.
        assert!(!is_p256_public_key(&URL_SAFE_NO_PAD.encode([4u8; 65])));
        assert!(!is_p256_public_key(&format!("{key}=")));
        assert!(!is_p256_public_key(""));
        assert!(!is_p256_public_key("AAAA"));
    }

    #[test]
    fn le_decodage_suit_celui_de_node() {
        assert_eq!(node_base64url("-_8B"), vec![0xfb, 0xff, 0x01]);
        assert_eq!(node_base64url("+/8B"), vec![0xfb, 0xff, 0x01]);
        assert_eq!(node_base64url("QQ"), b"A");
        assert_eq!(node_base64url("QR"), b"A", "trailing bits tolerated");
        assert_eq!(node_base64url("QUJD\nRA"), b"ABCD");
        assert_eq!(node_base64url("QUJDR"), b"ABC", "a lone last character is dropped");
    }
}
