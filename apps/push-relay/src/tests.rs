//! Les routes dans le routeur, avec un faux service de remise. Ce qui demande
//! une horloge truquée est vérifié dans `backoff.rs` et `limit.rs`.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode};
use http_body_util::BodyExt;
use p256::ecdsa::SigningKey;
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::backoff::Backoff;
use crate::fcm::{Outgoing, PushSender, SendError};
use crate::instances::{InstanceAuth, hash_instance_token};
use crate::routes::{Bounds, Limits, Providers, Relay, router};
use crate::store::Store;
use crate::testing::{authorization, public_key, signing_key};

const ORIGIN: &str = "https://push.example.org";
const OTHER_ORIGIN: &str = "https://plimail-push.example.net";
const FCM_TOKEN: &str = "fcm-device-token-0123456789:abcdef";
const INSTANCE_TOKEN: &str = "instance-one-token-0123456789abcdefghij";
const OTHER_INSTANCE_TOKEN: &str = "instance-two-token-0123456789abcdefghij";

#[derive(Debug, Clone, PartialEq, Eq)]
struct Sent {
    token: String,
    body: Vec<u8>,
    urgency: String,
    ttl: u64,
    topic: Option<String>,
    sandbox: bool,
    clear_badge: bool,
}

#[derive(Default)]
struct Fake {
    sent: Mutex<Vec<Sent>>,
    /// Réponses servies d'abord, une par envoi, avant `next`.
    queue: Mutex<VecDeque<Result<(), SendError>>>,
    next: Mutex<Option<SendError>>,
}

impl Fake {
    fn sent(&self) -> Vec<Sent> {
        self.sent.lock().unwrap().clone()
    }

    fn answer(&self, error: SendError) {
        *self.next.lock().unwrap() = Some(error);
    }

    fn queue(&self, answers: impl IntoIterator<Item = Result<(), SendError>>) {
        self.queue.lock().unwrap().extend(answers);
    }
}

#[async_trait]
impl PushSender for Fake {
    async fn send(&self, message: &Outgoing<'_>) -> Result<(), SendError> {
        self.sent.lock().unwrap().push(Sent {
            token: message.token.to_string(),
            body: message.body.to_vec(),
            urgency: message.urgency.to_string(),
            ttl: message.ttl_secs,
            topic: message.topic.map(str::to_string),
            sandbox: message.sandbox,
            clear_badge: message.clear_badge,
        });
        if let Some(answer) = self.queue.lock().unwrap().pop_front() {
            return answer;
        }
        match *self.next.lock().unwrap() {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }
}

/// Les applications que le relais de ces tests sert : l'actuelle, puis la nouvelle.
fn bundle_ids() -> Vec<String> {
    vec!["sh.plimail.app".into(), "io.selfhostr.plimail".into()]
}

struct Harness {
    app: Router,
    relay: Arc<Relay>,
    fcm: Arc<Fake>,
    apns: Option<Arc<Fake>>,
}

async fn harness_with(limits: Limits, apns: bool) -> Harness {
    harness_bounded(limits, apns, Bounds::default()).await
}

async fn harness_bounded(limits: Limits, apns: bool, bounds: Bounds) -> Harness {
    harness_on(Store::open(":memory:").await.unwrap(), limits, apns, bounds).await
}

async fn harness_blocking(keys: Vec<String>) -> Harness {
    let store = Store::open(":memory:").await.unwrap();
    harness_built(store, Limits::default(), false, |relay| relay.with_blocked_keys(keys)).await
}

async fn harness_on(store: Store, limits: Limits, apns: bool, bounds: Bounds) -> Harness {
    harness_built(store, limits, apns, |relay| relay.with_bounds(bounds)).await
}

async fn harness_built(
    store: Store,
    limits: Limits,
    apns: bool,
    with: impl FnOnce(Relay) -> Relay,
) -> Harness {
    let fcm = Arc::new(Fake::default());
    let apns = apns.then(|| Arc::new(Fake::default()));
    let providers = Providers {
        fcm: Some(fcm.clone() as Arc<dyn PushSender>),
        apns: apns.clone().map(|apns| apns as Arc<dyn PushSender>),
        bundle_ids: bundle_ids(),
    };
    let instances = InstanceAuth::new(vec![
        ("one".into(), hash_instance_token(INSTANCE_TOKEN)),
        ("two".into(), hash_instance_token(OTHER_INSTANCE_TOKEN)),
    ]);
    let backoff = Backoff {
        attempts: 3,
        base: Duration::from_millis(1),
        max: Duration::from_millis(4000),
        budget: Duration::from_secs(15),
    };
    let relay = Relay::new(
        store,
        providers,
        instances,
        vec![ORIGIN.into(), OTHER_ORIGIN.into()],
        limits,
        None,
    )
    .with_backoff(backoff);
    let relay = Arc::new(with(relay));
    Harness { app: router(relay.clone()), relay, fcm, apns }
}

async fn harness() -> Harness {
    harness_with(Limits::default(), false).await
}

async fn call(app: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, Bytes) {
    call_from(app, "203.0.113.1", request).await
}

async fn call_from(
    app: &Router,
    ip: &str,
    mut request: Request<Body>,
) -> (StatusCode, HeaderMap, Bytes) {
    let peer = SocketAddr::new(ip.parse().unwrap(), 40_000);
    request.extensions_mut().insert(ConnectInfo(peer));
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, headers, body)
}

