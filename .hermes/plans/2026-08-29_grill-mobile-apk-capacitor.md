# Mobile JFX Journal — Android APK (Capacitor) Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Ship a testable Android APK (`JFX Journal`) wrapping the Vite app with Capacitor — lean trader loop on phone, desktop-only heavy features gated out, native feel at 360px, offline-queued logging.

**Architecture:** Single codebase (no fork). Vite React app stays source of truth. Capacitor (`@capacitor/core` + `@capacitor/android`) wraps the built `dist/` into a WebView APK. Responsive shell (`MobileNav` bottom tab + `MobileDrawer` + `MobilePageHeader`) is the mobile UI; desktop shell (`Sidebar`) is hidden on `max-width:640px`. Feature flags gate desktop-only modules at route level so the APK bundle never ships MT5/Backtest/Playbook code paths. `offlineQueue` in `useData` persists to Capacitor Preferences / localStorage and replays on `online`/`resume`.

**Tech Stack:** React 18 + Vite 6 + Tailwind 4 + Supabase + Capacitor 6 (android), `@capacitor/preferences`, `@capacitor/camera`, `@capacitor/filesystem` (gallery), native `MediaRecorder` for voice, `lightweight-charts` touch, `@capacitor/app` + `@capacitor/status-bar` for native chrome. Build: `vite build` → `npx cap sync android` → `gradlew assembleDebug` (test APK), later `assembleRelease` for signing.

---

## 0. Grill Decisions (Locked for APK v1)

| Decision | Choice |
|----------|--------|
| **Must-have on phone** | Log Trades + View Journal + Full Analytics (stacked) + Notes (read+quick add) + AI Chat + view-only Trade Charts |
| **Cut (desktop-only)** | MT5 Terminal, Backtest Lab, Playbook/Strategy Diagrams, Rules, Goals, Daily Bias, Settings full (hidden; maybe read-only stub later) |
| **Tech** | Capacitor wrap of Vite build (1 codebase) |
| **Charts on mobile** | View-only candles + SL/TP lines, pinch/drag (`lightweight-charts` `horzTouchDrag:true, pinch:true`), no draw tools |
| **Offline** | Queue offline + auto-sync on reconnect (`offlineQueue` in `useData.ts` + `cacheService.ts`) |
| **Permissions** | Camera + Gallery (before/after screenshots) + Microphone (voice notes) via `@capacitor/camera` + file input fallback |
| **UX** | Native feel: bottom nav, 60fps, pure black `#000000`, 360px Android small, `safe-area-inset-bottom`, 16px+ inputs (no iOS zoom emulation) |
| **App identity** | Name `JFX Journal`, icon `icon3.jpeg` → `public/pwa-192/512` + `android/app/src/main/res` mipmap, Supabase auth same as desktop (no biometrics v1) |
| **Distribution** | `assembleDebug` APK for testing (sideload), Play Store later — no in-app billing v1 |

---

## 1. Current Context

- Repo: `C:\Users\pheme\OneDrive\Desktop\jfxbeta8.8` (Vite SPA, `Sidebar.tsx` desktop nav, `MobileNav.tsx`/`MobileBlocker.tsx` already exist but blocker gates phones). New workspace: `C:\Users\pheme\OneDrive\Desktop\jfx-mobile` (clone destination, `.agents/skills/grill-me` installed).
- Heaviest views by LOC: `Journal.tsx` 1708, `Settings.tsx` 1254, `PerformanceSequence.tsx` 1138, `Notes.tsx` 839 — all assume `lg:grid-cols` desktop.
- Offline queue field already in `Journal.tsx` props: `offlineQueue?: Trade[]` — wire it for real on APK.
- Capacitor not yet in `package.json`. Android Studio / JDK not yet verified on this Windows host.

---

## 2. Phased Roadmap

```
Phase 0 — Clone & Baseline (0.5 day)
Phase 1 — Responsive Shell & Feature Gating (1 week)
Phase 2 — Core Loop Mobile (Log → Journal → Analytics → Notes → AI Chat) (2 weeks)
Phase 3 — Capacitor Bridge + Native Permissions (1 week)
Phase 4 — Offline Queue + Charts Touch Polish (0.5 week)
Phase 5 — APK Build, Icons, QA on Device (0.5 week)
```

