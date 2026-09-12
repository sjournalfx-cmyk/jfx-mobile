# Home Page Top Tabs + Horizontal Scroller — Widget Re-Grouping Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Add a sticky horizontal scroller tab bar at the very top of the Home / Performance Analytics page and move every existing analytics widget into its dedicated tab per the specified grouping (overview, trades, psychology, session, advanced, comparison/Reports, reports/Comparison, cash/Transactions) so the page renders only one tab's widgets at a time.

**Architecture:** Single-file refactor inside `components/Analytics.tsx` — reuse existing `activeTab` state, `renderWidget`, `renderOverviewLayout`, `renderPsychologyLayout`, and widget components; extract/upgrade the existing overflow tab bar into a first-class sticky horizontal scroller with snap + drag + arrow affordance; map each widget to exactly one conditional `activeTab === '...'` block; keep mobile `pb-nav` and desktop behavior unchanged. No new backend or data fetching.

**Tech Stack:** React 18 + TypeScript, Tailwind CSS (existing `no-scrollbar`, `snap-x`, `backdrop-blur`), `lucide-react` icons, `recharts`, `@dnd-kit` (unchanged), existing analytics widgets under `components/analytics/`.

---

## Current Context / Assumptions

- Home page in this repo is `components/Analytics.tsx` rendered as **Performance Analytics** (`App.tsx` / `components/mobile/views/*` routes to it). Verified: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx:806` returns `Performance Analytics` header and `activeTab` state `useState<'overview' | 'trades' | 'psychology' | 'advanced' | 'comparison' | 'cash' | 'reports' | 'session'>`.
- Existing tab bar already exists at `Analytics.tsx:820-833`: `flex overflow-x-auto no-scrollbar snap-x snap-mandatory gap-2 ... md:grid md:grid-cols-8` with `tabDefinitions:733-742`. So the request is not to create tabs from scratch but to (a) move them to the absolute top as a sticky horizontal scroller, (b) ensure full widget coverage per dedicated tab, (c) audit/move any orphaned widgets.
- Existing layouts to reuse:
  - `renderOverviewLayout() :744-796` — 6 KPI cards (4× `renderWidget` + 2 hardcoded Total P&L / Risk-Reward), `MomentumStreakWidget :774`, `EquityCurveWidget :780` + `DrawdownOverTimeWidget :783`, `CurrencyStrengthMeter :789` + `TradeGradeDistributionWidget :792`.
  - `renderPsychologyLayout() :459-637` — always `bg-[#000000]` — Tilt Score/Donut ↔ Radar toggle (`scoreToggled :289`, `DonutChart :211`, `RadarChart :527`), Key Insights & Warnings (`psychologyBriefSections :285`, `parsePsychologyBrief :88`), `PLByMindsetWidget :635` + `PLByPlanAdherenceWidget :636`.
  - Other tab blocks already conditional at `838-937`: `trades :838`, `advanced :851`, `comparison :867` (label Reports), `reports :907` (label Comparison → `ComparisonView`), `cash :909` (`CashTransactionsView`), `session :919` (`PerformanceBySession` + `TimeAnalysisMatrixWidget`).
- Widget components live under `components/analytics/` — e.g. `EquityCurveWidget.tsx`, `DrawdownOverTimeWidget.tsx`, `CurrencyStrengthMeter.tsx`, `TradeGradeDistributionWidget.tsx`, `SymbolPerformanceWidget.tsx`, `PairDistributionTreemapWidget.tsx`, `PerformanceBySession.tsx`, `TimeAnalysisMatrixWidget.tsx`, `StrategyPerformancePieChart.tsx`, `TradingMistakesBarChartWidget.tsx`, `RevenueMatrixWidget.tsx`, `DetailedStatistics.tsx`, `ReportView.tsx`, `ComparisonView.tsx`, `CashTransactionsView.tsx`, `MomentumStreakWidget.tsx`, `PLByMindsetWidget.tsx`, `PLByPlanAdherenceWidget.tsx`.
- `isDarkMode` prop controls card shells (`bg-[#000000] border-zinc-800` vs `bg-white border-slate-200`). Psychology tab is forced dark (`pageBackgroundClass :799-803`). That behavior must be preserved.
- File being planned is the **mobile** workspace: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/` — but `OneDrive/Desktop/jfxbeta8.8/components/Analytics.tsx` is a parallel copy that should receive the same patch (keep in sync or note to port).
- No existing tests for Analytics tab rendering were found in the scoping `search_files`; manual visual validation is the primary verification.

## Proposed Approach

1. Promote the tab bar to a **sticky top horizontal scroller** directly under the header (above all widget grids), with: `position: sticky; top: 0; z-index`, `overflow-x-auto`, `scrollbar-width: none`, `snap-x`, drag-scroll via native touch + optional left/right chevron fade affordance on desktop overflow. Keep current `tabDefinitions` order but ensure labels match spec (comparison→Reports, reports→Comparison, cash→Transactions) — they already do at `733-742`.
2. Re-map every widget into its dedicated tab block — audit current `Analytics.tsx:744-937` blocks against spec's 8 tabs and move any widget that is still orphaned or duplicated. No widget should render outside an `activeTab === '...'` guard.
3. Keep `renderWidget` and `renderOverviewLayout`/`renderPsychologyLayout` implementations unchanged where possible; only re-wire where they are invoked so each appears in exactly one tab.
4. Ensure mobile layout does not clip the sticky bar (handle `pb-nav`, safe-area, and `custom-scrollbar` container `806` overflow). Desktop: 8 tabs in `md:grid-cols-8` remains; mobile: horizontal scroller with snap.
5. Optional small extraction: `components/ui/HorizontalScroller.tsx` or inline div — YAGNI, prefer inline unless repeated.

## Step-by-Step Plan

### Task 1: Lock current Analytics.tsx tab inventory & create inventory checklist

**Objective:** Produce a single source-of-truth checklist of all widgets currently rendered and their target tab.

**Files:**
- Read: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx:733-950`
- Read: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/analytics/*.tsx` (glob)
- Create: Checklist comment at top of `Analytics.tsx` (or external doc, not committed as runtime code) — inline TODO list is fine for planning but remove before final commit.

**Step 1:** Open `Analytics.tsx` and copy `tabDefinitions` and each `activeTab ===` block into a temporary markdown table mapping widget → current tab → spec tab.
**Step 2:** Compare against spec list (overview 10 widgets/rows, trades 2, psychology 4, session 2, advanced 3, comparison 2 + header, reports 1, cash 1). Flag any missing (e.g. is `Risk/Reward` hardcoded card duplicated in overview? Check).
**Step 3:** Save checklist; no code change yet.

**Verification:** `grep -n "renderWidget\|MomentumStreak\|EquityCurve\|Drawdown\|CurrencyStrength\|TradeGrade\|SymbolPerformance\|PairDistribution\|PLByMindset\|PLByPlanAdherence\|PerformanceBySession\|TimeAnalysisMatrix\|StrategyPerformance\|TradingMistakes\|RevenueMatrix\|DetailedStatistics\|ReportView\|ComparisonView\|CashTransactionsView" components/Analytics.tsx` lists every widget.

### Task 2: Promote tab bar to sticky top horizontal scroller

**Objective:** Make the tab bar the first element under the sticky header, sticky itself, with proper horizontal scroll UX.

**Files:**
- Modify: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx:805-834` (container + header + tab bar)
- Modify: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/index.css` (add `.no-scrollbar` / snap helper if missing, and sticky scroller shadow/fade)

**Step 1: Write failing visual test (manual / script)**

Create `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/test/analytics-tabs-scroller.test.tsx` (or use existing test infra) asserting tab bar has `sticky top-0` and `overflow-x-auto snap-x`:

```tsx
import { render, screen } from '@testing-library/react';
import Analytics from '../components/Analytics';
test('tab bar is sticky horizontal scroller at top', () => {
  render(<Analytics isDarkMode trades={[]} userProfile={{} as any} onViewChange={() => {}} />);
  const bar = screen.getByRole('tablist'); // add role or test id to tab bar container
  expect(bar.className).toMatch(/sticky/);
  expect(bar.className).toMatch(/overflow-x-auto/);
  expect(bar.className).toMatch(/snap-x/);
});
```

**Step 2:** Run `npm test -- test/analytics-tabs-scroller.test.tsx -v` — expect FAIL (role not found / class missing).

**Step 3: Minimal implementation**

In `Analytics.tsx`, restructure return `806`:

```tsx
// Outer was: <div className="w-full h-full overflow-y-auto ... p-...">
// Header was: <header className="mb-6 flex flex-col gap-4"> ... title + tab bar together

// Change to:
// 1) Keep outer scroll container as is
// 2) Header title row stays non-sticky
// 3) Tab bar becomes its own sticky sibling immediately below header:
<header className="mb-4 ..."> {/* only title */}
  <div className="flex items-center justify-between">...</div>
