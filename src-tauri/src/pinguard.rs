//! Yerel ağdaki PIN'li uçlar için deneme sınırı.
//!
//! 4-6 haneli PIN, sınırsız denemede dakikalar içinde bulunur; kumanda ucu
//! fareyi ve klavyeyi yönettiği için bu önemli. Bir cihaz art arda farklı
//! yanlış PIN denerse bir süre doğru PIN'le bile kabul edilmez. Aynı yanlış
//! PIN'in yinelenmesi (eski sayfası açık kalan, saniyede bir soran telefon)
//! tek deneme sayılır.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Bu kadar farklı yanlış PIN'den sonra cihaz kilitlenir.
const MAX_WRONG: usize = 8;
/// Kilit, son yeni yanlış denemeden bu kadar sonra açılır.
const LOCK: Duration = Duration::from_secs(5 * 60);
/// Bellekte tutulan en uzun PIN (uzun metin göndererek bellek doldurulamasın).
const MAX_PIN_CHARS: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Ok,
    Wrong,
    /// Çok deneme yapıldı; PIN doğru olsa da kabul edilmez.
    Locked,
}

#[derive(Default)]
struct Attempts {
    wrong: Vec<String>,
    last: Option<Instant>,
}

#[derive(Default)]
pub struct PinGuard {
    devices: Mutex<HashMap<IpAddr, Attempts>>,
}

impl PinGuard {
    pub fn check(&self, ip: IpAddr, expected: &str, given: &str) -> Verdict {
        self.check_at(ip, expected, given, Instant::now())
    }

    fn check_at(&self, ip: IpAddr, expected: &str, given: &str, now: Instant) -> Verdict {
        let mut devices = self.devices.lock().unwrap_or_else(|e| e.into_inner());
        devices.retain(|_, a| a.last.is_some_and(|at| now.duration_since(at) < LOCK));
        if devices.get(&ip).is_some_and(|a| a.wrong.len() >= MAX_WRONG) {
            return Verdict::Locked;
        }
        let given = given.trim();
        if given == expected {
            devices.remove(&ip);
            return Verdict::Ok;
        }
        // Boş PIN tahmin değildir (sayfa PIN girilmeden de istek atabilir).
        if !given.is_empty() {
            let given: String = given.chars().take(MAX_PIN_CHARS).collect();
            let device = devices.entry(ip).or_default();
            if !device.wrong.contains(&given) {
                device.wrong.push(given);
                device.last = Some(now);
            }
        }
        Verdict::Wrong
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn ip(last: u8) -> IpAddr {
        IpAddr::V4(Ipv4Addr::new(192, 168, 1, last))
    }

    fn guess(guard: &PinGuard, device: IpAddr, count: usize, now: Instant) {
        for i in 0..count {
            guard.check_at(device, "123456", &format!("{i:06}"), now);
        }
    }

    #[test]
    fn many_different_pins_lock_only_that_device() {
        let guard = PinGuard::default();
        let now = Instant::now();
        guess(&guard, ip(5), MAX_WRONG, now);
        assert_eq!(
            guard.check_at(ip(5), "123456", "123456", now),
            Verdict::Locked
        );
        assert_eq!(guard.check_at(ip(6), "123456", "123456", now), Verdict::Ok);
    }

    #[test]
    fn lock_opens_after_a_while() {
        let guard = PinGuard::default();
        let now = Instant::now();
        guess(&guard, ip(5), MAX_WRONG, now);
        assert_eq!(
            guard.check_at(ip(5), "123456", "123456", now + LOCK),
            Verdict::Ok
        );
    }

    #[test]
    fn repeating_an_old_pin_or_sending_none_does_not_lock() {
        let guard = PinGuard::default();
        let now = Instant::now();
        for _ in 0..100 {
            assert_eq!(
                guard.check_at(ip(5), "123456", "654321", now),
                Verdict::Wrong
            );
            assert_eq!(guard.check_at(ip(5), "123456", "", now), Verdict::Wrong);
        }
        assert_eq!(
            guard.check_at(ip(5), "123456", " 123456 ", now),
            Verdict::Ok
        );
    }

    #[test]
    fn correct_pin_clears_earlier_typos() {
        let guard = PinGuard::default();
        let now = Instant::now();
        guess(&guard, ip(5), MAX_WRONG - 1, now);
        assert_eq!(guard.check_at(ip(5), "123456", "123456", now), Verdict::Ok);
        guess(&guard, ip(5), MAX_WRONG - 1, now);
        assert_eq!(guard.check_at(ip(5), "123456", "123456", now), Verdict::Ok);
    }
}