Each phase ends with on-device gate: Chrome DevTools 360×800 + real Android (sideload APK).

---

## 3. Task Breakdown (bite-sized, 2-5 min intent)

### Phase 0 — Clone & Baseline

#### Task 0.1: Clone `jfxbeta8.8` → `jfx-mobile` (no node_modules)
**Files:** Create `C:/Users/pheme/OneDrive/Desktop/jfx-mobile` from source without `node_modules/dist/.vercel/.git`.

**Steps:**
1. In `jfxbeta8.8` PowerShell (bash):
   ```bash
   robocopy "C:/Users/pheme/OneDrive/Desktop/jfxbeta8.8" "C:/Users/pheme/OneDrive/Desktop/jfx-mobile" /E /XD node_modules dist .vercel .git .deepsec .opencode /XF .env .env.local
   cp "C:/Users/pheme/OneDrive/Desktop/jfxbeta8.8/.env.example" "C:/Users/pheme/OneDrive/Desktop/jfx-mobile/.env.example"
   ```
2. Verify: `ls jfx-mobile/package.json jfx-mobile/vite.config.mjs jfx-mobile/capacitor.config.ts` (expect missing capacitor.config.ts until 3.1).

#### Task 0.2: Init git + baseline branch
**Files:** `jfx-mobile/.git`, branch `experiment/mobile-apk`.

```bash
cd "C:/Users/pheme/OneDrive/Desktop/jfx-mobile"
git init
git add .
git commit -m "chore: clone jfxbeta8.8 baseline for mobile APK"
git branch -M experiment/mobile-apk
```

#### Task 0.3: Install deps + verify desktop still builds
```bash
cd "C:/Users/pheme/OneDrive/Desktop/jfx-mobile"
npm ci    # or npm install if lock mismatch
npm run build
npm run dev -- --host  # expect Voting API dev middleware warning without env, but no crash
```
Commit: `chore: deps installed, baseline build passes` (do not publish yet).

### Phase 1 — Responsive Shell & Feature Gating

#### Task 1.1: Unlock phones — flag the MobileBlocker
**Files:** Modify `App.tsx: imports MobileBlocker`, Create `lib/featureFlags.ts`.
- Add `export const MOBILE_ENABLED = import.meta.env.VITE_MOBILE_ENABLED !== 'false'` + `export const IS_CAPACITOR = !!(window as any).Capacitor?.isNativePlatform?.()`.
- In `App.tsx` render: `if (!MOBILE_ENABLED && !IS_CAPACITOR && isMobile) return <MobileBlocker/>` else app. (Keeps blocker for web testing toggle).
- Add `VITE_MOBILE_ENABLED=true` to `.env.example`.

**Verify:** `VITE_MOBILE_ENABLED=false npm run dev` at 390px shows blocker; default shows app.

#### Task 1.2: Bottom nav + drawer everywhere
**Files:** Modify `App.tsx` (import `MobileNav`, `MobileDrawer`), Modify `components/ui/Sidebar.tsx` (`hidden sm:flex`), Modify `index.css` (add `safe-area-inset-bottom`, `pb-nav`).
- In `App.tsx` layout: `Sidebar` hidden sm, `MobileNav` rendered `sm:hidden` when `user && !isLanding && !isOnboarding`, content wrapper `pb-nav sm:pb-0`.
- `MobileDrawer` (new `components/ui/MobileDrawer.tsx`): slide-over for overflow nav (Playbook/Rules/Settings links disabled with "Desktop only" badge in APK).

#### Task 1.3: Route-level feature gating (the "cut" list)
**Files:** Create `lib/mobileFeatureFlags.ts`:
```ts
export const MOBILE_ROUTES = new Set(['dashboard','journal','history','log-trade','analytics','notes','ai-chat']);
export const DESKTOP_ONLY = new Set(['mt5','backtest','playbook','rules','goals','daily-bias','settings']);
export const isMobileRoute = (v:string) => MOBILE_ROUTES.has(v);
```
- In `App.tsx` router: if `isMobile && DESKTOP_ONLY.has(view)` → render `DesktopOnlyStub` (card: "Available on desktop — open jfxjournal.site on PC") + deep link copy. Do NOT import heavy components in that branch (use `safeLazy`).

