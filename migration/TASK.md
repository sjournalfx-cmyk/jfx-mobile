# Task: make the "Ready for the next step?" gate the final onboarding step (JFX mobile)

Repo: jfx-mobile, branch rust-stats. Do not commit secrets. Keep the existing visual style (orange #FF4F01, dark cards).

## Context
- Flow today (App.tsx ~1600-1650): Auth -> components/Onboarding.tsx (5 steps: 1 name+country, 2 experience/strategy/style,
  3 terms, 4 account name + initial balance + base currency, 5 persona; "Get Started" on step 5) -> BetaSplash -> dashboard.
- The gate is components/log-trade/NoConnectionState.tsx ("Ready for the next step?": Pick a broker, Pick a prop firm,
  OR Connect cTrader). Today it is only reached from the Journal empty state / Log Trade / Chart tab with no connection
  (components/mobile/MobileLayout.tsx, handleGateConnectCtrader, logTradeEntry 'gate').

## Do exactly this
1. Remove onboarding step 4 (account name, initial balance, base currency). Onboarding becomes 4 steps:
   identity -> background -> terms -> persona. Update step counts, progress dots, "steps left" labels, "Final step" badge,
   and the Continue/disabled logic. Keep sensible defaults for the removed fields so handleOnboardingComplete and the
   default portfolio still work (e.g. accountName "Main Account", initialBalance 0, currency USD / "$").
   Do not break the "Explore demo" path.
2. Replace the "Get Started" finish with the gate as the final onboarding screen: after the persona step, finishing
   onboarding saves the profile and shows the "Ready for the next step?" gate (reuse NoConnectionState, do not copy it).
   - Pick a broker -> opens the existing broker list/drawer.
   - Pick a prop firm -> opens the existing cTrader prop firms drawer.
   - Connect cTrader -> same behavior as MobileLayout's handleGateConnectCtrader (adopt or create a cTrader portfolio,
     make it active, open its connector 'ea-setup').
   Extract shared logic into a hook/helper if needed so onboarding and MobileLayout use the same code.
3. Order after onboarding: gate -> BetaSplash -> the destination they picked (connector, broker list, or prop firm list).
   BetaSplash must still show once, as it does today.
4. Fix copy: the Connect card says "Already have a Deriv or cTrader account?" but it only connects cTrader.
   Change it to "Already have a cTrader account? Connect it to log trades from here." everywhere the card appears.

## Out of scope (do NOT add now)
- No "Log trades manually" / "Explore demo first" escape links under the gate cards.
- No "Finish setup" reminder card on Home or remembering a skipped choice.

## Done when
- Typecheck/build passes and existing tests pass; update test/LogTradeNoConnection.test.tsx for the new copy.
- Add tests: onboarding has 4 steps with no balance step; finishing onboarding renders the "Ready for the next step?" heading;
  each gate card calls its handler.
- Write a short summary of changed files in migration/RESULT.md (replace the previous content).
