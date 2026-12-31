use wasm_bindgen::prelude::*;

use crate::{
    select_candle_budget_excess, select_candle_lru_quarter, select_memory_eviction_key,
    select_stale_lock_stat_keys, select_stale_notice_keys, ttl_expired_keys, TimedKey,
};

#[wasm_bindgen]
pub fn ttl_expired_keys_json(entries_json: &str, now_ms: f64) -> Result<String, JsValue> {
    let entries: Vec<TimedKey> =
        serde_json::from_str(entries_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let out = ttl_expired_keys(&entries, now_ms);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn select_memory_eviction_key_json(
    keys_json: &str,
    max_entries: usize,
    incoming_key: &str,
) -> Result<String, JsValue> {
    let keys: Vec<String> =
        serde_json::from_str(keys_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let out = select_memory_eviction_key(&keys, max_entries, incoming_key);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn select_candle_lru_quarter_json(entries_json: &str, keep_key: &str) -> Result<String, JsValue> {
    let entries: Vec<TimedKey> =
        serde_json::from_str(entries_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let out = select_candle_lru_quarter(&entries, keep_key);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn select_candle_budget_excess_json(
    entries_json: &str,
    max_keys: usize,
) -> Result<String, JsValue> {
    let entries: Vec<TimedKey> =
        serde_json::from_str(entries_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let out = select_candle_budget_excess(&entries, max_keys);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn select_stale_lock_stat_keys_json(
    keys_json: &str,
    stats_prefix: &str,
    stats_cutoff_day: &str,
) -> Result<String, JsValue> {
    let keys: Vec<String> =
        serde_json::from_str(keys_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let out = select_stale_lock_stat_keys(&keys, stats_prefix, stats_cutoff_day);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn select_stale_notice_keys_json(
    notice_entries_json: &str,
    notice_cutoff_ms: f64,
) -> Result<String, JsValue> {
    let entries: Vec<TimedKey> =
        serde_json::from_str(notice_entries_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let out = select_stale_notice_keys(&entries, notice_cutoff_ms);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}