#### Task 1.4: Design tokens for 360px
**Files:** Modify `index.css` — add `--safe-area-top/bottom`, `.safe-area-inset-bottom {padding-bottom: env(safe-area-inset-bottom)}`, ensure inputs `font-size:16px` on mobile (prevent zoom), `overscroll-behavior:contain` on drawers, `touch-manipulation` on buttons.

### Phase 2 — Core Loop Mobile (must be lean + 60fps)

#### Task 2.1: Dashboard → single-column stack on mobile
**Files:** Modify `components/Dashboard.tsx`, `components/ChartGrid.tsx`, `components/ui/Skeleton.tsx`.
- Grid: `grid-cols-1 lg:grid-cols-2 xl:grid-cols-3`, mobile one chart full-width swipe. Use `MobileCard`/`MobileStats` from `MobileNav.tsx` helpers. Skeleton: `DashboardMobileSkeleton`.

#### Task 2.2: Journal → card list + filter sheet
**Files:** Create `components/journal/MobileJournalList.tsx` + `MobileJournalCard.tsx`, Modify `components/Journal.tsx`.
- Desktop keeps table+`CalendarView`/`MiniCalendar`; mobile branch `isMobile ? <MobileJournalList/> : <DesktopTable/>`. Card shows pair, Long/Short, PnL, RR, rating stars, `formatDuration(openTime,closeTime)`, swipe Edit/Delete. Filters (search/tag/date): Filter button → bottom sheet (reuse `MobileDrawer`).

#### Task 2.3: Log Trade → single-scroll mobile form (full fields per grill)
**Files:** Create `components/log-trade/MobileLogTrade.tsx`, Modify `components/LogTrade.tsx` + `TradeFormStep1/2/3.tsx`.
- Mobile form stacks steps vertically, sticky Save bar, `StepProgress` dots condensed, `inputMode="decimal"` on price/lots, `contractSize` field preserved, selectors as bottom sheets (pair/session). Re-export validators from Step1/2/3 for DRY.
- Media: before/after screenshot buttons → `Capacitor Camera` (native) with file `<input accept="image/*" capture>` fallback on web; preview + delete. Voice note: `MediaRecorder` + `AudioNote` component already exists.

#### Task 2.4: Notes + AI Chat mobile
**Files:** Modify `components/Notes.tsx` (list = `NoteCard` compact, editor full-screen `RichTextEditor` with wrapped toolbar), Modify `components/AIChat.tsx` (input docked bottom, history scroll, no horizontal overflow).
- Notes: reuse `NoteCard`/`NoteEditor` from `components/notes/`.

#### Task 2.5: Analytics full but stacked
**Files:** Modify `components/Analytics.tsx` + `PerformanceSequence.tsx`.
- Grids `grid-cols-2 sm:grid-cols-4`, charts `h-56 sm:h-72`, tables `overflow-x-auto`. No data cuts — only layout stacking per grill.

#### Task 2.6: TradeChartView touch (view-only)
**Files:** Modify `components/TradeChartView.tsx` + `components/JFXChart.tsx` / `TradingViewWidget.tsx` / `lib/candleStore.ts`.
- Height 280px mobile vs 420px desktop, `handleScroll: {horzTouchDrag:true, vertTouchDrag:false}`, `handleScale:{pinch:true}`, crosshair + SL/TP price lines, no drawing toolbar on mobile.

### Phase 3 — Capacitor Bridge + Native Permissions

#### Task 3.1: Add Capacitor to the Vite project
**Files:** Modify `package.json`, Create `capacitor.config.ts`, Modify `vite.config.mjs` (optional `server` tweaks for `cap sync`).
```bash
npm install @capacitor/core @capacitor/cli
npm install @capacitor/android @capacitor/preferences @capacitor/camera @capacitor/app @capacitor/status-bar @capacitor/filesystem
npx cap init "JFX Journal" "site.jfxjournal.app" --web-dir dist
npx cap add android
```
- `capacitor.config.ts`: `appId: 'site.jfxjournal.app'`, `webDir: 'dist'`, `server: { androidScheme:'https' }`, `plugins: { CapacitorHttp:{enabled:true}, Camera:{}, Preferences:{}}`.