</header>
<nav role="tablist" aria-label="Analytics sections"
  className={`sticky top-0 z-20 -mx-4 sm:-mx-6 lg:-mx-10 px-4 sm:px-6 lg:px-10 py-2 flex overflow-x-auto no-scrollbar snap-x snap-mandatory gap-2 border-b backdrop-blur-xl ${pageIsLight ? 'bg-white/90 border-slate-200' : 'bg-black/80 border-zinc-800'}`}>
  {tabDefinitions.map(tab => (
    <button role="tab" aria-selected={activeTab===tab.id} ... className={`shrink-0 snap-center ... ${activeTab===tab.id ? ... : ...}`} />
  ))}
</nav>
```

Remove old inline tab bar `820-833`. Keep `pageBackgroundClass` on outer.

Add fade affordance optionally: `after:absolute after:right-0 after:top-0 after:h-full after:w-6 after:bg-gradient-to-l after:from-black/20` when `scrollWidth > clientWidth`.

**Step 4:** Re-run test — expect PASS. Visual check: `npm run dev` → resize to 360px, swipe tabs horizontally, confirm snap, sticky on scroll, no clipping by `pb-nav`.

**Step 5: Commit**

```bash
git add components/Analytics.tsx index.css test/analytics-tabs-scroller.test.tsx
git commit -m "feat(analytics): sticky horizontal scroller tab bar at top"
```

### Task 3: Re-wire overview tab — ensure 6 KPI + 4 widget rows per spec

**Objective:** Make `renderOverviewLayout()` exactly match spec §1, with 6 KPI cards grid-cols-6 and 4 rows. Ensure no widget leaks elsewhere.

**Files:**
- Modify: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx:639-707` (renderWidget cases for winRate/profitFactor/grossProfit/grossLoss/riskReward), `:744-796` (overview layout)

