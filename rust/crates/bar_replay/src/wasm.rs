//! Stateless WASM scenario runner over [`ReplayEngine`].
//!
//! Browsers have no filesystem or terminal, so the scenario is fully
//! data-driven: bars and the legacy comma-separated command batch
//! (`b`/`s`/`c`/`n`/`stats`/`q`, see `ReplayEngine::execute_batch`) come in
//! as JSON, and the engine's JSON summary (`summary::render_json`) goes
//! back out. This is the deterministic core a BacktestLab-style UI can
//! drive bar-by-bar by re-running growing command batches; the manual
//! replay UI itself stays in TS.

use crate::{Bar, ReplayEngine};
use serde_json::Value;
use wasm_bindgen::prelude::*;

/// Parse bars from a JSON array of `{time, open, high, low, close}` objects.
/// (`Bar` itself only derives `Serialize` upstream, so parsing lives here
/// to keep the vendored engine sources byte-identical to the root crate.)
fn parse_bars(json: &str) -> Result<Vec<Bar>, String> {
    let value: Value =
        serde_json::from_str(json).map_err(|e| format!("bar_replay: invalid bars JSON: {e}"))?;
    let arr = value
        .as_array()
        .ok_or_else(|| "bar_replay: bars JSON must be an array".to_string())?;
    let mut bars = Vec::with_capacity(arr.len());
    for (i, item) in arr.iter().enumerate() {
        let get_f64 = |key: &str| -> Result<f64, String> {
            item.get(key)
                .and_then(Value::as_f64)
                .ok_or_else(|| format!("bar_replay: bars[{i}] missing numeric `{key}`"))
        };
        let time = item
            .get("time")
            .and_then(Value::as_i64)
            .ok_or_else(|| format!("bar_replay: bars[{i}] missing integer `time`"))?;
        bars.push(Bar {
            time,
            open: get_f64("open")?,
            high: get_f64("high")?,
            low: get_f64("low")?,
            close: get_f64("close")?,
        });
    }
    Ok(bars)
}

/// Run one deterministic scenario and return the engine's JSON summary
/// (plus any command warnings under a `warnings` key added by the caller).
pub fn run_scenario(
    symbol: &str,
    initial_balance: f64,
    bars: &[Bar],
    commands: &str,
    lots: f64,
) -> Value {
    let mut engine = ReplayEngine::new(symbol.to_string(), initial_balance, bars.to_vec());
    let warnings = engine.execute_batch(commands, lots);
    let mut summary = crate::summary::render_json(&engine);
    summary["warnings"] = serde_json::json!(warnings);
    summary
}

/// `run_scenario` over JSON inputs, for JS callers.
#[wasm_bindgen]
pub fn run_scenario_json(
    symbol: &str,
    initial_balance: f64,
    bars_json: &str,
    commands: &str,
    lots: f64,
) -> Result<String, JsValue> {
    let bars = parse_bars(bars_json).map_err(|e| JsValue::from_str(&e))?;
    let summary = run_scenario(symbol, initial_balance, &bars, commands, lots);
    serde_json::to_string(&summary).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_bars() -> Vec<Bar> {
        // 26 bars, close = 1.00 + i*0.01. The engine starts at bar index
        // DEFAULT_START_INDEX (20), so a buy opens at close(20) = 1.20.
        (0..26)
            .map(|i| {
                let close = 1.0 + i as f64 * 0.01;
                Bar {
                    time: i as i64 * 3600,
                    open: close,
                    high: close,
                    low: close,
                    close,
                }
            })
            .collect()
    }

    #[test]
    fn scenario_buy_hold_close() {
        // Buy 0.1 lot at bar20 close (1.20), advance 3 bars (1.23), close:
        // (1.23 - 1.20) * 0.1 * 100_000 = 300.
        let summary = run_scenario("EURUSD", 10_000.0, &fixture_bars(), "b,n,n,n,c", 0.1);
        assert_eq!(summary["final_balance"], serde_json::json!(10300.0));
        assert_eq!(summary["trades"][0]["pnl"], serde_json::json!(300.0));
        assert_eq!(summary["open_position"], Value::Null);
    }

    #[test]
    fn scenario_rejects_bad_bars() {
        assert!(parse_bars("[{\"time\":0}]").is_err());
        assert!(parse_bars("{}").is_err());
    }
}
