# Mobile JFX Journal — Implementation Roadmap

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Ship a usable, installable mobile version of JFX Journal (jfxjournal.site) that lets traders log, review, and analyze trades from a phone without losing desktop fidelity.

**Architecture:** Evolve the existing Vite + React SPA into a responsive, PWA-capable app. Keep a single codebase (no separate repo). Phase 0 removes the hard `MobileBlocker` gate and introduces a responsive app shell (`Sidebar` ↔ `MobileNav` + bottom tab + drawer). Phases 1-4 progressively make each major view mobile-native (Dashboard → Journal → Log Trade → Notes/Analytics/Playbook). Phase 5 adds PWA manifest, service-worker caching, offline queue and touch/perf polish. No React Native / Expo fork unless traction proves it — PWA covers 95% of the need with 30% of the effort.

**Tech Stack:** React 18 + Vite 6 + Tailwind 4 + Supabase (auth/data) + lightweight-charts / TradingViewWidget + `motion` + `react-joyride`. PWA via `vite-plugin-pwa` (Workbox). Existing libs already in `package.json` — no new chart or state lib required.

---

## 0. Current Context & Assumptions

### What exists today
- **Desktop-only gate:** `components/ui/MobileBlocker.tsx` renders a full-screen "use desktop" page on small viewports. `App.tsx` conditionally shows it.
- **Partial mobile primitives already in repo** (unused or under-used): `MobileNav.tsx` (bottom tab: Home/Log/Journal/Analytics/Notes), `MobilePageHeader`, `MobileCard`, `MobileStats`, `MobileQuickActions` — good starting point, not wired to all views.
- **App shell:** `Sidebar.tsx` (fixed left nav, ~14rem compact), top bar, `compact-scale` global density class in `index.css`. All content assumes `min-width: 1024px`.
- **Heaviest views:** `Dashboard.tsx` (widget grid + `ChartGrid`), `Journal.tsx` (1700 LOC: table + calendar + linked setups), `LogTrade.tsx` (3-step form `TradeFormStep1/2/3`), `Notes.tsx` (839 LOC + TipTap `RichTextEditor`), `Analytics.tsx` / `PerformanceSequence.tsx`, `Playbook.tsx`, `TradeChartView.tsx` / `JFXChart.tsx` / `TradingViewWidget.tsx`.
- **State & data:** `hooks/useData.ts`, `hooks/useAuth.ts`, `lib/supabase.ts`, `lib/candleStore.ts` + `sharedCandles.ts`. Supabase RLS, Vercel functions under `/api`.
- **Build:** `vite.config.mjs` with hand-rolled `/api/*` dev middleware, `vercel.json` with no PWA headers yet.

### Assumptions (validate in Phase 0)
- Single codebase, responsive — no separate `m.jfxjournal.site`.
- Target: iOS Safari 16+ and Android Chrome 110+ (covers TradingView widget + TipTap).
- Keep pure black `#000000` brand cards (per memory), Tailwind breakpoints: `sm:640 / md:768 / lg:1024`.
- Auth stays Supabase magic-link / password — no native biometrics in v1.
- MT5 EA / cTrader harvester sync is server-side; mobile only *reads* synced trades + can manually log.
- PWA install is "nice to have" but offline *read + queue writes* matters for traders on bad signal.

### Decision to lock early
**Responsive PWA vs Native (React Native/Expo):** Choose Responsive PWA for v1. Reason: 0 native APIs needed today, single deploy (Vercel), TradingView + TipTap have no RN equivalent. Revisit native only if you need push notifications / background sync that Web Push can't cover, or App Store presence moves the needle.

---

## 1. Proposed Approach — Phased Roadmap