**Step 1: Failing test**

Add to `test/analytics-tabs-scroller.test.tsx`:

```tsx
test('overview tab renders 6 KPI cards + momentum + equity/drawdown + currency/grade', () => {
  const { container } = render(<Analytics ... activeTab override via initial state or click Overview />);
  // After clicking overview, 6 KPI cards visible
  expect(container.textContent).toMatch(/Win Rate/);
  expect(container.textContent).toMatch(/Profit Factor/);
  expect(container.textContent).toMatch(/Gross Profit/);
  expect(container.textContent).toMatch(/Gross Loss/);
  expect(container.textContent).toMatch(/Total P\/L/);
  expect(container.textContent).toMatch(/Risk\/Reward/);
});
```

Expect FAIL if any KPI mis-placed.

**Step 2: Implementation**

Confirm `744-796`:
- Row 1: `grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3` wrapping 4× `renderWidget('winRate'|'profitFactor'|'grossProfit'|'grossLoss')` + 2 hardcoded divs (Total P&L using `currencySymbol + stats.netProfit :758`, Risk/Reward using `avgWin/avgLoss :765-767`). No change needed unless spec's Risk/Reward hardcoded card differs from `renderWidget('riskReward')` — keep hardcoded per spec (not `renderWidget` version) to avoid duplicate.
- Row 2: `MomentumStreakWidget :774`
- Row 3: `EquityCurveWidget :780` (xl:col-span-3) + `DrawdownOverTimeWidget :783` (xl:col-span-2)
- Row 4: `CurrencyStrengthMeter :789` + `TradeGradeDistributionWidget :792`

Ensure `renderWidget` cases `'winRate'|'profitFactor'|'grossProfit'|'grossLoss'` remain `642-676` and are not also used elsewhere. Wire grid to spec's `gap-3` and `min-h` as already done.

**Step 3:** Test PASS.

**Step 4: Commit**

```bash
git add components/Analytics.tsx
git commit -m "feat(analytics): wire overview tab to spec — 6 KPI + 4 rows"
```

### Task 4: Re-wire trades tab (:842-851) — two widgets only

**Objective:** Trades tab must render exactly `SymbolPerformanceWidget` and `PairDistributionTreemapWidget` and nothing else.