#### Task 3.2: Build + sync loop
**Files:** `package.json` scripts: add `"cap:sync":"vite build && npx cap sync android"`, `"cap:open":"npx cap open android"`.
- `vite build` must complete before `cap sync`; verify `dist/index.html` copied to `android/app/src/main/assets/public/`.

#### Task 3.3: Status bar + app chrome
**Files:** Create `lib/capacitor.ts` helper (`initApp`, `setStatusBar`), Modify `App.tsx` (`useEffect` on mount: `if (IS_CAPACITOR) StatusBar.setBackgroundColor({color:'#000000'})` etc).
- Handle back button: `App.addListener('backButton', ...)` → drawer close → history back → minimize.

#### Task 3.4: Camera / Gallery / Mic wiring
**Files:** Modify `components/log-trade/MobileLogTrade.tsx` + `components/ui/AudioNote.tsx`, Create `lib/mediaCapture.ts`.
- Try `Camera.getPhoto({resultType:'Base64', source: CameraSource.Prompt})` when `IS_CAPACITOR`, fallback to `<input type=file>` on web. Permission: `Camera.requestPermissions()`. Voice: `navigator.mediaDevices.getUserMedia({audio:true})` → `MediaRecorder` same on both; on Android ensure `RECORD_AUDIO` permission in `AndroidManifest.xml` (`<uses-permission android:name="android.permission.RECORD_AUDIO" />` + `CAMERA`).

#### Task 3.5: App icon + splash
**Files:** From `icon3.jpeg` generate `android/app/src/main/res/mipmap-*` icons (mdpi/hdpi/xhdpi/xxhdpi/xxxhdpi) + `public/pwa-192x192.png` etc for web fallback.
- Use `@capacitor/assets` or manual export. Update `android/app/src/main/AndroidManifest.xml` `android:icon="@mipmap/ic_launcher"`.

### Phase 4 — Offline Queue + Polish

#### Task 4.1: Wire offlineQueue for APK (queue + auto-sync)
**Files:** Modify `hooks/useData.ts`, `lib/cacheService.ts`, `components/Journal.tsx` props.
- Persist `offlineQueue` to `Preferences` (Capacitor) or `localStorage` fallback. On `window.online` + `App.addListener('resume')`, replay queue via same `onBatchUpdateTrades` path (respects RLS). Toast: "Offline — queued (N)" → "Synced ✓" on replay; cap queue size; surface replay error without data loss. Never bypass Supabase RLS.

#### Task 4.2: Bundle split for APK WebView perf
**Files:** Modify `vite.config.mjs` `build.rollupOptions.output.manualChunks` → `vendor`, `charts`, `tiptap`, `analytics`. Lazy-load `Analytics`, `TradeChartView`, `RichTextEditor` via `safeLazy.ts` (already in lib). Target `dist` JS < 350kb gz; verify `vite build --mode production` on Moto G class.

#### Task 4.3: Inputs + keyboard + safe-area QA
**Files:** Sweep `LogTrade`, `Notes`, `AIChat` inputs: `font-size >=16px`, `autocomplete` attrs, keyboard pushes sticky bars (avoid `position:fixed` inside sheets; use `100dvh`). Backdrop blur on sheets stays perf-safe.

### Phase 5 — APK Build, Icons, QA

#### Task 5.1: Assemble debug APK (Windows host check)
**Prereq:** Android Studio + JDK 17 installed on `Phemelo` (Windows). Verify: `java -version`, `ANDROID_HOME` env, `gradlew --version`.
```bash
npm run cap:sync
cd android && ./gradlew assembleDebug    # or gradlew.bat assembleDebug on Windows
# APK at android/app/build/outputs/apk/debug/app-debug.apk
```
- Sideload to device: `adb install -r app-debug.apk`.

#### Task 5.2: Release signing (when ready for testers, before Play Store)
**Files:** `android/app/build.gradle` signingConfigs, `android/key.properties` (git-ignored). Generate `keystore` via `keytool -genkeypair`. `./gradlew assembleRelease` / `bundleRelease`.

#### Task 5.3: Device QA matrix + E2E
**Files:** Create `test/mobile.e2e.spec.ts` (Playwright viewports 360×800, 375×812, 390×844) + manual APK checklist:
- No horizontal scroll, bottom nav not covering Save, camera/gallery/mic perms prompt, offline queue replay, chart pinch/drag, `icon3.jpeg` icon visible, dark `#000000` everywhere.

