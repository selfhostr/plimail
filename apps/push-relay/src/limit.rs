//! Quotas en mémoire, par fenêtre fixe d'une minute.
//!
//! Rien n'est écrit sur disque : un redémarrage remet les compteurs à zéro, ce
//! qui suffit à freiner un client trop bavard sans garder trace de qui que ce
//! soit. Le nombre de clés suivies est borné pour que la mémoire le soit aussi.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Nombre maximal de clés suivies par quota.
const MAX_KEYS: usize = 100_000;

/// Un quota : `limit` requêtes par `window` et par clé ; 0 le désactive.
pub struct RateLimiter {
    limit: u32,
    window: Duration,
    /// Table pleine de clés actives : refuser les nouvelles (défaut), ou les laisser passer sans les compter.
    open_when_full: bool,
    state: Mutex<State>,
}

struct State {
    windows: HashMap<String, (Instant, u32)>,
    last_sweep: Instant,
}

impl RateLimiter {
    pub fn per_minute(limit: u32) -> Self {
        Self::new(limit, Duration::from_secs(60))
    }

    pub fn new(limit: u32, window: Duration) -> Self {
        let state = State { windows: HashMap::new(), last_sweep: Instant::now() };
        Self { limit, window, open_when_full: false, state: Mutex::new(state) }
    }

    /// Pour une route où d'autres bornes tiennent : cent mille adresses actives ne ferment pas la porte aux autres.
    pub fn open_when_full(mut self) -> Self {
        self.open_when_full = true;
        self
    }

    /// Compte une requête pour `key`. `Err(secondes)` si le quota est atteint,
    /// avec le délai avant la prochaine fenêtre.
    pub fn check(&self, key: &str) -> Result<(), u64> {
        self.check_at(key, Instant::now())
    }

    fn check_at(&self, key: &str, now: Instant) -> Result<(), u64> {
        if self.limit == 0 {
            return Ok(());
        }
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let window = self.window;
        if now.duration_since(state.last_sweep) >= window {
            state.windows.retain(|_, (start, _)| now.duration_since(*start) < window);
            state.last_sweep = now;
        }
        if !state.windows.contains_key(key) && state.windows.len() >= MAX_KEYS {
            if self.open_when_full {
                return Ok(());
            }
            // Table pleine de clés encore actives : on refuse plutôt que de
            // laisser la mémoire grossir sans fin.
            return Err(window.as_secs().max(1));
        }
        let entry = state.windows.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        if entry.1 >= self.limit {
            let left = window.saturating_sub(now.duration_since(entry.0));
            return Err(left.as_secs().max(1));
        }
        entry.1 += 1;
        Ok(())
    }
}

/// En dessous, un membre n'est jamais tenu pour gourmand.
const MODEST: u32 = 10;

/// Un quota par minute et par groupe, que personne ne peut prendre seul. Tant
/// que nul n'abuse, le groupe entier dispose de tout, comme avec un quota
/// simple. Un membre n'est refusé que si le budget se fait rare et qu'il a
/// pris nettement plus que les autres :
/// - la moitié prise, s'il en a déjà le quart du total à lui seul ;
/// - les trois quarts pris (neuf dixièmes pour un envoi urgent), s'il a quatre
///   fois ce que les autres ont en moyenne.
///
/// Un envoi silencieux (`low`) cède dès les trois quarts. Un envoi urgent
/// (`high`) a une réserve d'un dixième au-dessus du quota. 0 le désactive.
pub struct FairLimiter {
    limit: u32,
    groups: Mutex<HashMap<String, Group>>,
}

struct Group {
    start: Instant,
    total: u32,
    members: HashMap<String, u32>,
}

/// L'en-tête `Urgency` (RFC 8030), pour ce qui compte ici.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Urgency {
    Low,
    Normal,
    High,
}

impl Urgency {
    pub fn of(header: Option<&str>) -> Self {
        match header.map(str::to_ascii_lowercase).as_deref() {
            Some("very-low" | "low") => Self::Low,
            Some("high") => Self::High,
            _ => Self::Normal,
        }
    }
}

impl FairLimiter {
    pub fn per_minute(limit: u32) -> Self {
        Self { limit, groups: Mutex::default() }
    }

    pub fn limit(&self) -> u32 {
        self.limit
    }

    /// Compte un envoi de `member`. `Err(secondes)` s'il est refusé, avec le
    /// délai avant la prochaine fenêtre. Les groupes sont peu nombreux : les
    /// instances du relais.
    pub fn check(&self, group: &str, member: &str, urgency: Urgency) -> Result<(), u64> {
        self.check_at(group, member, urgency, Instant::now())
    }

