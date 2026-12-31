//! Pure cache-eviction, TTL expiration, and stale-key pruning logic for JFX Mobile.
//!
//! Runtime garbage collection (V8 in WebView, ART on Android) and browser I/O
//! (`localStorage`, WebSockets) remain in their respective hosts; this crate
//! implements the deterministic eviction and pruning policies.

use serde::{Deserialize, Serialize};

#[cfg(target_arch = "wasm32")]
pub mod wasm;

/// A cache entry key paired with a numeric timestamp (ms since epoch).
/// Used for both TTL `expires_at` and LRU `last_access` checks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimedKey {
    pub key: String,
    pub at: f64,
}

/// Returns all keys whose `expires_at` timestamp is strictly earlier than `now_ms`.
/// Mirrors `MemoryCache.prune()` in `lib/cacheService.ts`.
pub fn ttl_expired_keys(entries: &[TimedKey], now_ms: f64) -> Vec<String> {
    entries
        .iter()
        .filter(|e| now_ms > e.at)
        .map(|e| e.key.clone())
        .collect()
}

/// When `current_size >= max_entries` and `incoming_key` is not already present,
/// returns the oldest key (first in insertion order) to evict.
/// Mirrors `MemoryCache.set()` eviction in `lib/cacheService.ts`.
pub fn select_memory_eviction_key(
    keys_in_order: &[String],
    max_entries: usize,
    incoming_key: &str,
) -> Option<String> {
    if keys_in_order.len() < max_entries {
        return None;
    }
    if keys_in_order.iter().any(|k| k == incoming_key) {
        return None;
    }
    keys_in_order.first().cloned()
}

/// Selects the oldest quarter (at least 1) of stored candle keys excluding `keep_key`.
/// Mirrors `evictLRUExcept()` in `lib/candleStore.ts`.
pub fn select_candle_lru_quarter(entries: &[TimedKey], keep_key: &str) -> Vec<String> {
    let mut candidates: Vec<&TimedKey> = entries.iter().filter(|e| e.key != keep_key).collect();
    if candidates.is_empty() {
        return Vec::new();
    }
    candidates.sort_by(|a, b| a.at.partial_cmp(&b.at).unwrap_or(std::cmp::Ordering::Equal));
    let count = (candidates.len() / 4).max(1).min(candidates.len());
    candidates
        .into_iter()
        .take(count)
        .map(|e| e.key.clone())
        .collect()
}

/// Selects the oldest keys exceeding `max_keys` to bring the candle store back within budget.
/// Mirrors `enforceKeyBudget()` in `lib/candleStore.ts`.
pub fn select_candle_budget_excess(entries: &[TimedKey], max_keys: usize) -> Vec<String> {
    if entries.len() <= max_keys {
        return Vec::new();
    }
    let mut ordered: Vec<&TimedKey> = entries.iter().collect();
    ordered.sort_by(|a, b| a.at.partial_cmp(&b.at).unwrap_or(std::cmp::Ordering::Equal));
    let excess = entries.len() - max_keys;
    ordered
        .into_iter()
        .take(excess)
        .map(|e| e.key.clone())
        .collect()
}

/// Checks if a byte slice matches `YYYY-MM-DD`.
fn is_iso_day(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 {
        return false;
    }
    b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

/// Selects stale per-day stat keys (`<stats_prefix>...YYYY-MM-DD`) older than
/// `stats_cutoff_day` (`YYYY-MM-DD`).
/// Mirrors the stats-key branch of `pruneLockLocalStorage()` in `lib/tradingLocks.ts`.
pub fn select_stale_lock_stat_keys(
    keys: &[String],
    stats_prefix: &str,
    stats_cutoff_day: &str,
) -> Vec<String> {
    keys.iter()
        .filter(|key| {
            if !key.starts_with(stats_prefix) || key.len() < 10 {
                return false;
            }
            let day = &key[key.len() - 10..];
            is_iso_day(day) && day < stats_cutoff_day
        })
        .cloned()
        .collect()
}

/// Extracts the ISO timestamp portion from a lock-change notice key:
/// `<notice_prefix>:<portfolioId>:<rule>:<requestedAt ISO>`.
pub fn extract_notice_timestamp<'a>(key: &'a str, notice_prefix: &str) -> Option<&'a str> {
    if !key.starts_with(notice_prefix) {
        return None;
    }
    let after_prefix = key.get(notice_prefix.len() + 1..)?;
    let i1 = after_prefix.find(':')?;
    let rest = after_prefix.get(i1 + 1..)?;
    let i2 = rest.find(':')?;
    let ts = rest.get(i2 + 1..)?;
    if ts.is_empty() {
        None
    } else {
        Some(ts)
    }
}

