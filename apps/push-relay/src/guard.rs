//! Garde-fou des effacements.
//!
//! Effacer une inscription est sans retour : le relais répond 410 et le serveur
//! oublie le téléphone à son tour. Apple et Google peuvent dire « disparu » de
//! tous à la fois si c'est nous qui nous trompons (mauvais projet, mauvaise
//! application, mauvaise passerelle). Deux protections s'ajoutent au tri des
//! réponses (`apns.rs`, `fcm.rs`) : un « disparu » n'est cru que d'un service
//! qui a déjà pris un message avec les mêmes identifiants, et ce compteur
//! arrête les effacements quand ils deviennent anormaux.

use std::collections::VecDeque;
use std::sync::Mutex;

const HOUR_MS: i64 = 3_600_000;
/// Heures regardées.
const WINDOW: i64 = 24;
/// Au-delà de la part libre, un effacement pour tant de remises au plus.
const DELIVERIES_PER_DELETION: u64 = 10;
/// Effacements par jour toujours permis, par plateforme.
pub const DEFAULT_FREE: u32 = 20;

#[derive(Default)]
struct State {
    /// (heure, effacements, remises), la plus récente à la fin.
    hours: VecDeque<(i64, u64, u64)>,
    stopped: bool,
}

/// Effacements de téléphones déjà servis, pour une plateforme. Une fois
/// arrêtés, ils le restent jusqu'au redémarrage : c'est à quelqu'un de voir.
pub struct DeletionGuard {
    free: u32,
    state: Mutex<State>,
}

impl DeletionGuard {
    pub fn new(free: u32) -> Self {
        Self { free, state: Mutex::default() }
    }

    fn with<T>(&self, now_ms: i64, work: impl FnOnce(&mut State) -> T) -> T {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let hour = now_ms / HOUR_MS;
        state.hours.retain(|(at, ..)| (hour - WINDOW + 1..=hour).contains(at));
        if state.hours.back().is_none_or(|(at, ..)| *at != hour) {
            state.hours.push_back((hour, 0, 0));
        }
        work(&mut state)
    }

    pub fn delivered(&self, now_ms: i64) {
        self.with(now_ms, |state| {
            if let Some((_, _, deliveries)) = state.hours.back_mut() {
                *deliveries += 1;
            }
        });
    }

    /// Compte un effacement et dit s'il est permis.
    pub fn may_delete(&self, now_ms: i64) -> bool {
        self.with(now_ms, |state| {
            if state.stopped {
                return false;
            }
            let (gone, sent) =
                state.hours.iter().fold((1, 0), |(g, s), (_, gone, sent)| (g + gone, s + sent));
            if gone > u64::from(self.free)
                && (self.free == 0 || gone * DELIVERIES_PER_DELETION > sent)
            {
                state.stopped = true;
                return false;
            }
            if let Some((_, deletions, _)) = state.hours.back_mut() {
                *deletions += 1;
            }
            true
        })
    }

    pub fn is_stopped(&self) -> bool {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).stopped
    }
}

/// Inscriptions déjà servies qu'un ménage peut effacer d'un coup : au-delà,
/// c'est plutôt l'horloge ou la base qui se trompe.
pub fn most_expired(free: u32, total: i64) -> i64 {
    if free == 0 { 0 } else { i64::from(free).max(total / 10) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;

    #[test]
    fn les_effacements_s_arretent_au_dela_du_seuil_et_ne_reprennent_pas() {
        let guard = DeletionGuard::new(20);
        for i in 0..20 {
            assert!(guard.may_delete(NOW), "{i}");
        }
        assert!(!guard.is_stopped());
        assert!(!guard.may_delete(NOW));
        assert!(guard.is_stopped());
        for _ in 0..10_000 {
            guard.delivered(NOW);
        }
        assert!(!guard.may_delete(NOW + 48 * HOUR_MS), "until the relay is restarted");
    }

    #[test]
    fn un_effacement_pour_dix_remises_est_permis_sur_un_jour() {
        let guard = DeletionGuard::new(20);
        for _ in 0..500 {
            guard.delivered(NOW);
        }
        for i in 0..50 {
            assert!(guard.may_delete(NOW + 23 * HOUR_MS), "{i}");
        }
        assert!(!guard.may_delete(NOW + 23 * HOUR_MS));
        // Vingt par jour, tous les jours, ne sont jamais anormaux.
        let slow = DeletionGuard::new(20);
        for day in 0..30 {
            for _ in 0..20 {
                assert!(slow.may_delete(NOW + day * 24 * HOUR_MS));
            }
        }
    }

    #[test]
    fn zero_interdit_tout_effacement() {
        let guard = DeletionGuard::new(0);
        for _ in 0..100 {
            guard.delivered(NOW);
        }
        assert!(!guard.may_delete(NOW));
        assert_eq!(most_expired(0, 1000), 0);
        assert_eq!(most_expired(20, 50), 20);
        assert_eq!(most_expired(20, 1000), 100);
    }
}