```
Phase 0 — Foundation & Unlock (1-2 weeks)
  └ Remove blocker, responsive shell, design tokens, breakpoint audit

Phase 1 — Navigation & App Shell (1 week)
  └ Wire MobileNav everywhere, drawer for secondary nav, safe-area / notch handling

Phase 2 — Core Trading Loop (2-3 weeks)  ← highest user value
  └ Dashboard mobile → Journal (list) → Log Trade (single-page mobile flow) → QuickLog

Phase 3 — Secondary Views (2 weeks)
  └ Notes, Analytics, Playbook, Rules, Settings — each gets a mobile card/list variant

Phase 4 — Charts & Heavy Components (1-2 weeks)
  └ lightweight-charts touch, TradingViewWidget mobile height, draw tools, backtest

Phase 5 — PWA & Polish (1 week)
  └ Manifest, icons, service worker, offline queue, perf audit, E2E on real devices

Post-v1: Native wrapper (Capacitor/Expo) only if needed; tablet `md` optimization pass.
```

Each phase ends with a **device QA gate** (Chrome DevTools + real iPhone + mid-tier Android).

---

## 2. Step-by-Step Plan (Task Breakdown)

> Tasks are bite-sized (2-5 min of focused intent). Group them by phase for scheduling. TDD where logic is touched; UI tasks verify with viewport + visual checks.

### Phase 0 — Foundation & Unlock

#### Task 0.1: Audit & inventory responsive offenders
**Objective:** Produce a checklist of every component that assumes desktop width.

**Files:**
- Create: `project-docs/mobile-audit.md`
- Read: `App.tsx`, `components/ui/MobileBlocker.tsx`, `components/ui/Sidebar.tsx`, `components/Dashboard.tsx`, `components/Journal.tsx`, `components/LogTrade.tsx`, `components/Notes.tsx`, `index.css`, `vite.config.mjs`

**Steps:**
1. Grep for `sm:hidden`, `hidden sm:`, `MobileBlocker`, `w-64`, `grid-cols-3`, `overflow-hidden` truncation.
2. Document each view's breakpoint breakage + screenshot (DevTools 375×812) into `mobile-audit.md`.
3. Commit: `docs: add mobile audit inventory`

#### Task 0.2: Remove hard MobileBlocker gate (feature-flag it)
**Objective:** Phones see real app, not the blocker, behind a flag so desktop QA can revert.

**Files:**
- Modify: `App.tsx` (wrap MobileBlocker in `if (!isMobileEnabled)`)
- Create: `lib/featureFlags.ts` — `export const MOBILE_ENABLED = import.meta.env.VITE_MOBILE_ENABLED !== 'false'` (default true in dev, flag in prod)
- Modify: `.env.example` — add `VITE_MOBILE_ENABLED=true`

**Verification:** `npm run dev`, resize to 390px — blocker gone, app renders. `VITE_MOBILE_ENABLED=false` brings it back.

#### Task 0.3: Define mobile design tokens & breakpoints
**Objective:** Extend `index.css` @theme with mobile spacing + safe-area utilities.

**Files:**
- Modify: `index.css` — add `--spacing-mobile-*`, `--safe-area-*`, `.safe-area-inset-bottom { padding-bottom: env(safe-area-inset-bottom) }`, `.pb-nav { padding-bottom: calc(4.5rem + env(safe-area-inset-bottom)) }`
- Modify: `tailwind` usage grep — ensure `sm:` is used consistently (`sm:hidden` = desktop-only, `hidden sm:block` = mobile-only is already convention)

#### Task 0.4: Add viewport & PWA-ready meta to index.html
**Files:**
- Modify: `index.html` — ensure `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`, add `<meta name="theme-color" content="#000000">`, `<meta name="apple-mobile-web-app-capable" content="yes">`

#### Task 0.5: Create responsive helper hook
**Files:**
- Create: `hooks/useIsMobile.ts` — `useMediaQuery('(max-width: 640px)')` wrapper
- Create: `hooks/useIsMobile.test.tsx` — test mq mock
- Modify: `hooks/index.ts` if barrel exists

---

### Phase 1 — Navigation & App Shell

#### Task 1.1: Wire MobileNav into App.tsx permanently
**Objective:** Bottom tab visible on `sm:hidden` screens, Sidebar hidden on mobile.

**Files:**
- Modify: `App.tsx` — import `MobileNav` from `components/ui/MobileNav.tsx`, render it when `isMobile` && `user` && `!isOnboarding` && `!isLanding`
- Modify: `components/ui/Sidebar.tsx` — add `hidden sm:flex` wrapper (already `compact-scale` aware)
- Modify: `App.tsx` layout — content wrapper gets `pb-nav sm:pb-0`