fn json_of(body: &Bytes) -> Value {
    serde_json::from_slice(body).unwrap_or(Value::Null)
}

fn server() -> SigningKey {
    signing_key(21)
}

async fn register_with(h: &Harness, over: Value) -> (StatusCode, Value) {
    register_from(h, "203.0.113.1", over).await
}

async fn register_from(h: &Harness, ip: &str, over: Value) -> (StatusCode, Value) {
    let mut body = json!({
        "platform": "fcm",
        "deviceToken": FCM_TOKEN,
        "applicationServerKey": public_key(&server()),
    });
    for (key, value) in over.as_object().unwrap() {
        body[key] = value.clone();
    }
    let request = Request::post("/register")
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let (status, _, body) = call_from(&h.app, ip, request).await;
    (status, json_of(&body))
}

async fn register(h: &Harness) -> String {
    let (status, json) = register_with(h, json!({})).await;
    assert_eq!(status, StatusCode::CREATED, "{json}");
    json["token"].as_str().unwrap().to_string()
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

fn auth(key: &SigningKey) -> String {
    authorization(key, ORIGIN, now() + 3600)
}

/// Comme `fakeCiphertext` : un en-tête aes128gcm bien formé, le reste quelconque.
fn ciphertext(len: usize) -> Vec<u8> {
    let mut body: Vec<u8> = (0..len).map(|i| (i * 7 % 251) as u8).collect();
    if len > 20 {
        body[16..20].copy_from_slice(&4096u32.to_be_bytes());
        body[20] = 65;
    }
    body
}

fn push_request(token: &str, over: &[(&str, &str)], body: Vec<u8>) -> Request<Body> {
    let mut headers: Vec<(String, String)> = vec![
        ("authorization".into(), auth(&server())),
        ("x-relay-token".into(), INSTANCE_TOKEN.into()),
        ("ttl".into(), "86400".into()),
        ("content-encoding".into(), "aes128gcm".into()),
    ];
    for (name, value) in over {
        headers.retain(|(known, _)| known != name);
        headers.push((name.to_string(), value.to_string()));
    }
    let mut request = Request::post(format!("/push/{token}"));
    for (name, value) in headers {
        request = request.header(name, value);
    }
    request.body(Body::from(body)).unwrap()
}

async fn push(h: &Harness, token: &str, over: &[(&str, &str)]) -> (StatusCode, HeaderMap, Value) {
    push_body(h, token, over, ciphertext(300)).await
}

async fn push_body(
    h: &Harness,
    token: &str,
    over: &[(&str, &str)],
    body: Vec<u8>,
) -> (StatusCode, HeaderMap, Value) {
    let (status, headers, body) = call(&h.app, push_request(token, over, body)).await;
    (status, headers, json_of(&body))
}

// --- POST /register ---------------------------------------------------------

#[tokio::test]
async fn l_adresse_est_sur_l_origine_et_reste_la_meme_a_la_reinscription() {
    let h = harness().await;
    let (status, first) = register_with(&h, json!({})).await;
    assert_eq!(status, StatusCode::CREATED);
    let token = first["token"].as_str().unwrap();
    assert_eq!(first["endpoint"], format!("{ORIGIN}/push/{token}"));
    assert_eq!(token.len(), 32);
    assert!(token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    // Exactement {endpoint, token}, comme Plimail.
    assert_eq!(first.as_object().unwrap().len(), 2);
    assert_eq!(register_with(&h, json!({})).await.1["token"], token);
    // Une autre instance (une autre clé VAPID) : une autre adresse.
    let other = json!({ "applicationServerKey": public_key(&signing_key(22)) });
    assert_ne!(register_with(&h, other).await.1["token"], token);
}

#[tokio::test]
async fn les_inscriptions_invalides_sont_refusees_avec_le_motif_de_plimail() {
    let h = harness().await;
    let apns_token = "a".repeat(64);
    let cases = [
        (json!({ "platform": "wns" }), "platform must be apns or fcm"),
        (
            json!({ "platform": "apns", "deviceToken": apns_token }),
            "apns is not enabled on this relay",
        ),
        (json!({ "deviceToken": "x y" }), "invalid deviceToken"),
        (
            json!({ "applicationServerKey": "AAAA" }),
            "applicationServerKey must be an uncompressed P-256 key, base64url",
        ),
        (json!({ "sandbox": true }), "sandbox applies to apns only"),
    ];
    for (over, reason) in cases {
        let (status, json) = register_with(&h, over).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{reason}");
        assert_eq!(json, json!({ "error": reason }));
    }
    let request = Request::post("/register").body(Body::from("nope")).unwrap();
    let (status, _, body) = call(&h.app, request).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(json_of(&body), json!({ "error": "platform must be apns or fcm" }));
}

#[tokio::test]
async fn un_corps_d_inscription_trop_gros_repond_413() {
    let h = harness().await;
    let big = format!("{{\"platform\":\"fcm\",\"pad\":\"{}\"}}", "x".repeat(9000));
    let request = Request::post("/register").body(Body::from(big)).unwrap();
    let (status, _, body) = call(&h.app, request).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(json_of(&body), json!({ "error": "body too large" }));
}

#[tokio::test]
async fn les_inscriptions_sont_limitees_par_adresse_de_client() {
    let limits = Limits { register_per_minute: 2, ..Limits::default() };
    let h = harness_with(limits, false).await;
    assert_eq!(register_with(&h, json!({})).await.0, StatusCode::CREATED);
    assert_eq!(register_with(&h, json!({})).await.0, StatusCode::CREATED);
    let (status, json) = register_with(&h, json!({})).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(json, json!({ "error": "rate limited" }));
}

#[tokio::test]
async fn un_relais_plein_de_fausses_inscriptions_prend_encore_un_telephone() {
    let bounds = Bounds { max_registrations: 4, ..Bounds::default() };
    let limits = Limits { register_per_minute: 0, ..Limits::default() };
    let h = harness_bounded(limits, false, bounds).await;
    let real = register(&h).await;
    assert_eq!(push(&h, &real, &[]).await.0, StatusCode::CREATED);
    for i in 0..3u8 {
        let over = json!({
            "deviceToken": format!("{FCM_TOKEN}-{i}"),
            "applicationServerKey": public_key(&signing_key(40 + i)),
        });
        assert_eq!(register_with(&h, over).await.0, StatusCode::CREATED);
    }
    for i in 0..3 {
        let over = json!({ "deviceToken": format!("{FCM_TOKEN}-late-{i}") });
        let (status, json) = register_with(&h, over).await;
        assert_eq!(status, StatusCode::CREATED, "{json}");
        let token = json["token"].as_str().unwrap();
        assert_eq!(push(&h, token, &[]).await.0, StatusCode::CREATED);
        assert_eq!(h.relay.store().count(), 4);
    }
    // Plus que des téléphones servis : le nouveau est refusé, les connus se réinscrivent toujours.
    let (status, json) =
        register_with(&h, json!({ "deviceToken": format!("{FCM_TOKEN}-one-more") })).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json, json!({ "error": "relay full, try again later" }));
    assert_eq!(register(&h).await, real);
}

/// Plein, trente téléphones à la fois, sur un vrai fichier : chacun trouve sa place.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn un_relais_plein_prend_des_telephones_qui_arrivent_ensemble() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("relay.sqlite");
    let store = Store::open(path.to_str().unwrap()).await.unwrap();
    let bounds = Bounds { max_registrations: 100, ..Bounds::default() };
    let limits = Limits { register_per_minute: 0, ..Limits::default() };
    let h = Arc::new(harness_on(store, limits, false, bounds).await);
    let device = |i: usize| json!({ "deviceToken": format!("{FCM_TOKEN}-{i}") });
    for i in 0..100 {
        assert_eq!(register_with(&h, device(i)).await.0, StatusCode::CREATED);
    }
    let late: Vec<_> = (100..130)
        .map(|i| {
            let (h, over) = (h.clone(), device(i));
            tokio::spawn(async move { register_with(&h, over).await })
        })
        .collect();
    for answer in late {
        let (status, json) = answer.await.unwrap();
        assert_eq!(status, StatusCode::CREATED, "{json}");
    }
}