#### Task 5.4: Deprecate MobileBlocker for APK, keep web toggle
**Files:** `App.tsx` — blocker shows only on web mobile when `!IS_CAPACITOR && !MOBILE_ENABLED`; APK never shows it. Optional `DesktopOnlyStub` banners for gated routes.

---

## 4. Files Likely to Change (ranked)

| Tier | Files | Why |
|------|-------|-----|
| Shell | `App.tsx`, `capacitor.config.ts`, `index.html`, `index.css`, `vite.config.mjs`, `package.json` | viewport, nav, Capacitor, build |
| Nav | `components/ui/MobileNav.tsx`, `MobileDrawer.tsx` (new), `Sidebar.tsx`, `DesktopOnlyStub.tsx` (new) | shell + gating |
| Core | `Dashboard.tsx`, `ChartGrid.tsx`, `Journal.tsx` + `journal/MobileJournal*.tsx`, `LogTrade.tsx` + `log-trade/MobileLogTrade.tsx`, `Journal` steps | trading loop |
| Secondary kept | `Analytics.tsx`, `PerformanceSequence.tsx`, `Notes.tsx`, `RichTextEditor.tsx`, `AIChat.tsx` | stacked |
| Gated out | `MetaTraderTerminal.tsx`, `BacktestLab.tsx`, `Playbook.tsx`, `Rules.tsx`, `Settings.tsx` (hidden behind stub, not deleted) | desktop-only |
| Charts | `TradeChartView.tsx`, `JFXChart.tsx`, `TradingViewWidget.tsx`, `lib/candleStore.ts` + `sharedCandles.ts` | view-only touch |
| Native | `lib/capacitor.ts` (new), `lib/mediaCapture.ts` (new), `lib/mobileFeatureFlags.ts` (new), `lib/featureFlags.ts` | Capacitor + perms |
| Offline | `hooks/useData.ts`, `lib/cacheService.ts`, `Journal` offlineQueue plumbing | queue |
| Android | `android/*`, `public/pwa-*` icons | APK |

---

## 5. Tests & Validation

- **Unit (Vitest already in project):** `hooks/useIsMobile.test.tsx`, `lib/mobileFeatureFlags.test.ts`, `journal/MobileJournalCard.test.tsx`, `mediaCapture.test.ts`.
- **Viewport (each phase):** DevTools 360×800 (Android mid), 375×812, 390×844 — assert `scrollWidth === innerWidth`, bottom CTA not obscured, inputs 16px+.
- **APK (Phase 5):** `adb install`, real device smoke: log with camera+voice → offline airplane mode → queue badge → online → sync; chart pinch; notes quick add; AI Chat send.
- **Lighthouse NOT primary for APK** — use WebView perf: `vite build` bundle <350kb gz, no jank on Moto G.

---

## 6. Risks / Open Questions

| Risk | Mitigation |
|------|------------|
| `Settings.tsx` 1254 LOC touching mobile by accident | Hard gate: gated routes never import it on mobile (stub). Grep CI: `if IS_CAPACITOR` paths import desktop-only → fail build. |
| TipTap + tables on Android WebView touch | Keep toolbar wrapped, table editing behind overflow; fallback plain textarea for quick notes if needed. |
| Android permissions denied (`CAMERA`/`RECORD_AUDIO`) | Graceful fallback to file input; show "Allow in Settings" sheet; don't crash. |
| JDK/Android Studio not on this Windows host | Verify `JAVA_HOME` + `ANDROID_HOME` before Phase 5; install via `winget install -e --id Google.AndroidStudio` if missing. |
| Play Store later → signing, versionCode bump | Reserve `android/app/build.gradle` `versionCode/versionName` hygiene from day 1; keep `keystore` git-ignored with backup instructions. |

---

## 7. Next Step

Say **`proceed`** and I start at **Phase 0.1** (robocopy clone → `experiment/mobile-apk` branch) in `jfx-mobile` — or tell me any grill answer to revise and I'll patch this plan before execution.

> Plan saved: `.hermes/plans/2026-08-29_grill-mobile-apk-capacitor.md` (also `conductor/archive/mobile_journal_20260829/roadmap.md` for the original responsive PWA plan).
