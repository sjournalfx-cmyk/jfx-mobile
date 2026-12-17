# RESULT — pending-order display + trade-result notifications

Branch: `rust-stats`. Demo cTrader accounts only; no secrets touched.

## Bug 1 — pending orders showed "UNKNOWN" and 0.00 lots

Root cause: reconcile orders nest `symbolId`/`volume`/`tradeSide`/`orderType`
under `tradeData` (like positions), but `mapReconcileOrders` and the display
code only read flat fields — so symbol id was `undefined` ("Unknown"), volume
was 0, and side defaulted to Sell.

- `lib/ctraderOrders.ts` (new): shared pure helpers — `extractSymbolId`
  (flat, `tradeData.symbolId`, numeric `symbol`; ids compared as numbers),
  `symbolNameFor` (text name → loaded symbol → `#id`, never "UNKNOWN" when an
  id exists), `ctraderVolumeToLots` / `orderVolumeLots` (cents-of-units →
  lots, reads `tradeData.volume`, accepts already-normalized lots),
  `describePendingOrder` (side, Limit/Stop type, lots, scaled trigger price,
  SL/TP), wire-price scaling, and broker-outcome parsing
  (`resolveOrderOutcome`, `assertBrokerOrderConfirmed`).
- `services/ctraderService.ts`: `mapReconcileOrders` now reads `tradeData`
  via the helpers and emits `volumeLots`; new cached `getSymbolById`
  (ProtoOASymbolByIdReq, also seeds the symbols-list cache).
- `hooks/useCtraderSymbols.ts`: symbols now carry `lotSize` and
  min/max/step volume in lots.
- `components/mobile/CtraderAccountCard.tsx`: pending rows use
  `describePendingOrder`; symbols referenced by held orders but missing from
  the loaded list are fetched by id (cached) so names resolve; ids always
  fall back to `#<id>`. Added a cancel button per pending order (broker
  confirmed via `cancelOrder`, failures routed through the classifier).
- `components/EASetup.tsx`: same display fix for its pending list
  (`getSymbolName` delegates to the shared resolver).
- `components/mobile/CtraderPositionsCard.tsx`: position names via the
  shared resolver.
- Server `api/ctrader/trade.ts` (read path) + vite dev mirror: orders mapping
  reads `tradeData` the same way.

## Bug 2 — success toast when the broker rejected the order

Root causes: (a) ticket/quick-trade code fired `notifyPositionOpened` right
after awaiting the HTTP call, without inspecting the broker result — the
proxy/server return HTTP 200 with an `ORDER_REJECTED`/`errorCode` execution
payload; (b) the pushed-event listener converted volume with `/100000`
(units, not lots) and accepted fills on order-presence alone.

- `services/ctraderService.ts`: `createNewOrder` waits with a 20s timeout
  (`withBrokerTimeout`) and throws a typed error unless the broker confirms
  a fill/acceptance (`assertBrokerOrderConfirmed`). `closePosition`,
  `cancelOrder`, amend calls throw on explicit broker errors. Callers catch
  → classifier (error toast + haptic), never success.
- `components/mobile/CtraderTradeTab.tsx`, `CtraderQuickTradeBar.tsx`:
  success only when `resolveOrderOutcome` reports `filled` (accepted market
  orders show "awaiting fill"; the pushed event confirms the fill). Both run
  a client-side pre-check before sending and pass symbol limits into the
  error classifier.
- `lib/orderPrecheck.ts` (new): pure pre-check — volume vs symbol
  min/max/step, and a margin estimate (lots × lotSize × price ÷ leverage,
  FX conversions) vs free margin from the live account state. Unknown
  inputs skip the check; the broker stays authoritative. This blocks e.g.
  0.10 EURUSD on $9.84 free margin locally with
  "Not enough money: free margin too low for 0.10 EURUSD."
- `lib/tradingNotifications.ts`: new pure `classifyExecutionFailure`
  (timeout, not-enough-money, bad-volume with min/max/step, invalid stops,
  market closed, off-quotes, requote, position/order not found, account
  disabled, symbol trading-disabled, busy, and unknown →
  "Order rejected: <broker description>"); matching `notify*` functions with
  error haptics; success dedupe (HTTP response vs pushed event for the same
  fill no longer double-toasts); global listener now keys off normalized
  execution types (numeric or string), correct lots conversion, and only
  fires "Position Opened" for confirmed fills / "Order Placed" for accepted
  pending orders.
- Server: `api/_lib/ctraderSession.ts` rejects carry the broker
  `errorCode`/`description` and each `send` has a timeout;
  `api/ctrader/trade.ts` `open` returns HTTP 422 with the broker
  code/description for rejected executions instead of `200 ok:true`
  (vite dev mirror matched).

## Tests

- `lib/ctraderOrders.test.ts` — lots conversion (incl. `tradeData.volume`),
  `symbolNameFor` with `tradeData.symbolId`, `#id` fallback (never UNKNOWN),
  price scaling, pending-order display model, execution-outcome parsing.
- `lib/orderPrecheck.test.ts` — below-min / above-max / non-step volumes,
  margin block ($9.84 vs 0.10 EURUSD @ 1:100) and skip behaviour.
- `lib/tradingNotifications.test.ts` — classifier mapping for
  NOT_ENOUGH_MONEY, TRADING_BAD_VOLUME, MARKET_CLOSED, NOT_FOUND/DISABLED/
  timeout/off-quotes, unknown → "Order rejected: …", HTTP proxy error shapes.

Verification: `npm run build` passes, `tsc --noEmit` (lint) clean, full
vitest suite 369/369 passing (45 files; 3 pre-existing files need dummy
Supabase env vars to import, unrelated to this change).