/// Trente téléphones à la fois sur un relais plein : une seule recherche de place, pas trente.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn une_seule_recherche_de_place_a_la_fois() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("relay.sqlite");
    let store = Store::open(path.to_str().unwrap()).await.unwrap();
    // 5 000 au plus : une recherche libère 50 places d'un coup.
    let bounds = Bounds { max_registrations: 5_000, ..Bounds::default() };
    store.fill(5_000).await;
    let limits = Limits { register_per_minute: 0, ..Limits::default() };
    let h = Arc::new(harness_on(store, limits, false, bounds).await);
    let late: Vec<_> = (0..30)
        .map(|i| {
            let h = h.clone();
            let over = json!({ "deviceToken": format!("{FCM_TOKEN}-{i}") });
            tokio::spawn(async move { register_with(&h, over).await.0 })
        })
        .collect();
    for status in late {
        assert_eq!(status.await.unwrap(), StatusCode::CREATED);
    }
    assert_eq!(h.relay.store().count(), 5_000 - 50 + 30);
}

#[tokio::test]
async fn les_nouveaux_appareils_d_un_48_se_comptent_ensemble_pas_les_connus() {
    let limits = Limits { register_per_network_per_minute: 2, ..Limits::default() };
    let h = harness_with(limits, false).await;
    for (ip, device, expected) in [
        ("2001:db8:1:1::1", "a", StatusCode::CREATED),
        ("2001:db8:1:2::1", "b", StatusCode::CREATED),
        ("2001:db8:1:3::1", "c", StatusCode::TOO_MANY_REQUESTS),
        ("2001:db8:1:4::1", "a", StatusCode::CREATED),
        ("2001:db8:2:3::1", "c", StatusCode::CREATED),
        ("203.0.113.5", "d", StatusCode::CREATED),
    ] {
        let over = json!({ "deviceToken": format!("{FCM_TOKEN}-{device}") });
        assert_eq!(register_from(&h, ip, over).await.0, expected, "{ip} {device}");
    }
}