    fn check_at(
        &self,
        group: &str,
        member: &str,
        urgency: Urgency,
        now: Instant,
    ) -> Result<(), u64> {
        if self.limit == 0 {
            return Ok(());
        }
        let window = Duration::from_secs(60);
        let new = || Group { start: now, total: 0, members: HashMap::new() };
        let mut groups = self.groups.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let group = groups.entry(group.to_string()).or_insert_with(new);
        if now.duration_since(group.start) >= window {
            *group = new();
        }
        if !self.allows(group, member, urgency) {
            let left = window.saturating_sub(now.duration_since(group.start));
            return Err(left.as_millis().div_ceil(1000).max(1) as u64);
        }
        group.total += 1;
        *group.members.entry(member.to_string()).or_insert(0) += 1;
        Ok(())
    }

    fn allows(&self, group: &Group, member: &str, urgency: Urgency) -> bool {
        let (limit, total) = (u64::from(self.limit), u64::from(group.total));
        let reserve = if urgency == Urgency::High { limit / 10 } else { 0 };
        if total >= limit + reserve {
            return false;
        }
        let used = u64::from(group.members.get(member).copied().unwrap_or(0));
        if used >= (limit / 4).max(MODEST.into()) && total * 2 >= limit {
            return false;
        }
        let scarce = total * 4 >= limit * 3;
        if scarce && urgency == Urgency::Low {
            return false;
        }
        let others = group.members.len() as u64 - u64::from(used > 0);
        // used >= 4 * moyenne des autres, sans division.
        let ahead = used >= MODEST.into() && used * others >= 4 * (total - used);
        let short = if urgency == Urgency::High { total * 10 >= limit * 9 } else { scarce };
        !(ahead && short)
    }
}

/// Le réseau /48 autour d'une clé `ip_key` IPv6, `None` pour le reste : un
/// même abonné peut recevoir 65 536 /64.
pub fn network_of(key: &str) -> Option<String> {
    let prefix = key.strip_suffix("::/64")?;
    let mut parts = prefix.splitn(4, ':');
    let (a, b, c) = (parts.next()?, parts.next()?, parts.next()?);
    Some(format!("{a}:{b}:{c}::/48"))
}