**Verification:** Toggle 390px ↔ 1024px — only one nav visible at a time, no double nav.

#### Task 1.2: Normalize view routing for mobile labels
**Files:**
- Modify: `components/ui/MobileNav.tsx` — map ids to canonical `currentView` strings (`dashboard`, `log-trade`, `history`/`journal`, `analytics`, `notes`) — align with `App.tsx` router. Fix: `history` vs `journal` mismatch in JournalProps.
- Modify: `App.tsx` — single `VIEW_MAP` constant so `onViewChange` from Sidebar and MobileNav hits same views.

#### Task 1.3: Drawer for overflow nav (Playbook, Rules, Settings, Backtest)
**Files:**
- Create: `components/ui/MobileDrawer.tsx` — slide-over drawer (motion) triggered by "More" tab (or hamburger in header). Reuse Sidebar secondary items.
- Modify: `components/ui/MobileNav.tsx` — add 5th+ overflow handling: 4 primary + More button.

#### Task 1.4: Sticky headers & safe-area polish
**Files:**
- Modify: `components/ui/MobileNav.tsx` — `MobilePageHeader` already exists; audit each view to use it (height, `backdrop-blur-lg`, `sticky top-0 z-40`).
- Modify: `index.css` — ensure `overscroll-behavior: contain` on drawers, `touch-manipulation` on buttons.

---

### Phase 2 — Core Trading Loop (Highest Value)

#### Task 2.1: Dashboard — mobile card stack
**Objective:** Replace `ChartGrid` 2-3 column grid with single-column stack on mobile.

**Files:**
- Modify: `components/Dashboard.tsx` — wrap widget grid: `grid-cols-1 lg:grid-cols-2 xl:grid-cols-3` → `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`; widgets use `MobileCard` / `MobileStats` on `sm` breakpoint.
- Modify: `components/ChartGrid.tsx` — mobile: one chart full-width, swipe/scroll instead of quad layout.
- Modify: `components/ui/Skeleton.tsx` — add `DashboardMobileSkeleton`.

**Verification:** Dashboard at 375px shows balance + PnL cards stacked, chart not clipped, no horizontal scroll.

#### Task 2.2: Journal — table → card list on mobile
**Objective:** Desktop keeps table/calendar; mobile renders grouped trade cards + mini calendar.

**Files:**
- Modify: `components/Journal.tsx` — branch: `isMobile ? MobileJournalList : DesktopJournalTable`. Extract `MobileJournalList` into `components/journal/MobileJournalList.tsx`.
- Create: `components/journal/MobileJournalCard.tsx` — pair badge, direction (Long/Short), PnL, RR, rating, duration (from `formatDuration`), swipe actions (Edit/Delete).
- Keep `CalendarView` / `MiniCalendar` but render year/month collapsed accordion on mobile.

#### Task 2.3: Journal filters → bottom sheet
**Files:**
- Modify: `components/Journal.tsx` — Search + tag + date filters: desktop inline bar, mobile "Filter" button opening a bottom sheet (re-use drawer pattern). Ensure filter state is shared.

#### Task 2.4: Log Trade — collapse 3-step wizard into single mobile flow
**Objective:** `LogTrade.tsx` + `TradeFormStep1/2/3.tsx` become a single scrollable form with sticky "Save" bar on mobile.

**Files:**
- Modify: `components/LogTrade.tsx` — if `isMobile`, render `MobileLogTrade.tsx` (new) that stacks steps vertically with `StepProgress` condensed to dots.
- Create: `components/log-trade/MobileLogTrade.tsx` — single page form (Entry/Exit/SL/TP/Lots/AssetType/Result), native `inputMode="decimal"` for prices, `select` bottom sheet for pair/session.
- Modify: `components/log-trade/TradeFormStep1.tsx` etc — export shared field validators so mobile form reuses them (DRY).

#### Task 2.5: QuickLogModal mobile polish
**Files:**
- Modify: `components/QuickLogModal.tsx` — full-screen sheet on mobile (`inset-0` + `rounded-t-2xl`), swipe-to-dismiss, fixed bottom CTA, reuse `MobileQuickActions` FAB from `MobileNav.tsx`.