/// Une équipe de 50 à deux appareils : tout le quota de l'instance, comme sans partage.
#[tokio::test]
async fn une_equipe_dispose_de_tout_le_quota_de_l_instance() {
    let limits = Limits { register_per_minute: 0, ..Limits::default() };
    let h = harness_with(limits, false).await;
    let mut tokens = vec![];
    for i in 0..100 {
        let over = json!({ "deviceToken": format!("{FCM_TOKEN}-{i}") });
        tokens.push(register_with(&h, over).await.1["token"].as_str().unwrap().to_string());
    }
    let mut statuses = vec![];
    for _ in 0..7 {
        for token in &tokens {
            let (status, headers, _) = push(&h, token, &[("urgency", "high")]).await;
            assert_eq!(headers["x-push-limit"], "600");
            statuses.push(status);
        }
    }
    let accepted = statuses.iter().take_while(|status| **status == StatusCode::CREATED).count();
    assert_eq!(accepted, 660, "the quota, then the reserve of the urgent ones");
    assert_eq!(h.fcm.sent().len(), 660);
    let (status, headers, _) = push(&h, &tokens[0], &[]).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    let after: u64 = headers["retry-after"].to_str().unwrap().parse().unwrap();
    assert!((1..=60).contains(&after), "{after}");
}

#[tokio::test]
async fn une_inscription_apns_garde_son_bac_a_sable() {
    let h = harness_with(Limits::default(), true).await;
    let device = "cd".repeat(32);
    let over = json!({ "platform": "apns", "deviceToken": device, "sandbox": true });
    let (status, json) = register_with(&h, over).await;
    assert_eq!(status, StatusCode::CREATED);
    let token = json["token"].as_str().unwrap();
    assert_eq!(push(&h, token, &[]).await.0, StatusCode::CREATED);
    let apns = h.apns.as_ref().unwrap().sent();
    assert_eq!(apns.len(), 1);
    assert!(apns[0].sandbox);
    assert_eq!(apns[0].token, device);
    assert!(h.fcm.sent().is_empty());
}

// --- DELETE /register/:token ------------------------------------------------

#[tokio::test]
async fn la_desinscription_exige_le_jeton_de_l_appareil() {
    let h = harness().await;
    let token = register(&h).await;
    let delete = |device: &str| {
        Request::delete(format!("/register/{token}"))
            .body(Body::from(json!({ "deviceToken": device }).to_string()))
            .unwrap()
    };
    let (status, _, body) = call(&h.app, delete("another-device-token-123456")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json_of(&body), json!({ "error": "not found" }));
    let (status, _, body) = call(&h.app, delete(FCM_TOKEN)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(body.is_empty());
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::NOT_FOUND);
}

// --- POST /push/:token ------------------------------------------------------