/// Selects lock-change notice keys whose parsed timestamp (supplied by the host
/// in `notice_entries`) is strictly older than `notice_cutoff_ms`.
/// Mirrors the notice-key branch of `pruneLockLocalStorage()` in `lib/tradingLocks.ts`.
pub fn select_stale_notice_keys(notice_entries: &[TimedKey], notice_cutoff_ms: f64) -> Vec<String> {
    notice_entries
        .iter()
        .filter(|e| e.at.is_finite() && e.at < notice_cutoff_ms)
        .map(|e| e.key.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tk(key: &str, at: f64) -> TimedKey {
        TimedKey {
            key: key.to_string(),
            at,
        }
    }

    #[test]
    fn ttl_expiration_removes_only_expired_keys() {
        let entries = vec![tk("a", 100.0), tk("b", 200.0), tk("c", 300.0)];
        assert_eq!(ttl_expired_keys(&entries, 200.0), vec!["a"]);
        assert_eq!(ttl_expired_keys(&entries, 250.0), vec!["a", "b"]);
        assert!(ttl_expired_keys(&entries, 50.0).is_empty());
    }

    #[test]
    fn memory_eviction_respects_capacity_and_existing_keys() {
        let keys = vec!["k1".to_string(), "k2".to_string()];
        assert_eq!(select_memory_eviction_key(&keys, 3, "k3"), None);
        assert_eq!(select_memory_eviction_key(&keys, 2, "k1"), None);
        assert_eq!(
            select_memory_eviction_key(&keys, 2, "k3"),
            Some("k1".to_string())
        );
    }

    #[test]
    fn candle_lru_quarter_evicts_oldest_quarter_except_keep_key() {
        let entries = vec![
            tk("keep", 1.0),
            tk("s1", 10.0),
            tk("s2", 20.0),
            tk("s3", 30.0),
            tk("s4", 40.0),
            tk("s5", 50.0),
            tk("s6", 60.0),
            tk("s7", 70.0),
            tk("s8", 80.0),
        ];
        // 8 candidates / 4 = 2 oldest (s1, s2), never "keep"
        assert_eq!(select_candle_lru_quarter(&entries, "keep"), vec!["s1", "s2"]);
    }

    #[test]
    fn candle_lru_quarter_evicts_at_least_one_when_candidates_exist() {
        let entries = vec![tk("keep", 1.0), tk("old", 5.0), tk("new", 9.0)];
        assert_eq!(select_candle_lru_quarter(&entries, "keep"), vec!["old"]);
        assert!(select_candle_lru_quarter(&[tk("keep", 1.0)], "keep").is_empty());
    }

    #[test]
    fn candle_budget_excess_drops_oldest_over_limit() {
        let entries = vec![tk("c", 30.0), tk("a", 10.0), tk("b", 20.0), tk("d", 40.0)];
        assert_eq!(select_candle_budget_excess(&entries, 2), vec!["a", "b"]);
        assert!(select_candle_budget_excess(&entries, 4).is_empty());
        assert!(select_candle_budget_excess(&entries, 10).is_empty());
    }

    #[test]
    fn stale_lock_stat_keys_prunes_only_older_iso_days() {
        let keys = vec![
            "jfx_lock_stats_p1_2026-12-01".to_string(),
            "jfx_lock_stats_p1_2026-12-20".to_string(),
            "jfx_lock_stats_p1_2026-12-29".to_string(),
            "jfx_lock_stats_p1_bad".to_string(),
            "other_2020-01-01".to_string(),
        ];
        assert_eq!(
            select_stale_lock_stat_keys(&keys, "jfx_lock_stats_", "2026-12-22"),
            vec![
                "jfx_lock_stats_p1_2026-12-01",
                "jfx_lock_stats_p1_2026-12-20"
            ]
        );
    }

    #[test]
    fn notice_timestamp_extraction_handles_iso_colons() {
        let key = "jfx_lock_notice:p1:maxTrades:2026-12-01T12:34:56.789Z";
        assert_eq!(
            extract_notice_timestamp(key, "jfx_lock_notice"),
            Some("2026-12-01T12:34:56.789Z")
        );
    }

    #[test]
    fn stale_notice_keys_prunes_strictly_older_timestamps() {
        let entries = vec![tk("old", 1000.0), tk("edge", 2000.0), tk("new", 3000.0)];
        assert_eq!(select_stale_notice_keys(&entries, 2000.0), vec!["old"]);
    }
}
