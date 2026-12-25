//! cTrader live-position maths, ported from `lib/ctraderPnl.ts`.
//!
//! Covers only the pure numeric core: the per-symbol contract-size table
//! and the gross live-profit calculation (price delta × contract size ×
//! lots × quote→deposit conversion). Raw wire-price scaling
//! (`toHumanPrice`, `inferDigitsFromSymbol`) stays in TS — it is spot-stream
//! parsing, not statistics maths.

/// Normalise a symbol for table lookups: uppercase, keep `[A-Z0-9]` only
/// (mirrors the TS `.toUpperCase().replace(/[^A-Z0-9]/g, '')`).
fn clean_symbol(symbol: &str) -> String {
    symbol
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

/// Standard contract size (units per 1.0 lot) for a cTrader instrument.
/// `lib/ctraderPnl.ts::getContractSize`.
pub fn contract_size(symbol: &str) -> f64 {
    let clean = clean_symbol(symbol);
    let has = |needle: &str| clean.contains(needle);
    if has("XAU") || has("GOLD") {
        return 100.0;
    }
    if has("XAG") || has("SILVER") {
        return 5000.0;
    }
    if has("BTC") || has("ETH") || has("SOL") || has("CRYPTO") {
        return 1.0;
    }
    if has("US30")
        || has("DJ30")
        || has("NAS100")
        || has("US100")
        || has("SPX500")
        || has("US500")
        || has("GER40")
        || has("GER30")
        || has("DAX")
        || has("UK100")
        || has("FTSE")
    {
        return 1.0;
    }
    if has("OIL") || has("BRENT") || has("WTI") {
        return 1000.0;
    }
    100_000.0
}

/// Gross live profit using an explicit quote→deposit conversion rate.
pub fn live_gross_profit_with_rate(
    symbol: &str,
    is_buy: bool,
    open_price: f64,
    current_price: f64,
    volume_lots: f64,
    quote_to_deposit: f64,
) -> f64 {
    let price_delta = if is_buy {
        current_price - open_price
    } else {
        open_price - current_price
    };
    price_delta * (volume_lots * contract_size(symbol)) * quote_to_deposit
}

/// Gross live profit for an open cTrader position at a human-quoted
/// current price. Mirrors the tick-calculation block of
/// `lib/ctraderPnl.ts::calculateLivePositionProfit` (conversion-rate
/// table and op order preserved).
pub fn live_gross_profit(
    symbol: &str,
    is_buy: bool,
    open_price: f64,
    current_price: f64,
    volume_lots: f64,
) -> f64 {
    let clean = clean_symbol(symbol);
    let mut quote_to_deposit = 1.0_f64;
    if clean.ends_with("JPY") {
        let usd_jpy_rate = if clean.starts_with("USD") {
            current_price
        } else {
            150.0
        };
        quote_to_deposit = if usd_jpy_rate > 0.0 {
            1.0 / usd_jpy_rate
        } else {
            1.0 / 150.0
        };
    } else if clean.ends_with("CAD") {
        quote_to_deposit = 1.0 / 1.37;
    } else if clean.ends_with("CHF") {
        quote_to_deposit = 1.0 / 0.88;
    } else if clean.ends_with("GBP") {
        quote_to_deposit = 1.30;
    } else if clean.ends_with("AUD") {
        quote_to_deposit = 0.65;
    } else if clean.ends_with("NZD") {
        quote_to_deposit = 0.60;
    }
    live_gross_profit_with_rate(
        symbol,
        is_buy,
        open_price,
        current_price,
        volume_lots,
        quote_to_deposit,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contract_size_table() {
        assert_eq!(contract_size("EURUSD"), 100_000.0);
        assert_eq!(contract_size("XAUUSD"), 100.0);
        assert_eq!(contract_size("XAGUSD"), 5000.0);
        assert_eq!(contract_size("BTCUSD"), 1.0);
        assert_eq!(contract_size("NAS100"), 1.0);
        assert_eq!(contract_size("USOIL"), 1000.0);
        assert_eq!(contract_size("eur/usd"), 100_000.0);
    }

    #[test]
    fn live_gross_matches_ts_formula() {
        // EURUSD buy, +0.0002 move, 1 lot -> $20
        let g = live_gross_profit("EURUSD", true, 1.1, 1.1002, 1.0);
        assert!((g - 20.0).abs() < 1e-9, "got {g}");
        // USDJPY sell, -0.10 move -> -0.10 * 100000 / 151.35
        let g = live_gross_profit("USDJPY", false, 151.25, 151.35, 1.0);
        assert!((g - (-0.10 * 100_000.0 / 151.35)).abs() < 1e-9, "got {g}");
    }
}