#[tokio::test]
async fn le_chiffre_part_intact_avec_ttl_urgence_et_sujet() {
    let h = harness().await;
    let token = register(&h).await;
    let body = ciphertext(500);
    let over = [("ttl", "60"), ("urgency", "high"), ("topic", "inbox")];
    let (status, headers, _) = push_body(&h, &token, &over, body.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(headers.get("content-type").is_none(), "201 without a body");
    let sent = h.fcm.sent();
    assert_eq!(
        sent,
        vec![Sent {
            token: FCM_TOKEN.into(),
            body,
            urgency: "high".into(),
            ttl: 60,
            topic: Some("inbox".into()),
            sandbox: false,
            clear_badge: false,
        }]
    );
}

#[tokio::test]
async fn seule_une_poussee_sync_met_la_pastille_a_zero_et_seulement_a_zero() {
    let h = harness().await;
    let token = register(&h).await;
    let cases: [(&[(&str, &str)], bool); 5] = [
        (&[("topic", "sync"), ("x-app-badge", "0")], true),
        (&[("topic", "sync")], false),
        // Un compte exact ne regarde ni le relais ni Apple : ignoré, la poussée part quand même.
        (&[("topic", "sync"), ("x-app-badge", "3")], false),
        (&[("topic", "inbox"), ("x-app-badge", "0")], false),
        (&[("x-app-badge", "0")], false),
    ];
    for (over, expected) in cases {
        assert_eq!(push(&h, &token, over).await.0, StatusCode::CREATED);
        assert_eq!(h.fcm.sent().last().unwrap().clear_badge, expected, "{over:?}");
    }
}

#[tokio::test]
async fn l_urgence_par_defaut_est_normale_et_le_ttl_est_borne() {
    let h = harness().await;
    let token = register(&h).await;
    assert_eq!(push(&h, &token, &[("ttl", "9999999999")]).await.0, StatusCode::CREATED);
    let sent = h.fcm.sent();
    assert_eq!(sent[0].urgency, "normal");
    assert_eq!(sent[0].ttl, 28 * 86_400);
}

#[tokio::test]
async fn une_adresse_inconnue_repond_404() {
    let h = harness().await;
    let (status, _, json) = push(&h, "nope", &[]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json, json!({ "error": "no such subscription" }));
}

#[tokio::test]
async fn sans_vapid_valide_401_et_pour_une_autre_cle_403_sans_rien_envoyer() {
    let h = harness().await;
    let token = register(&h).await;
    let (status, _, json) = push(&h, &token, &[("authorization", "")]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json, json!({ "error": "missing Authorization" }));
    let other_aud = authorization(&server(), "https://other", now() + 3600);
    let (status, _, json) = push(&h, &token, &[("authorization", other_aud.as_str())]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json, json!({ "error": "aud is not this relay" }));
    let intruder = auth(&signing_key(23));
    let (status, _, json) = push(&h, &token, &[("authorization", intruder.as_str())]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(json, json!({ "error": "key differs from the registered applicationServerKey" }));
    assert!(h.fcm.sent().is_empty());
}

#[tokio::test]
async fn les_en_tetes_invalides_sont_refuses() {
    let h = harness().await;
    let token = register(&h).await;
    let long_topic = "a".repeat(33);
    type Case<'a> = (&'a [(&'a str, &'a str)], StatusCode, &'a str);
    let cases: [Case<'_>; 6] = [
        (&[("ttl", "")], StatusCode::BAD_REQUEST, "TTL header required"),
        (&[("ttl", "-1")], StatusCode::BAD_REQUEST, "TTL header required"),
        (
            &[("content-encoding", "aesgcm")],
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Content-Encoding must be aes128gcm",
        ),
        (&[("urgency", "urgent")], StatusCode::BAD_REQUEST, "invalid Urgency"),
        (&[("topic", long_topic.as_str())], StatusCode::BAD_REQUEST, "invalid Topic"),
        (&[("topic", "a b")], StatusCode::BAD_REQUEST, "invalid Topic"),
    ];
    for (over, expected, reason) in cases {
        let (status, _, json) = push(&h, &token, over).await;
        assert_eq!(status, expected, "{reason}");
        assert_eq!(json, json!({ "error": reason }));
    }
    assert!(h.fcm.sent().is_empty());
}

#[tokio::test]
async fn au_dela_de_3000_octets_413_et_un_corps_trop_court_400() {
    let h = harness().await;
    let token = register(&h).await;
    assert_eq!(push_body(&h, &token, &[], ciphertext(3000)).await.0, StatusCode::CREATED);
    let (status, _, json) = push_body(&h, &token, &[], ciphertext(3001)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(json, json!({ "error": "payload larger than 3000 bytes" }));
    let (status, _, json) = push_body(&h, &token, &[], ciphertext(50)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(json, json!({ "error": "body is not an aes128gcm message" }));
}

#[tokio::test]
async fn un_appareil_disparu_efface_l_inscription_et_repond_410() {
    let h = harness().await;
    let token = register(&h).await;
    h.fcm.answer(SendError::Gone);
    let (status, _, json) = push(&h, &token, &[]).await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(json, json!({ "error": "subscription expired" }));
    assert!(h.relay.store().get(&token).await.unwrap().is_none());
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn une_panne_repond_502_apres_trois_essais_et_garde_l_inscription() {
    let h = harness().await;
    let token = register(&h).await;
    h.fcm.answer(SendError::unavailable());
    let (status, _, json) = push(&h, &token, &[]).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(json, json!({ "error": "push provider failed" }));
    assert_eq!(h.fcm.sent().len(), 3);
    assert!(h.relay.store().get(&token).await.unwrap().is_some());
}

#[tokio::test]
async fn un_5xx_est_reessaye_et_le_message_part_une_fois_le_service_revenu() {
    let h = harness().await;
    let token = register(&h).await;
    h.fcm.queue([Err(SendError::unavailable()), Err(SendError::unavailable())]);
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::CREATED);
    assert_eq!(h.fcm.sent().len(), 3);
}

#[tokio::test]
async fn un_refus_definitif_n_est_pas_reessaye() {
    let h = harness().await;
    let token = register(&h).await;
    h.fcm.answer(SendError::Rejected);
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::BAD_GATEWAY);
    assert_eq!(h.fcm.sent().len(), 1);
}

#[tokio::test]
async fn un_retry_after_court_est_attendu_un_long_revient_en_429() {
    let h = harness().await;
    let token = register(&h).await;
    let throttled =
        |seconds| SendError::Unavailable { retry_after: Some(seconds), throttled: true };
    h.fcm.queue([Err(throttled(0))]);
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::CREATED);
    assert_eq!(h.fcm.sent().len(), 2);

    h.fcm.queue([Err(throttled(120))]);
    let (status, headers, json) = push(&h, &token, &[]).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(headers["retry-after"], "120");
    assert_eq!(json, json!({ "error": "push provider throttled" }));
    assert_eq!(h.fcm.sent().len(), 3, "two minutes are not waited for");
}

#[tokio::test]
async fn les_envois_sont_limites_par_adresse_par_appareil_et_par_instance() {
    let limits = Limits {
        push_per_instance_per_minute: 3,
        push_per_token_per_minute: 2,
        push_per_device_per_minute: 3,
        ..Limits::default()
    };
    let h = harness_with(limits, false).await;
    let a = register(&h).await;
    // Le même appareil par la clé VAPID d'une autre instance : une autre
    // adresse, le même budget d'appareil.
    let other = signing_key(24);
    let over = json!({ "applicationServerKey": public_key(&other) });
    let a2 = register_with(&h, over).await.1["token"].as_str().unwrap().to_string();
    let over = json!({ "deviceToken": format!("{FCM_TOKEN}-2") });
    let b = register_with(&h, over).await.1["token"].as_str().unwrap().to_string();
    assert_eq!(push(&h, &a, &[]).await.0, StatusCode::CREATED);
    assert_eq!(push(&h, &a, &[]).await.0, StatusCode::CREATED);
    let (status, headers, json) = push(&h, &a, &[]).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "the endpoint's 2 are spent");
    let after: u64 = headers["retry-after"].to_str().unwrap().parse().unwrap();
    assert!((50..=60).contains(&after), "until the end of the minute: {after}");
    assert_eq!(json, json!({ "error": "rate limited" }));
    let other_auth = auth(&other);
    let via_other =
        [("authorization", other_auth.as_str()), ("x-relay-token", OTHER_INSTANCE_TOKEN)];
    assert_eq!(push(&h, &a2, &via_other).await.0, StatusCode::CREATED);
    let status = push(&h, &a2, &via_other).await.0;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "the device's 3 are spent");
    assert_eq!(push(&h, &b, &[]).await.0, StatusCode::CREATED);
    let status = push(&h, &b, &[]).await.0;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "instance one's 3 are spent");
    assert_eq!(h.fcm.sent().len(), 4);
}

