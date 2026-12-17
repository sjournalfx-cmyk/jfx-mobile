# RESULT — onboarding gate as final step

Branch: `rust-stats`. No secrets touched.

## Changes

- `components/Onboarding.tsx`
  - Removed the account configuration step (account name, initial balance,
    base currency). Onboarding is now 4 steps: identity → background → terms →
    persona, with updated dots, step counts, "steps left" label and Final Step
    badge.
  - Kept defaults for removed fields: `accountName: 'Main Account'`,
    `initialBalance: 0`, `currency: 'USD'`, `currencySymbol: '$'`.
  - Finishing onboarding now shows the shared `NoConnectionState` gate
    ("Ready for the next step?") and routes the three cards through
    `onGateAction` (`brokers` / `prop-firms` / `ctrader`).
- `hooks/useGateConnect.ts` (new)
  - Extracted the shared gate "Connect cTrader" behavior (adopt/create a
    cTrader portfolio, make it active, open its `ea-setup` connector) used by
    both onboarding and `MobileLayout`.
- `components/mobile/MobileLayout.tsx`
  - Replaced its inline gate connect handler with `useGateConnect`.
- `components/log-trade/NoConnectionState.tsx`
  - Added optional `onPickBroker`, `onPickPropFirm` and `initialSheet` props so
    the onboarding gate can defer destinations and the post-splash destination
    can open the broker/prop-firm drawer directly.
  - Updated the Connect cTrader card copy everywhere to:
    "Already have a cTrader account? Connect it to log trades from here."
- `App.tsx`
  - Keeps onboarding mounted through the gate, then shows `BetaSplash` once
    before routing to the selected destination (connector, broker list or prop
    firm list). Demo path is unchanged.
- `test/OnboardingGate.test.tsx` (new)
  - Covers 4-step onboarding with no balance step, gate rendered after finish,
    and each gate card calling its handler.
- `test/LogTradeNoConnection.test.tsx`, `test/PortfolioCreateFlow.test.tsx`
  - Updated for the cTrader-only connect copy.

## Verification

- `npm run lint` (tsc --noEmit): passed.
- `npm run build`: passed.
- Full vitest suite with dummy Supabase env vars: 46 files / 372 tests passed.
  Without env vars, the 3 pre-existing Supabase-importing suites fail as before.
