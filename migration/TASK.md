# Task: fix pending-order display and trade-result notifications (JFX mobile)

Repo: jfx-mobile, branch rust-stats. Demo cTrader accounts only. Do not commit secrets.

## Bug 1: pending orders show "UNKNOWN" and "0.00" lots
On the Trade tab (components/mobile/CtraderAccountCard.tsx), Pending (2) shows each order as
"UNKNOWN / Sell Limit · 0.00 @ 0.6685" and "UNKNOWN / Sell Limit · 1.1008".
- `symbolNameFor()` falls back to 'Unknown' because pending orders carry the symbol id under a
  different field (e.g. `tradeData.symbolId`, `symbolId` as Long/string) than positions, and/or the
  symbols list does not include that id yet. Read the symbol id from every shape the order payload
  uses (order.symbolId, order.tradeData.symbolId), compare ids as numbers, and if the symbol is not
  in the loaded list, fetch it (symbol-by-id) and cache it. Never render "UNKNOWN" when an id exists;
  show the id as last resort.
- Volume shows 0.00: cTrader volume is in cents of units (volume / 100 = units; lots = units / lotSize,
  usually 100000 for FX). Orders may store volume under `tradeData.volume`. Convert to lots the same
  way open positions do, so 0.10 lot shows "0.10". Also show the side, order type (Limit/Stop), price, SL/TP if present.
- Apply the same fix anywhere else pending orders are listed or cancelled.

## Bug 2: notifications claim success when the broker rejects the order
Opening a 0.10 lot EURUSD buy on a $9.84 demo balance showed
"Position Opened (Order Executed) – Buy 0.10 EURUSD @ 1.06751 is now live." The order cannot have filled.
- Find where notifyPositionOpened / notifyOrderPlaced are called (lib/tradingNotifications.ts and the
  order-placing code). Only fire "Position Opened" after the broker confirms the fill
  (ProtoOAExecutionEvent with executionType ORDER_FILLED / position present), and only "Order Placed"
  for ORDER_ACCEPTED on pending orders.
- On ProtoOAOrderErrorEvent, ProtoOAErrorRes, ORDER_REJECTED, or a failed HTTP response, do NOT show
  success. Route the error code/description through the existing classifier (classify function near
  line 386) and show the matching error toast + error haptic.
- Extend the classifier and add notify functions as needed so each case has a clear message, e.g.:
  - NOT_ENOUGH_MONEY / insufficient margin -> "Not enough money: free margin too low for 0.10 EURUSD."
  - TRADING_BAD_VOLUME / volume above max, below min, or not a step multiple -> "Lot size not allowed: min X, max Y, step Z."
  - MARKET_CLOSED, OFF_QUOTES/NO_QUOTES, TRADING_BAD_STOPS/invalid SL/TP, POSITION_NOT_FOUND,
    ORDER_NOT_FOUND, ACCOUNT_DISABLED/trading disabled, TRADING_DISABLED for symbol, timeout.
  - Unknown errors: "Order rejected: <broker description>". Never a success message.
- Add a client-side pre-check before sending: use the symbol's minVolume, maxVolume, stepVolume and the
  account's free margin (balance/equity/leverage) to block obviously invalid orders with the same messages.
  The broker's answer stays authoritative.
- Wait for the broker response (with a timeout) instead of notifying on request send.

## Done when
- `npm run build` (or the project's typecheck/lint) passes.
- Add small unit tests for: lots conversion of order volume, symbolNameFor with tradeData.symbolId,
  and the error classifier mapping (NOT_ENOUGH_MONEY, TRADING_BAD_VOLUME, MARKET_CLOSED, unknown).
- Write a short summary of changed files in migration/RESULT.md.