// --- Authentification des instances ----------------------------------------

#[tokio::test]
async fn sans_jeton_d_instance_connu_401_avant_meme_de_regarder_l_adresse() {
    let h = harness().await;
    let token = register(&h).await;
    for relay_token in ["", "short", "instance-zzz-token-0123456789abcdefghij"] {
        for target in [token.as_str(), "nope"] {
            let (status, _, json) = push(&h, target, &[("x-relay-token", relay_token)]).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{relay_token:?} {target}");
            assert_eq!(json, json!({ "error": "instance token required" }));
        }
    }
    let mut missing = push_request(&token, &[], ciphertext(300));
    missing.headers_mut().remove("x-relay-token");
    assert_eq!(call(&h.app, missing).await.0, StatusCode::UNAUTHORIZED);
    assert!(h.fcm.sent().is_empty());
    let other = [("x-relay-token", OTHER_INSTANCE_TOKEN)];
    assert_eq!(push(&h, &token, &other).await.0, StatusCode::CREATED);
}

#[tokio::test]
async fn un_corps_trop_gros_est_refuse_avant_le_jeton_d_instance() {
    let h = harness().await;
    let over = [("x-relay-token", "")];
    let (status, _, json) = push_body(&h, "nope", &over, ciphertext(5000)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(json, json!({ "error": "payload larger than 3000 bytes" }));
}

#[tokio::test]
async fn l_application_nommee_est_gardee_et_une_inconnue_refusee() {
    let h = harness_with(Limits::default(), true).await;
    let apns = json!({ "platform": "apns", "deviceToken": "ab".repeat(32) });
    let (status, json) = register_with(&h, apns.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{json}");
    let token = json["token"].as_str().unwrap();
    assert_eq!(h.relay.store().get(token).await.unwrap().unwrap().bundle_id, None);
    let mut named = apns.clone();
    named["bundleId"] = json!("io.selfhostr.plimail");
    let (status, again) = register_with(&h, named).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(again["token"], json["token"]);
    let stored = h.relay.store().get(token).await.unwrap().unwrap();
    assert_eq!(stored.bundle_id.as_deref(), Some("io.selfhostr.plimail"));
    let mut unknown = apns.clone();
    unknown["bundleId"] = json!("com.evil.app");
    let (status, json) = register_with(&h, unknown).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(json["error"], "unknown bundleId");
    let (status, _) = register_with(&h, json!({ "bundleId": "io.selfhostr.plimail" })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "bundleId outside APNs");
}

// --- Garde-fou des effacements ----------------------------------------------

#[tokio::test]
async fn un_mauvais_reglage_repond_502_alerte_et_n_efface_rien() {
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let _guard = tracing::subscriber::set_default(Lines("ALERT", count.clone()));
    let h = harness().await;
    let token = register(&h).await;
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::CREATED);
    for error in [SendError::Misconfigured, SendError::Unproven] {
        h.fcm.answer(error);
        for _ in 0..3 {
            let (status, _, json) = push(&h, &token, &[]).await;
            assert_eq!(status, StatusCode::BAD_GATEWAY);
            assert_eq!(json["error"], "push provider failed");
        }
    }
    assert!(h.relay.store().get(&token).await.unwrap().is_some());
    assert_eq!(count.load(std::sync::atomic::Ordering::Relaxed), 1, "one line, not one per push");
    // Cinq « disparu » de suite sans une seule remise : une autre alerte.
    for _ in 0..2 {
        push(&h, &token, &[]).await;
    }
    assert_eq!(count.load(std::sync::atomic::Ordering::Relaxed), 2);
}

#[tokio::test]
async fn des_effacements_en_masse_s_arretent() {
    let bounds = Bounds { max_deletions: 3, ..Bounds::default() };
    let h = harness_bounded(Limits::default(), false, bounds).await;
    let mut tokens = Vec::new();
    for i in 0..6 {
        let device = format!("fcm-device-token-0123456789:{i}");
        let ip = format!("203.0.113.{}", i + 1);
        let (_, json) = register_from(&h, &ip, json!({ "deviceToken": device })).await;
        tokens.push(json["token"].as_str().unwrap().to_string());
        assert_eq!(push(&h, tokens.last().unwrap(), &[]).await.0, StatusCode::CREATED);
    }
    let (_, json) = register_with(&h, json!({ "deviceToken": "never-served-0123456789" })).await;
    let never = json["token"].as_str().unwrap();
    h.fcm.answer(SendError::Gone);
    for (i, token) in tokens.iter().enumerate() {
        let expected = if i < 3 { StatusCode::GONE } else { StatusCode::BAD_GATEWAY };
        assert_eq!(push(&h, token, &[]).await.0, expected, "{i}");
        assert_eq!(h.relay.store().get(token).await.unwrap().is_some(), i >= 3);
    }
    // Une inscription jamais servie ne compte pas : de fausses ne bloquent pas les vraies.
    assert_eq!(push(&h, never, &[]).await.0, StatusCode::GONE);
}

// --- Deux noms, une signature connue, une coupure ---------------------------

async fn register_on(h: &Harness, host: &str) -> Value {
    let body = json!({
        "platform": "fcm",
        "deviceToken": FCM_TOKEN,
        "applicationServerKey": public_key(&server()),
    });
    let request = Request::post("/register").header("host", host);
    let (status, _, body) = call(&h.app, request.body(Body::from(body.to_string())).unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    json_of(&body)
}

#[tokio::test]
async fn l_adresse_est_sous_le_nom_demande_et_c_est_la_meme_inscription() {
    let h = harness().await;
    let first = register_on(&h, "push.example.org").await;
    let token = first["token"].as_str().unwrap();
    assert_eq!(first["endpoint"], format!("{ORIGIN}/push/{token}"));
    for host in ["plimail-push.example.net", "Plimail-Push.example.net:443"] {
        let other = register_on(&h, host).await;
        assert_eq!(other["endpoint"], format!("{OTHER_ORIGIN}/push/{token}"), "{host}");
    }
    // Un nom inconnu : comme le relais d'avant, qui n'en avait qu'un.
    let unknown = register_on(&h, "192.0.2.1:3101").await;
    assert_eq!(unknown["endpoint"], format!("{ORIGIN}/push/{token}"));
}

#[tokio::test]
async fn une_signature_pour_l_un_ou_l_autre_nom_est_admise() {
    let h = harness().await;
    let token = register(&h).await;
    for origin in [ORIGIN, OTHER_ORIGIN] {
        let signed = authorization(&server(), origin, now() + 3600);
        let (status, _, json) = push(&h, &token, &[("authorization", signed.as_str())]).await;
        assert_eq!(status, StatusCode::CREATED, "{origin} {json}");
    }
}

#[tokio::test]
async fn un_serveur_connu_est_reconnu_a_sa_seule_signature() {
    let h = harness().await;
    let token = register(&h).await;
    let bare = [("x-relay-token", "")];
    // Jamais vu avec un jeton : refusé, même bien signé.
    assert_eq!(push(&h, &token, &bare).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::CREATED);
    assert_eq!(push(&h, &token, &bare).await.0, StatusCode::CREATED);
    // Une adresse disparue lui est dite, comme avec son jeton.
    assert_eq!(push(&h, "nope", &bare).await.0, StatusCode::NOT_FOUND);
    // La clé connue sans la bonne signature ne suffit pas, et n'apprend rien.
    let (jwt, _) = auth(&signing_key(23))
        .split_once(", k=")
        .map(|(t, k)| (t.to_string(), k.to_string()))
        .unwrap();
    let forged = format!("{jwt}, k={}", public_key(&server()));
    let expired = authorization(&server(), ORIGIN, now() - 3600);
    for bad in [forged.as_str(), expired.as_str()] {
        for target in [token.as_str(), "nope"] {
            let over = [("x-relay-token", ""), ("authorization", bad)];
            assert_eq!(push(&h, target, &over).await.0, StatusCode::UNAUTHORIZED);
        }
    }
    // Un serveur connu n'écrit qu'à ses propres téléphones.
    let other = signing_key(23);
    let (_, json) = register_with(&h, json!({ "applicationServerKey": public_key(&other) })).await;
    let theirs = json["token"].as_str().unwrap();
    assert_eq!(push(&h, theirs, &bare).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn un_serveur_coupe_recoit_403_avec_ou_sans_jeton_et_garde_ses_telephones() {
    let h = harness().await;
    let token = register(&h).await;
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::CREATED);
    for blocked in [public_key(&server()), super::routes::log_id(&public_key(&server()))] {
        let cut = harness_blocking(vec![blocked]).await;
        let token = register(&cut).await;
        for over in [&[][..], &[("x-relay-token", "")][..]] {
            for target in [token.as_str(), "nope"] {
                let (status, _, json) = push(&cut, target, over).await;
                assert_eq!(status, StatusCode::FORBIDDEN);
                assert_eq!(json["error"], "server blocked on this relay");
            }
        }
        assert!(cut.relay.store().get(&token).await.unwrap().is_some());
        assert!(cut.fcm.sent().is_empty());
    }
}

// --- Compteurs --------------------------------------------------------------

#[tokio::test]
async fn les_compteurs_separent_les_noms_et_les_resultats_sans_rien_dire_de_personne() {
    let h = harness().await;
    let token =
        register_on(&h, "plimail-push.example.net").await["token"].as_str().unwrap().to_string();
    let other = authorization(&server(), OTHER_ORIGIN, now() + 3600);
    let over = [("authorization", other.as_str())];
    for _ in 0..2 {
        // La signature dit le nom, même si un mandataire a réécrit `Host`.
        assert_eq!(push(&h, &token, &over).await.0, StatusCode::CREATED);
    }
    assert_eq!(push(&h, &token, &[]).await.0, StatusCode::CREATED);
    assert_eq!(push(&h, "nope", &[("x-relay-token", "")]).await.0, StatusCode::NOT_FOUND);
    h.fcm.answer(SendError::Misconfigured);
    push(&h, &token, &[]).await;

    let app = crate::metrics::router(h.relay.clone());
    let (status, _, body) = call(&app, Request::get("/metrics").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let text = String::from_utf8(body.to_vec()).unwrap();
    for line in [
        r#"relay_pushes_total{name="plimail-push.example.net",platform="fcm",result="delivered"} 2"#,
        r#"relay_pushes_total{name="push.example.org",platform="fcm",result="delivered"} 1"#,
        r#"relay_pushes_total{name="push.example.org",platform="fcm",result="misconfigured"} 1"#,
        r#"relay_pushes_total{name="other",platform="none",result="unknown"} 1"#,
        r#"relay_registrations_total{name="plimail-push.example.net",result="accepted"} 1"#,
        r#"relay_today_devices{name="plimail-push.example.net"} 1"#,
        r#"relay_today_deliveries{name="plimail-push.example.net"} 2"#,
        r#"relay_deletions_stopped{platform="fcm"} 0"#,
        "relay_registrations 1",
    ] {
        assert!(text.lines().any(|known| known == line), "{line}\n{text}");
    }
    assert!(!text.contains(&token) && !text.contains(FCM_TOKEN) && !text.contains("\"one\""));
    let public = Request::get("/metrics").body(Body::empty()).unwrap();
    assert_eq!(call(&h.app, public).await.0, StatusCode::NOT_FOUND, "not on the public port");
}

// --- Journaux ---------------------------------------------------------------

/// Compte les événements du fil courant dont le message contient `needle`.
struct Lines(&'static str, Arc<std::sync::atomic::AtomicUsize>);

impl tracing::Subscriber for Lines {
    fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
        true
    }
    fn new_span(&self, _: &tracing::span::Attributes<'_>) -> tracing::span::Id {
        tracing::span::Id::from_u64(1)
    }
    fn record(&self, _: &tracing::span::Id, _: &tracing::span::Record<'_>) {}
    fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}
    fn event(&self, event: &tracing::Event<'_>) {
        struct Message<'a>(&'a Lines);
        impl tracing::field::Visit for Message<'_> {
            fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
                if field.name() == "message" && format!("{value:?}").contains(self.0.0) {
                    self.0.1.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
        }
        event.record(&mut Message(self));
    }
    fn enter(&self, _: &tracing::span::Id) {}
    fn exit(&self, _: &tracing::span::Id) {}
}

#[tokio::test]
async fn les_refus_d_une_adresse_ecrivent_vingt_lignes_par_minute_au_plus() {
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let _guard = tracing::subscriber::set_default(Lines("instance token refused", count.clone()));
    let h = harness().await;
    for _ in 0..200 {
        let (status, _, _) = push(&h, "nope", &[("x-relay-token", "")]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(count.load(std::sync::atomic::Ordering::Relaxed), 20);
}