/// Clé de quota d'une adresse IP. Une IPv6 compte par préfixe /64 : un seul
/// abonné en a souvent des milliards à sa disposition.
pub fn ip_key(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let s = v6.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_quota_bloque_puis_se_renouvelle() {
        let limiter = RateLimiter::new(2, Duration::from_secs(60));
        let start = Instant::now();
        assert_eq!(limiter.check_at("a", start), Ok(()));
        assert_eq!(limiter.check_at("a", start), Ok(()));
        let blocked = limiter.check_at("a", start + Duration::from_secs(10));
        assert_eq!(blocked, Err(50));
        // Une autre clé a son propre compteur.
        assert_eq!(limiter.check_at("b", start), Ok(()));
        // Fenêtre suivante.
        assert_eq!(limiter.check_at("a", start + Duration::from_secs(61)), Ok(()));
    }

    #[test]
    fn une_table_pleine_refuse_ou_laisse_passer_selon_le_quota() {
        let now = Instant::now();
        for (limiter, expected) in [
            (RateLimiter::per_minute(1), Err(60)),
            (RateLimiter::per_minute(1).open_when_full(), Ok(())),
        ] {
            for i in 0..MAX_KEYS {
                assert_eq!(limiter.check_at(&i.to_string(), now), Ok(()));
            }
            assert_eq!(limiter.check_at("new", now), expected);
            assert!(limiter.check_at("0", now).is_err(), "a counted key stays limited");
        }
    }

    /// Une minute d'un groupe : chaque message part à tous les appareils. Rend ce qui est accepté.
    fn minute(
        limiter: &FairLimiter,
        start: Instant,
        devices: usize,
        messages: u64,
        every: u64,
    ) -> u32 {
        let mut taken = 0;
        for message in 0..messages {
            let now = start + Duration::from_secs(message * every);
            for device in 0..devices {
                let device = format!("device-{device}");
                taken += u32::from(limiter.check_at("one", &device, Urgency::High, now).is_ok());
            }
        }
        taken
    }

    #[test]
    fn une_equipe_qui_n_abuse_pas_dispose_de_tout_le_budget() {
        let start = Instant::now();
        // 50 personnes, 2 appareils chacune, un message toutes les 4 s : 1 500 demandes, tout le budget et la réserve.
        assert_eq!(minute(&FairLimiter::per_minute(600), start, 100, 15, 4), 660);
        // 200 personnes, un appareil chacune, trois messages dans la minute : tout passe.
        assert_eq!(minute(&FairLimiter::per_minute(600), start, 200, 3, 15), 600);
        // Quelques personnes qui parlent beaucoup, à parts égales : tout aussi.
        assert_eq!(minute(&FairLimiter::per_minute(600), start, 20, 30, 1), 600);
        // Sans urgence, la limite est celle d'avant, tout entière.
        let limiter = FairLimiter::per_minute(600);
        let taken = (0..1500)
            .filter(|i| {
                let device = (i % 100).to_string();
                limiter.check_at("one", &device, Urgency::Normal, start).is_ok()
            })
            .count();
        assert_eq!(taken, 600);
    }

    #[test]
    fn un_membre_seul_ne_prend_pas_la_place_des_autres() {
        let limiter = FairLimiter::per_minute(600);
        let now = Instant::now();
        let greedy = |tries: u32| {
            (0..tries)
                .filter(|_| limiter.check_at("one", "greedy", Urgency::High, now).is_ok())
                .count()
        };
        assert_eq!(greedy(5000), 300, "half of it at most, while nobody else sends");
        for message in 0..3 {
            for device in 0..100 {
                let device = format!("other-{device}");
                assert!(
                    limiter.check_at("one", &device, Urgency::High, now).is_ok(),
                    "{message} {device}"
                );
            }
            assert_eq!(greedy(1000), 0);
        }
        assert!(limiter.check_at("two", "greedy", Urgency::High, now).is_ok(), "another group");
        assert_eq!(limiter.check_at("one", "greedy", Urgency::High, now), Err(60));
        let later = now + Duration::from_millis(59_500);
        assert_eq!(limiter.check_at("one", "greedy", Urgency::High, later), Err(1));
        let next = now + Duration::from_secs(60);
        assert!(limiter.check_at("one", "greedy", Urgency::High, next).is_ok(), "next window");
        let off = FairLimiter::per_minute(0);
        assert!((0..1000).all(|_| off.check_at("one", "a", Urgency::Low, now).is_ok()));
    }

    #[test]
    fn un_envoi_silencieux_cede_d_abord_et_un_urgent_a_une_reserve() {
        let limiter = FairLimiter::per_minute(100);
        let now = Instant::now();
        let take = |urgency: Urgency| {
            (0..500)
                .filter(|i| limiter.check_at("one", &(i % 50).to_string(), urgency, now).is_ok())
                .count()
        };
        assert_eq!(take(Urgency::Low), 75);
        assert_eq!(take(Urgency::Normal), 25);
        assert_eq!(take(Urgency::High), 10);
        assert_eq!(Urgency::of(Some("Very-Low")), Urgency::Low);
        assert_eq!(Urgency::of(Some("HIGH")), Urgency::High);
        assert_eq!(Urgency::of(None), Urgency::Normal);
    }

    #[test]
    fn le_reseau_d_une_ipv6_est_son_48() {
        let key = |ip: &str| ip_key(ip.parse().unwrap());
        assert_eq!(network_of(&key("2001:db8:1:2::1")).as_deref(), Some("2001:db8:1::/48"));
        assert_eq!(network_of(&key("2001:db8:1:3::1")), network_of(&key("2001:db8:1:2::1")));
        assert_ne!(network_of(&key("2001:db8:2:2::1")), network_of(&key("2001:db8:1:2::1")));
        assert_eq!(network_of(&key("::1")).as_deref(), Some("0:0:0::/48"));
        assert_eq!(network_of(&key("203.0.113.7")), None);
        assert_eq!(network_of("unknown"), None);
    }

    #[test]
    fn zero_desactive_le_quota() {
        let limiter = RateLimiter::per_minute(0);
        for _ in 0..1000 {
            assert_eq!(limiter.check("a"), Ok(()));
        }
    }

    #[test]
    fn une_ipv6_compte_par_prefixe() {
        let a: IpAddr = "2001:db8:1:2:aaaa::1".parse().unwrap();
        let b: IpAddr = "2001:db8:1:2:bbbb::9".parse().unwrap();
        assert_eq!(ip_key(a), ip_key(b));
        let mapped: IpAddr = "::ffff:203.0.113.7".parse().unwrap();
        assert_eq!(ip_key(mapped), "203.0.113.7");
    }
}