**Files:**
- Modify: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx:838-847`
- Read: `components/analytics/SymbolPerformanceWidget.tsx`, `PairDistributionTreemapWidget.tsx` for props

**Step 1: Failing test** — assert when activeTab='trades', container contains SymbolPerformance & PairDistribution but not EquityCurve.

**Step 2: Implementation**

Ensure block is:

```tsx
{activeTab === 'trades' && (
  <div className="space-y-6 pb-20">
    <div className="grid grid-cols-1 gap-4">
      <SymbolPerformanceWidget trades={completedTrades} isDarkMode={isDarkMode} currencySymbol={currencySymbol} onInfoClick={() => handleOpenHelp('symbolPerformance')} />
    </div>
    <div className="grid grid-cols-1 gap-4">
      <PairDistributionTreemapWidget trades={completedTrades} isDarkMode={isDarkMode} currencySymbol={currencySymbol} onInfoClick={() => handleOpenHelp('pairDistribution')} />
    </div>
  </div>
)}
```

Remove any stray `SymbolPerformance`/`PairDistribution` outside this guard.

**Step 3:** Pass + commit `feat(analytics): trades tab — SymbolPerformance + PairDistribution`.

### Task 5: Re-wire psychology tab — keep forced bg-[#000000] + exact 3 sections per spec

**Objective:** `renderPsychologyLayout()` at `:459-637` stays always dark `bg-[#000000]`, with Left Tilt/Radar toggle, Right Key Insights & Warnings, Bottom PLByMindset + PLByPlanAdherence.

**Files:**
- Modify: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx:459-637`, `:799-803`

**Step 1: Test** — when `activeTab==='psychology'`, `container.firstChild` has `bg-[#000000]` class and contains `Tilt Score`/`Performance Radar` toggle and `Key Insights`.

**Step 2: Implementation**

- Keep `pageBackgroundClass :799` branch `activeTab === 'psychology' ? 'bg-[#000000] text-zinc-200'` — do not change.
- Keep `renderPsychologyLayout` grid `lg:grid-cols-[minmax(0,0.95fr)_minmax(0,2.05fr)] :461`, `DonutChart :211` vs `RadarChart :527` driven by `scoreToggled :289`, `MINDSETS :201` (Confident/Neutral/Hesitant/Anxious/FOMO), `psychologyBriefSections :285` from `dailyPsychologyInsights`, `parsePsychologyBrief :88` tones `insight/warning/action :145`, bottom `PLByMindsetWidget :635` + `PLByPlanAdherenceWidget :636`.
- No move — just verify conditional is only `activeTab === 'psychology' && renderPsychologyLayout()` at `849`.

**Step 3:** Commit.

### Task 6: Re-wire session tab (:919-937) — PerformanceBySession + TimeAnalysisMatrix

**Objective:** Session tab renders `PerformanceBySession` (Market Sessions + Hourly + Daily under one component) and `TimeAnalysisMatrixWidget`.

**Files:**
- Modify: `Analytics.tsx:919-937`

**Step 1: Test** — session tab contains `Market Sessions` or `PerformanceBySession` and `TimeAnalysisMatrixWidget`, not `StrategyPerformance`.

**Step 2: Implementation** — ensure block exactly as spec:

```tsx
{activeTab === 'session' && (
  <div className="space-y-12 pb-20">
    <PerformanceBySession trades={completedTrades} isDarkMode={isDarkMode} currencySymbol={currencySymbol}
      onMarketSessionsInfoClick={() => handleOpenHelp('marketSessions')}
      onHourlyPerformanceInfoClick={() => handleOpenHelp('hourlyPerformance')}
      onDailyActivityInfoClick={() => handleOpenHelp('dailyActivity')} />
    <TimeAnalysisMatrixWidget trades={completedTrades} isDarkMode={isDarkMode} currencySymbol={currencySymbol} onInfoClick={() => handleOpenHelp('timeAnalysis')} />
  </div>
)}
```

`PerformanceBySession` internally handles the three sub-widgets — do not split.

**Step 3:** Commit.

### Task 7: Re-wire advanced tab (:851-865) — 3 widgets

**Objective:** Advanced = `StrategyPerformancePieChart` + `TradingMistakesBarChartWidget` on row 1 (xl:grid-cols-2), `RevenueMatrixWidget` full-width row 2.

**Files:**
- Modify: `Analytics.tsx:851-865`

**Step 1: Test** accordingly.

**Step 2: Implementation** — verify block already matches spec; keep `min-h-[280px]` and `w-full min-h-[320px]` wrappers.

**Step 3:** Commit.

### Task 8: Re-wire comparison (label Reports) tab (:867-905)

**Objective:** Tab `id:'comparison'` labeled `Reports` must show header + disabled Generate PDF Report button, `DetailedStatistics` (`stats` + `userProfile`), and `ReportView` (`trades/equityData/stats/reportWidgets :898`).

**Files:**
- Modify: `Analytics.tsx:733-742` (verify label), `:867-905`

**Step 1: Test** — comparison tab contains `Detailed Performance Report` header, disabled button, `DetailedStatistics`.

**Step 2: Implementation** — keep existing `867-905` block; ensure `reportWidgets :301` (includes `allWidgetsOrder` + `timeAnalysis|perfByPair|strategyPerf|executionTable`) is passed correctly. Button stays `disabled` at `877-881` — per request disabled is intentional.

**Step 3:** Commit.

### Task 9: Re-wire reports (label Comparison) tab (:907 single widget)

**Objective:** `reports` tab (label Comparison) renders single widget `ComparisonView`.

**Files:**
- Modify: `Analytics.tsx:907`

**Step 1: Test** — reports tab contains `ComparisonView` only.

**Step 2:** Ensure `{activeTab === 'reports' && <ComparisonView ... />}` at `907`.

**Step 3:** Commit.

### Task 10: Re-wire cash (label Transactions) tab (:909-917)

**Objective:** `cash` tab (label Transactions) renders single view `CashTransactionsView` (which contains Transaction Momentum sub-widget).

**Files:**
- Modify: `Analytics.tsx:909-917`

**Step 1: Test** likewise.

**Step 2:** Ensure `{activeTab === 'cash' && <CashTransactionsView ... onCashTransactionsInfoClick / onTransactionMomentumInfoClick />}`

**Step 3:** Commit.

### Task 11: Final sweep — remove any orphaned widget renders outside tab guards

**Objective:** No widget should render outside `activeTab === '...'` after the above wiring.

**Files:**
- Modify: `Analytics.tsx` (search full file)
- Read: `components/Dashboard.tsx` if Dashboard also hosts analytics widgets (verify not double-rendering on home)

**Step 1:** Run `grep -n "renderWidget\|Widget\|View\|Chart" components/Analytics.tsx | grep -v "import\|case '\|//"` and categorize each hit by whether it sits inside an `activeTab` guard. Expect 0 orphans.

**Step 2:** If any widget found in `DndContext` sortable area but outside tab blocks (`714-722` drag handling is legacy — may be unused after tab refactor). Either delete the legacy sortable grid (if replaced by per-tab grids) or gate it behind `activeTab === 'overview'` refactor's DndContext already wraps overview. `getColSpan :699` and `arrayMove :721` may become dead code if DndContext is removed from overview — keep if overview still draggable, else remove.

**Step 3:** Commit `chore(analytics): remove orphaned widget renders`.

### Task 12: Sync to jfxbeta8.8 mirror & mobile views

**Objective:** Mirror the same tab restructuring in `OneDrive/Desktop/jfxbeta8.8/components/Analytics.tsx` and check `jfx-mobile/components/mobile/views/*` don't duplicate analytics widgets.

**Files:**
- Modify: `C:/Users/pheme/OneDrive/Desktop/jfxbeta8.8/components/Analytics.tsx` (same patch as jfx-mobile)
- Read: `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/mobile/MobileAnalyticsView.tsx` if exists — ensure it delegates to `Analytics.tsx` or is removed, not duplicating widget logic.

**Step 1:** `diff jfx-mobile/components/Analytics.tsx jfxbeta8.8/components/Analytics.tsx` — apply same edits.

**Step 2:** If mobile wrappers exist, make them simply render `<Analytics isDarkMode trades={trades} ... />` with no extra widget injection.

**Step 3:** Commit.

### Task 13: Visual QA, a11y, and edge cases

**Objective:** Ensure sticky scroller UX, state persistence, and dark/light behaviors are correct.

**Files:** none or `test/*` additions.

**Manual checks:**
- Desktop 1536px+: all 8 tabs visible (`md:grid-cols-8`), no scroll, clicking each shows correct widgets, URL state preserved (if using `activeTab` in URL, keep as-is).
- Mobile 360px: swipe scroller must snap, sticky while scrolling long widget content, `pb-20` bottom padding prevents `MobileNav` island (pb-10) overlap. Verify `pageIsLight` vs forced dark `psychology` tab still pure `bg-[#000000]` for cards.
- Empty states: `completedTrades.length === 0` — each widget's empty/loader (`PsychologyAnalyzeLoader/EmptyState :44`) still renders, no crash.
- Help drawer: `WidgetHelpDrawer :940` still opens from each widget's `onInfoClick`.
- Print/report path: `ReportView` still receives `equityData :326-356` with cashTransactions merged.

**Edge:** `allWidgetsOrder` drag reordering — if drag is retained, only active in overview, persist via `useLocalStorage('analytics_bento_order') :293`.

**Commit docs/screenshots.**

---

## Files Likely to Change

- `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/Analytics.tsx` — primary (header + sticky scroller + 8 tab conditional blocks, tabDefinitions, pageBackgroundClass, renderWidget/renderOverviewLayout/renderPsychologyLayout wiring)
- `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/index.css` — `.no-scrollbar`, snap, sticky scroller fade/gradient (small)
- `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/analytics/*.tsx` — no logic change, just verified props; possibly tiny prop wiring fixes
- `C:/Users/pheme/OneDrive/Desktop/jfxbeta8.8/components/Analytics.tsx` — mirror patch
- `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/components/mobile/views/*` — verify delegation, no duplicate widgets
- `C:/Users/pheme/OneDrive/Desktop/jfx-mobile/test/analytics-tabs-scroller.test.tsx` — new (optional) — tab bar sticky + per-tab widget presence assertions
- `.hermes/plans/*.md` — this plan

## Tests / Validation

- Unit/visual: new test file `test/analytics-tabs-scroller.test.tsx` covering sticky scroller classes and per-tab widget presence (8 tests). Run: `npm test -- test/analytics-tabs-scroller.test.tsx -v` expected PASS after Task 2-10.
- Type check: `npx tsc --noEmit` (or `npm run lint` per `package.json`) — expect no new type errors (widget prop signatures unchanged).
- Manual: `npm run dev` → open `http://localhost:5173` (or Vite host) → hard refresh — check every tab's widget list matches spec rows, sticky scroller swipes on mobile, no orphan renders, `MobileNav` pb-10 does not cover tab content.

## Risks, Tradeoffs, and Open Questions

- **Risk:** `DndContext` drag reordering currently assumes a single bento grid for all widgets; after per-tab split, drag state (`allWidgetsOrder :293`) only applies to overview's subset. Tradeoff: limit drag to overview KPIs / keep `allWidgetsOrder` for `reportWidgets` only. Decision: keep drag only if overview row 1 needs it; otherwise remove `DndContext` wrapper to simplify.
- **Risk:** Sticky scroller inside an `overflow-y-auto` container (`806: w-full h-full overflow-y-auto`) — `position: sticky` needs the scroll container to be the nearest overflow ancestor, which it is, but test on Safari iOS (backdrop-blur + sticky can jank). Mitigation: give scroller `transform: translateZ(0)` and keep it inside the same scroll container.
- **Risk:** `pageIsLight` toggling causes background flash when switching into psychology (forced dark). Keep `pageBackgroundClass :799-803` as-is; do not animate background.
- **Tradeoff:** Keeping `tabDefinitions` as `8` with `md:grid-cols-8` looks sparse on desktop; spec asks for scroller even on desktop — if spec wants always-scroller, replace `md:grid` with always `flex overflow-x-auto` and keep grid only above `lg`. Plan preserves scroller on mobile, grid on desktop (current code) — can flip to always scroller if UX review prefers.
- **Open question:** Should `activeTab` be synced to URL (`?tab=overview`) for deep-linking/sharing? Currently `useState('overview')` is in-memory only. Not in scope unless requested — leave as state.
- **Open question:** File shows two apps (`jfx-mobile` and `jfxbeta8.8`) — which is source of truth? Plan targets `jfx-mobile` first, then mirrors to `jfxbeta8.8`; confirm deploy target before final merge.
- **Risk:** `index-DD7wG-PN.css` / dist is built artifact — do not edit directly.