#### Task 2.6: Trade detail / chart view mobile adaptation
**Files:**
- Modify: `components/TradeChartView.tsx` — charts: `height: 280px` on mobile vs 420px desktop, touch pan/zoom enabled, hide drawings toolbar into overflow.
- Modify: `components/JFXChart.tsx` / `components/TradingViewWidget.tsx` — ensure container is `w-full` with no `min-width`.

---

### Phase 3 — Secondary Views

#### Task 3.1: Notes — mobile list + editor
**Files:**
- Modify: `components/Notes.tsx` — mobile: card list with `NoteCard` compact, editor is full-screen (`RichTextEditor` with bubble menu docked bottom). Ensure TipTap placeholder and table editing work with touch.
- Modify: `components/RichTextEditor.tsx` — toolbar wraps on mobile (`flex-wrap`), font controls collapsed into overflow.

#### Task 3.2: Analytics & PerformanceSequence mobile
**Files:**
- Modify: `components/Analytics.tsx` — stat grids `grid-cols-2 sm:grid-cols-4`, charts `h-56 sm:h-72`, hide heavy tooltips on touch, add horizontal scroll for tables.
- Modify: `components/PerformanceSequence.tsx` — equity curve full-width, metrics stacked.

#### Task 3.3: Playbook / Rules / Settings mobile
**Files:**
- Modify: `components/Playbook.tsx` — grid → single column cards, detail is full-screen sheet.
- Modify: `components/Rules.tsx` — sections accordion.
- Modify: `components/Settings.tsx` (1254 LOC — largest) — tab nav becomes horizontal scroll `overflow-x-auto` + drawer; panels stack; account/broker cards full-width.

#### Task 3.4: Onboarding & LandingPage mobile QA
**Files:**
- Modify: `components/Onboarding.tsx` — step cards full-width, no clipped illustrations at 375px.
- Modify: `components/LandingPage.tsx` — already mostly responsive; fix hero marquee + cTrader drawer (`See available brokers` drawer from memory: 53 logos) so it doesn't overflow viewport.

---

### Phase 4 — Charts & Heavy Components

#### Task 4.1: lightweight-charts touch tuning
**Files:**
- Modify: `lib/candleStore.ts` / `lib/sharedCandles.ts` — ensure mobile doesn't over-fetch (cap candles rendered).
- Modify: `components/CustomChart.tsx` / `ChartGrid.tsx` — `handleScroll: { mouseWheel:false, pressedMouseMove:true, horzTouchDrag:true, vertTouchDrag:false }`, `handleScale: { pinch:true }`, `autoScale`.
- Test: pinch-zoom, drag, crosshair on iOS + Android.

#### Task 4.2: MT5 Terminal / BacktestLab mobile hide or adapt
**Files:**
- Modify: `components/MetaTraderTerminal.tsx`, `components/BacktestLab.tsx` — on mobile show read-only status + "Open on desktop for full terminal" CTA; keep `OpenPositions.tsx` as compact list.
- Decision: terminal is naturally desktop — don't force mobile parity, just don't break.

#### Task 4.3: Data tables — responsive patterns
**Files:**
- Create: `components/ui/ResponsiveTable.tsx` — generic: desktop `<table>`, mobile auto-converts rows to `MobileCard` stacks (use for any future table).
- Apply to `components/OpenPositions.tsx` and any analytics tables.

---

### Phase 5 — PWA & Polish

#### Task 5.1: Add vite-plugin-pwa
**Files:**
- Modify: `package.json` — add `vite-plugin-pwa` (devDep)
- Modify: `vite.config.mjs` — `VitePWA({ registerType:'autoUpdate', manifest: { name:'JFX Journal', short_name:'JFX', theme_color:'#000000', background_color:'#000000', display:'standalone', icons:[...] } })`
- Create: `public/pwa-192x192.png`, `public/pwa-512x512.png`, `public/apple-touch-icon.png` (export from `icon3.jpeg`)
- Modify: `vercel.json` — add `headers` for `manifest.webmanifest` cache.

