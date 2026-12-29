//! Nouveaux essais vers APNs/FCM.
//!
//! Un envoi, puis un autre après un échec passager (429, 5xx, réseau, jeton
//! du relais refusé) au bout d'une attente exponentielle avec gigue :
//! base·2^n, au moins la moitié, plafonnée à `max`. Le `Retry-After` du
//! service l'emporte s'il est plus long ; au-delà de `max`, ou si le budget
//! est épuisé, on rend la main à l'instance. Appareil disparu et autres refus
//! reviennent tout de suite.

use std::time::{Duration, Instant};

use crate::fcm::{Outgoing, PushSender, SendError};

#[derive(Debug, Clone, Copy)]
pub struct Backoff {
    /// Essais en tout, le premier compris.
    pub attempts: u32,
    pub base: Duration,
    /// Aucune attente n'est plus longue ; un `Retry-After` au-delà revient à
    /// l'expéditeur.
    pub max: Duration,
    /// Aucun nouvel essai ne part après ce délai depuis le premier :
    /// l'instance attend la réponse.
    pub budget: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Self {
            attempts: 3,
            base: Duration::from_millis(500),
            max: Duration::from_millis(4000),
            budget: Duration::from_millis(15_000),
        }
    }
}

/// Résultat d'un envoi après ses éventuels nouveaux essais.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub result: Result<(), SendError>,
    pub attempts: u32,
    /// L'application qui a pris le message d'un enregistrement qui n'en nommait aucune (APNs, plusieurs apps).
    pub found: Option<String>,
}

/// Vrai pour un échec qui vaut un nouvel essai.
pub fn retryable(error: &SendError) -> bool {
    matches!(error, SendError::Unavailable { .. } | SendError::Internal)
}

/// Attente avant l'essai suivant (`attempt` : numéro de l'essai qui vient
/// d'échouer, à partir de 1), `random` dans [0, 1].
pub fn wait(backoff: &Backoff, attempt: u32, random: f64, retry_after: Option<u64>) -> Duration {
    let base = backoff.base.as_millis() as f64;
    let exp = (base * 2f64.powi(attempt as i32 - 1)).min(backoff.max.as_millis() as f64);
    let jittered = (exp / 2.0 + random * exp / 2.0).round();
    let hinted = retry_after.map_or(0.0, |seconds| seconds as f64 * 1000.0);
    Duration::from_millis(jittered.max(hinted) as u64)
}

/// Envoie, et réessaie selon `backoff`.
pub async fn send_with_backoff(
    sender: &dyn PushSender,
    message: &Outgoing<'_>,
    backoff: &Backoff,
) -> Outcome {
    let start = Instant::now();
    let mut attempt = 1;
    loop {
        let sent = sender.send_found(message).await;
        let (result, found) = match sent {
            Ok(found) => (Ok(()), found),
            Err(error) => (Err(error), None),
        };
        let Err(error) = result else {
            return Outcome { result, attempts: attempt, found };
        };
        if !retryable(&error) || attempt >= backoff.attempts {
            return Outcome { result, attempts: attempt, found: None };
        }
        let retry_after = match error {
            SendError::Unavailable { retry_after, .. } => retry_after,
            _ => None,
        };
        let pause = wait(backoff, attempt, rand::random::<f64>(), retry_after);
        if pause > backoff.max || start.elapsed() + pause > backoff.budget {
            return Outcome { result, attempts: attempt, found: None };
        }
        tokio::time::sleep(pause).await;
        attempt += 1;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;

    use super::*;

    struct Scripted {
        answers: Mutex<Vec<Result<(), SendError>>>,
    }

    impl Scripted {
        fn new(mut answers: Vec<Result<(), SendError>>) -> Self {
            answers.reverse();
            Self { answers: Mutex::new(answers) }
        }
    }

    #[async_trait]
    impl PushSender for Scripted {
        async fn send(&self, _: &Outgoing<'_>) -> Result<(), SendError> {
            self.answers.lock().unwrap().pop().unwrap_or(Ok(()))
        }
    }

    fn message() -> Outgoing<'static> {
        Outgoing {
            token: "t",
            body: &[],
            urgency: "normal",
            ttl_secs: 60,
            topic: None,
            sandbox: false,
            bundle_id: None,
            clear_badge: false,
        }
    }

    const BUSY: SendError = SendError::Unavailable { retry_after: None, throttled: false };

    /// Attentes sans gigue : 500 puis 1000 ms.
    #[test]
    fn l_attente_double_et_respecte_le_retry_after() {
        let b = Backoff::default();
        assert_eq!(wait(&b, 1, 1.0, None), Duration::from_millis(500));
        assert_eq!(wait(&b, 2, 1.0, None), Duration::from_millis(1000));
        assert_eq!(wait(&b, 2, 0.0, None), Duration::from_millis(500));
        assert_eq!(wait(&b, 9, 1.0, None), Duration::from_millis(4000), "capped");
        assert_eq!(wait(&b, 1, 1.0, Some(3)), Duration::from_millis(3000));
        assert_eq!(wait(&b, 1, 1.0, Some(120)), Duration::from_millis(120_000));
    }

    #[tokio::test(start_paused = true)]
    async fn une_panne_passagere_est_reessayee_puis_remise() {
        let sender = Scripted::new(vec![Err(BUSY), Err(BUSY)]);
        let outcome = send_with_backoff(&sender, &message(), &Backoff::default()).await;
        assert_eq!(outcome, Outcome { result: Ok(()), attempts: 3, found: None });
    }

    #[tokio::test(start_paused = true)]
    async fn trois_echecs_rendent_le_dernier() {
        let sender = Scripted::new(vec![Err(BUSY), Err(BUSY), Err(BUSY), Ok(())]);
        let outcome = send_with_backoff(&sender, &message(), &Backoff::default()).await;
        assert_eq!(outcome, Outcome { result: Err(BUSY), attempts: 3, found: None });
    }

    #[tokio::test(start_paused = true)]
    async fn un_refus_definitif_ou_un_long_retry_after_revient_tout_de_suite() {
        let sender = Scripted::new(vec![Err(SendError::Rejected)]);
        let outcome = send_with_backoff(&sender, &message(), &Backoff::default()).await;
        assert_eq!(outcome.attempts, 1);
        let gone = Scripted::new(vec![Err(SendError::Gone)]);
        assert_eq!(send_with_backoff(&gone, &message(), &Backoff::default()).await.attempts, 1);
        let long = SendError::Unavailable { retry_after: Some(120), throttled: true };
        let sender = Scripted::new(vec![Err(long)]);
        let outcome = send_with_backoff(&sender, &message(), &Backoff::default()).await;
        assert_eq!(outcome, Outcome { result: Err(long), attempts: 1, found: None });
    }
}