#### Task 5.2: Service worker caching strategy
**Files:**
- Config in `vite.config.mjs` Workbox: `runtimeCaching` — Supabase API `NetworkFirst` (5m), candles `StaleWhileRevalidate`, static `CacheFirst`. Never cache `/api/auth/*` aggressively.
- Verify: Lighthouse PWA score ≥ 90.

#### Task 5.3: Offline queue (reuse existing `offlineQueue`)
**Files:**
- Modify: `hooks/useData.ts` — ensure `offlineQueue: Trade[]` persists to `localStorage`/`IndexedDB` and replays on `online` event; surface "Offline — queued" toast on mobile.
- Modify: `lib/cacheService.ts` — cap queue size, add retry.

#### Task 5.4: Performance audit & bundle split
**Files:**
- Run: `vite build --mode production` + `npx vite-bundle-visualizer` or `rollup-plugin-visualizer`.
- Modify: `vite.config.mjs` — `build.rollupOptions.output.manualChunks` for `vendor`, `charts`, `tiptap`, `analytics`.
- Target: LCP < 2.5s on mid-tier Android (Moto G), JS < 350kb gz.

#### Task 5.5: Device QA matrix & E2E
**Files:**
- Create: `test/mobile.e2e.spec.ts` (Playwright) — viewports 375×812, 390×844, 414×896, 768×1024: assert nav, log trade, journal list, chart render.
- Manual gate: BrowserStack or real devices checklist (notch, safe-area, keyboard pushes content, 300ms tap delay, `inputMode` numeric keyboards).

#### Task 5.6: Remove / deprecate MobileBlocker
**Files:**
- Modify: `App.tsx` — delete blocker import when flag is default-on for 2 weeks without rollback.
- Keep a tiny `components/ui/DesktopNudge.tsx` (optional banner: "For full charting, use desktop") instead of a hard block.

---

## 3. Files Likely to Change (Ranked)

| Tier | Files | Why |
|------|-------|-----|
| App shell | `App.tsx`, `index.html`, `index.css`, `vite.config.mjs`, `vercel.json` | viewport, nav, PWA, build |
| Nav | `components/ui/MobileNav.tsx`, `components/ui/Sidebar.tsx`, `components/ui/MobileBlocker.tsx` (deleted), new `MobileDrawer.tsx` | shell |
| Core | `components/Dashboard.tsx`, `components/ChartGrid.tsx`, `components/Journal.tsx`, `components/LogTrade.tsx`, `components/log-trade/*.tsx`, `components/QuickLogModal.tsx`, `components/TradeChartView.tsx` | trading loop |
| Heavy | `components/JFXChart.tsx`, `components/CustomChart.tsx`, `components/TradingViewWidget.tsx`, `lib/candleStore.ts` | charts |
| Secondary | `components/Notes.tsx`, `components/RichTextEditor.tsx`, `components/Analytics.tsx`, `components/PerformanceSequence.tsx`, `components/Playbook.tsx`, `components/Rules.tsx`, `components/Settings.tsx` | secondary |
| Hooks/lib | `hooks/useIsMobile.ts` (new), `hooks/useData.ts`, `lib/cacheService.ts`, `lib/featureFlags.ts` (new) | data/offline |
| Config | `package.json`, `public/*` icons | PWA |

---

## 4. Tests & Validation

**Unit / Component (Vitest + Testing Library — already in project):**
- `hooks/useIsMobile.test.tsx` — mq mock
- `components/journal/MobileJournalCard.test.tsx` — renders PnL states
- `components/log-trade/MobileLogTrade.test.tsx` — validation + submit queued offline
- `components/ui/MobileNav.test.tsx`, `MobileDrawer.test.tsx`

**Manual viewport checks (each phase):**
- Chrome DevTools: 375×812 (iPhone SE/13 mini), 390×844 (iPhone 14), 414×896 (Max), 360×800 (Android mid), 768×1024 (iPad).
- Check: no horizontal scroll (`document.documentElement.scrollWidth === window.innerWidth`), bottom nav not covering CTA, inputs not zooming (`font-size >=16px` on inputs — prevents iOS zoom), keyboard doesn't hide Save.

**PWA (Phase 5):**
- Lighthouse: PWA ≥90, Perf ≥85 on mobile throttling.
- `npx vite preview` → Chrome → Application → Manifest + Service Workers verified; install prompt fires.

**E2E (Playwright, optional but recommended):**
- `npx playwright test --project=mobile` covering log → journal → analytics navigation at 390px.

---

## 5. Risks, Tradeoffs & Open Questions

| Risk | Impact | Mitigation |
|------|--------|------------|
| **Settings.tsx 1254 LOC + TipTap on mobile** — heavy editor + table editing on touch | Editor unusable | Phase 3: keep desktop editor intact; mobile editor full-screen with simplified toolbar; test `prosemirror` touch handles. Fallback: plain textarea for quick notes. |
| **lightweight-charts + TradingView widget on small screens** | Clipped, unreadable | Cap candle count, increase height on mobile, enable `horzTouchDrag`; hide drawing tools behind overflow. |
| **Supabase RLS + offline queue** — queued writes may violate RLS on replay | Silent data loss | Replay through same `useData` path that succeeded online; surface error toast if replay fails; never bypass RLS. |
| **Bundle size growth (PWA + mobile code)** | Slow on mid-tier Android | Code-split mobile chunks (`React.lazy` + `safeLazy.ts` already in lib), manualChunks, lazy-load charts & TipTap. |
| **cTrader/MT5 broker logos drawer (53 logos, per memory)** | OOM / long scroll on mobile | Paginate or virtualize (`react-window` already dep), `loading="lazy"` on images. |
| **iOS Safari quirks** (`100vh`, `env(safe-area-inset-*)`, `position:fixed` + keyboard) | Layout jumps when keyboard opens | Use `100dvh` where supported, `viewport-fit=cover`, avoid `fixed` for inputs inside sheets; test on real iPhone. |
| **Future native fork temptation** | Duplicated effort | Explicitly defer Capacitor/Expo until PWA hits adoption; gate on push-notification need or App Store marketing need. |

**Open Questions for you (answer before Phase 0 execution):**
1. **PWA install priority?** Must-have for v1 or can slip to v1.1? (affects Phase 5 scheduling)
2. **Offline scope:** read-only offline is cheap; queued *writes* offline needs replay logic — do you need traders to log trades with no signal, or is read-only OK for v1?
3. **Native later?** Any App Store requirement or just web? (decides whether to keep an eye on Capacitor compat)
4. **Chart parity on phone:** do you want full drawing tools (trendline/ray/rect/fib) on mobile, or is view-only + entry/SL/TP drag enough?
5. **."Desktop nudge" UX:** after removing the blocker, do you still want a dismissible banner ("Best on desktop") or silent?

---

## 6. Suggested Milestones & Effort

| Milestone | Scope | Effort | Exit Criteria |
|-----------|-------|--------|---------------|
| **M0 Unlock** | Tasks 0.1–0.5 | 3–5 days | App loads at 375px, no blocker, nav not broken |
| **M1 Shell** | Tasks 1.1–1.4 | 3–5 days | Bottom tab + drawer works, every view reachable on phone |
| **M2 Core Loop** | Tasks 2.1–2.6 | 10–14 days | Trader can log + review + chart on phone end-to-end |
| **M3 Secondary** | Tasks 3.1–3.4 | 7–10 days | Notes/Analytics/Playbook/Settings usable (not pixel-perfect) |
| **M4 Charts** | Tasks 4.1–4.3 | 5–7 days | Touch pan/pinch, no clipping, terminal gracefully degraded |
| **M5 PWA & Hardening** | Tasks 5.1–5.6 | 5–7 days | Installable, Lighthouse PWA ≥90, offline read (+ queue if scoped), bundle <350kb gz |

**Total: ~5–7 weeks solo, ~3–4 weeks with two devs (core loop can parallelize Journal vs LogTrade).**

---

## 7. Next Step

Say **`proceed`** and I'll start at **Task 0.2** (unlock behind flag) on a branch `experiment/mobile-journal` — or tell me how you want to answer the 5 open questions above and I'll bake the answers into the plan before execution.

> Plan saved: `.hermes/plans/2026-08-29_113000-mobile-jfxjournal-roadmap.md` (also rendered beside chat if preview is open).

