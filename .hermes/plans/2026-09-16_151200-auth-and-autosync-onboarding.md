# Plan: Fix auth registration confusion + auto-sync PC onboarding

Date: 2026-09-16
Author: hermes (plan mode)
Status: draft — not yet implemented

## Goal
Make registration and "auto sync via PC" self-explanatory for beta testers, so a first-time user can create an account and connect a trading terminal without asking for help — without changing desktop/shared styling.

## Current context / assumptions

- App is `jfx-mobile` at `~/Downloads/jfx-mobile` (flat layout, no `src/`). Prod is Vite + React + Capacitor APK (`experiment/mobile-apk`). Dev loop: `npm run dev` (Vite), verify with `npm run test` / `npm run lint` / `npm run build`. Tests run via `node scripts/with-esbuild.cjs vitest`.
- Repo rule (from Memory + user profile): **scope all UI/feature changes to the mobile version only** — `components/mobile/**`, `MobileLayout`, and `.mobile-settings` CSS in `index.css`. Do not touch shared/desktop markup in `components/Auth.tsx`, `components/EASetup.tsx`, `App.tsx` desktop branches. Where a shared file must be touched (e.g. wiring a handler), keep the desktop rendering byte-identical and gate mobile behavior behind `isMobile` / CSS or a mobile-only wrapper view.
- Auth lives in `components/Auth.tsx` (presentational) + `services/authService.ts` (Supabase `signUp`/`signInWithPassword`) + `hooks/useAuth.ts` (session boot, profile load). E2E flow: `App.tsx` renders `<Auth>` when `!isAuthenticated && !isDemoMode`, then `components/Onboarding.tsx` for `!onboarded`, then `components/EASetup.tsx` for `syncMethod === 'EA_CONNECT'` / the "Choose Your Connection" screen.
- Known auth papercuts from reading `components/Auth.tsx:1-221`:
  - `Continue with Google` button at `102` is dead — no `onClick` (so testers tap it, nothing happens). `services/authService.ts` has no `signInWithOAuth`/`signInWithOtp` method, so the button should not be shown as enabled.
  - `Forgot?` button at `147` is dead — no handler, no `resetPasswordForEmail` flow.
  - Register view reuses the same two fields (email + password) with no confirm-password, no password rules hint, no inline validation, and `toggleView()` at `54-59` wipes typed values (annoying when you mis-tapped). Supabase's raw `err.message` is shown verbatim — jargon-y on mobile.
  - No "check your email to verify" messaging — `authService.signUp` at `5-16` uses default Supabase email confirm, but `Auth.tsx:42-44` calls `onRegister()` immediately, so the user sees the app as logged-in with no clue about verification.
- Auto-sync confusion from `components/EASetup.tsx` (currently `2560` lines, actually the Bridge component — exported default `Bridge` but imported as `EASetup` in `App.tsx:13`). Key spots read:
  - `120` — `if (!connectionMode || isDemoMode)` renders the "Choose Your Connection" screen with 3 cards built in `options` (`Desktop Bridge` / `cTrader` / `CSV`) at ~`255-290`. Testers say "don't know how to connect via auto sync PC" — the Bridge card's copy at `271` ("Install the JournalFX Bridge application on your Windows desktop...") assumes a Windows PC + MT5 + manual .exe download, which is alien to a phone-only tester.
  - Bridge setup wizard at `1195-1430` (`bridgeSteps`, `step === 0..2`): download `.exe` at `1314`, "open the app and start the bridge" at `1331`, "waiting for connection" at `1356`. Names are inconsistent (`EA_CONNECT` / `Desktop Bridge` / `JournalFX Bridge app` / `syncKey` at `~1160`), and there is no "which method do I pick?" guidance for MT5-on-phone users vs cTrader users vs CSV.
  - `useConnectionMode.ts:1-61` persists `jfx_connection_mode_<userId>` in localStorage; `App.tsx:1116` auto-navigates to `ea-setup` when `profile.syncMethod === 'EA_CONNECT'`. No mobile-specific help sheet or tooltip.
- Mobile surface currently is `components/mobile/MobileLayout.tsx` + `components/mobile/MobileDrawer.tsx` + `components/mobile/views/*`. `components/mobile/**` today has almost no sync help — `grep` found only drawer references. So the fix must add mobile-only wrappers/sheets that explain registration + sync without duplicating desktop logic.
- Assumes Supabase auth is email+password with optional Google OAuth (not yet configured) and that the team does NOT want to change the DB schema (no new `profiles` columns) — only service methods + UI. If Google OAuth is desired, it needs a Supabase Dashboard redirect URL config; plan treats it as optional.
- Assumes "auto sync pc" means the Desktop Bridge (Windows .exe + MT5). If beta feedback instead meant "auto sync from phone MT5", the alternative is the cTrader OAuth path or CSV import — plan adds an explicit chooser that disambiguates.
- Network here is slow; avoid new heavy deps. Prefer `lucide-react` icons already in use and plain Tailwind classes already in the codebase.

## Architecture / proposed approach

Keep the shared `Auth.tsx`/`EASetup.tsx` logic intact and add thin mobile-only wrappers: a `components/mobile/views/MobileAuthView.tsx` (or inline `.mobile-settings` CSS patches) for registration affordances, and a `components/mobile/MobileSyncHelpSheet.tsx` bottom sheet + a 15-second inline `BridgeHelpBanner` on the Bridge setup screen, both gated to `.mobile-settings` / `isMobile`. Fix the dead buttons (disable or wire them) in place with no desktop visual change; add inline validation + password hint + "check email" post-register notice behind the same file but with classes that only shift layout under `.mobile-settings`.

No new tables, no new backend route; all new state is localStorage (`jfx_mobile_seen_sync_help_<userId>`) or in-memory. Where `authService` needs new methods (`signInWithOAuth`, `sendPasswordResetEmail`), add them in one place and re-export.

## Step-by-step tasks

Each task is 2-5 min. Follow TDD where marked: write failing test → run → implement minimally → run → commit. Use `npm run test -- <path> --run 2>&1 | tail -30` for verification (expected output noted per task).

### 0) Baseline — reproduce the confusion without code changes
- Files to read: `components/Auth.tsx`, `services/authService.ts`, `components/EASetup.tsx:339-445` (Choose screen), `components/EASetup.tsx:1125-1430` (Bridge wizard), `components/mobile/MobileLayout.tsx`, `hooks/useConnectionMode.ts`, `App.tsx:1110-1150` (onboarding navigation).
- Create a throwaway note `tmp/beta-feedback-repro.md` (do not commit):
  ```
  # Repro
  1. npm run dev, open http://127.0.0.1:5173 in desktop + mobile emulation.
  2. Tap "Continue with Google" — nothing happens (no onClick).
  3. Tap "Register" -> type short password `123` -> submit -> raw Supabase error string, no inline hint.
  4. Register with valid email -> immediate redirect via onRegister(), no "check your inbox" copy.
  5. After onboarding, open ea-setup -> "Choose Your Connection" 3 cards with no "which one do I need?" guidance; Desktop Bridge card assumes Windows PC.
  6. Open Desktop Bridge Setup -> 3 steps but no explicit "do I need a PC?" disclaimer.
  ```
- Verify: `npm run lint 2>&1 | head -20` should be clean; `npm run test -- --run 2>&1 | tail -10` should pass existing suites (AIChat, constants, disciplineScore, etc.). Commit: none (docs/throwaway only).

### 1) TDD: service layer — add `sendPasswordResetEmail` + `signInWithOAuth` helpers
- Files: `services/authService.ts`, `services/authService.test.ts` (new, colocated).
- Write `services/authService.test.ts` first (vitest, mocked `lib/supabase`):
  ```ts
  import { describe, it, expect, vi, beforeEach } from 'vitest';
  import { supabase } from '../lib/supabase';
  vi.mock('../lib/supabase', () => ({
    supabase: { auth: {
      resetPasswordForEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
      signInWithOAuth: vi.fn().mockResolvedValue({ data: { url: 'https://...' }, error: null }),
      signUp: vi.fn(), signInWithPassword: vi.fn(), signOut: vi.fn(), getUser: vi.fn(), 
    }}
  }));
  import { authService } from './authService';
  describe('authService extras', () => {
    beforeEach(() => vi.clearAllMocks());
    it('sendPasswordResetEmail delegates to supabase', async () => {
      const { error } = await authService.sendPasswordResetEmail('a@b.com');
      expect(error).toBeNull();
      expect(supabase.auth.resetPasswordForEmail).toHaveBeenCalledWith('a@b.com', expect.any(Object));
    });
    it('signInWithOAuth delegates', async () => {
      const res = await authService.signInWithOAuth('google');
      expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google' }));
    });
  });
  ```
- Run: `npm run test -- services/authService.test.ts --run` → expect FAIL (methods missing).
- Implement in `services/authService.ts` (append to `authService` object):
  ```ts
  async sendPasswordResetEmail(email: string) {
    const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/reset` : undefined,
    });
    return { data, error };
  },
  async signInWithOAuth(provider: 'google' | 'apple' | 'github') {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined },
    });
    return { data, error };
  },
  ```
- Run: `npm run test -- services/authService.test.ts --run` → expect PASS (2 passed). Then `npm run test -- --run 2>&1 | tail -10` full suite still green. Commit: `feat(auth): add password-reset + OAuth helpers with tests`.

### 2) Auth UI — dead buttons: disable Google until OAuth is configured; wire Forgot? flow
- File: `components/Auth.tsx`.
- In plan mode do not edit, but implementer should:
  - For the Google button at `~102-111`: add `disabled` + `title` and keep desktop rendering identical. Under `.mobile-settings` via `index.css`, grey it out more aggressively. Prefer `disabled` now (YAGNI — no OAuth redirect config yet) over wiring `authService.signInWithOAuth('google')`. If product confirms Google OAuth is live, replace `disabled` with `onClick={async () => { const {error} = await authService.signInWithOAuth('google'); if(error) setError(error.message); }}`.
  - For `Forgot?` at `147`: wire to a small inline form. Add state `const [showReset, setShowReset] = useState(false); const [resetSent, setResetSent] = useState(false);`. Change the `Forgot?` button to `onClick={() => setShowReset(v=>!v)}`. Below the password field, conditionally render:
    ```tsx
    {showReset && (
      <div className="rounded-2xl border border-indigo-500/20 bg-indigo-500/5 p-3 flex gap-2">
        <input value={email} onChange={e=>setEmail(e.target.value)} placeholder="Email for reset link" className="flex-1 bg-transparent outline-none text-[13px]" />
        <button type="button" onClick={async ()=>{
          if(!email) return setError('Enter your email first.');
          const {error} = await authService.sendPasswordResetEmail(email);
          if(error) setError(error.message); else { setResetSent(true); setShowReset(false); }
        }} className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Send link</button>
      </div>
    )}
    {resetSent && <p className="text-[11px] font-bold text-emerald-600">Check your inbox for a reset link.</p>}
    ```
  - Keep the existing `handleSubmit` structure; add early-return `if(!email || !password)` validation before `setIsLoading(true)` so the loading spinner does not flash on a trivial error (move the check in the `else` branch up). Map common Supabase messages to friendly strings (`"Invalid login credentials"` → `"Wrong email or password."`).
- Verify: `npm run lint 2>&1 | head -20` clean; manual: mobile emulation — Google button is `aria-disabled`/`disabled`, Forgot? expands inline and sends link. Commit: `fix(auth): disable dead Google button and wire Forgot password`.

### 3) Auth UI — registration affordances (mobile-only visual changes)
- File: `components/Auth.tsx` + `index.css` (append under `.mobile-settings` section — search for existing `.mobile-settings` rules near end of file).
- Add to `Auth.tsx` state: `const [confirmPassword, setConfirmPassword] = useState('');` and clear it in `toggleView`. Add UI only when `!isLoginView`:
  ```tsx
  {!isLoginView && (
    <div className="group">
      <label className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 mb-2.5 block ml-1">Confirm password</label>
      <div className="relative">
        <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
        <input type={showPassword ? "text" : "password"} value={confirmPassword} onChange={e=>setConfirmPassword(e.target.value)}
          placeholder="Repeat password" className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-4 font-bold text-[13px] outline-none focus:border-indigo-500 transition-all placeholder:opacity-30`} />
      </div>
    </div>
  )}
  ```
- Add inline hint under password field always visible in register mode:
  ```tsx
  {!isLoginView && <p className="px-1 text-[11px] leading-relaxed text-zinc-500">Use 8+ characters. You will use this to sign in next time.</p>}
  ```
- Add submit-time checks in the `else` branch before `signUp`:
  ```ts
  if (password.length < 8) { setError("Password must be at least 8 characters."); setIsLoading(false); return; }
  if (password !== confirmPassword) { setError("Passwords do not match."); setIsLoading(false); return; }
  ```
- After successful `signUp`, keep existing `onRegister()` but also show an inline banner above the toggle link (no navigation change — implementer decides if `onRegister` should be delayed; prefer showing banner for 2s then calling `onRegister` so user reads it):
  ```tsx
  {isLoginView ? null : showVerifyNote && (
    <div className="mt-4 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 p-3 text-[11px] font-bold text-emerald-700">
      Account created — check your inbox to verify your email, then sign in.
    </div>
  )}
  ```
  with `const [showVerifyNote, setShowVerifyNote] = useState(false);` set on success.
- Mobile-only styling: in `index.css` under `.mobile-settings`, add
  ```css
  .mobile-settings .auth-hints { display: block; }
  /* keep desktop Auth.tsx rendering pixel-identical — only tighten spacing on mobile */
  .mobile-settings [class*="Auth"] h2 { letter-spacing: -0.02em; }
  ```
  and tag the hint `<p>` with `className="auth-hints hidden sm:block"` so desktop hides the extra vertical density if desired — or simply rely on mobile media query already in file.
- Verify: `npm run test -- --run 2>&1 | tail -10` still green; `npm run lint` clean; manual mobile check: register shows confirm + 8-char hint, short/mismatch shows friendly inline error, success shows verify banner. Commit: `feat(auth): inline register hints + confirm + verify banner (mobile-gated)`.

### 4) TDD: "Which method do I need?" helper — pure function + tests
- New file: `lib/connectionHelp.ts` (no new dep).
- Spec:
  ```ts
  export type TerminalKind = 'mt5-phone' | 'mt5-pc' | 'ctrader' | 'unknown';
  export function recommendConnection(terminal: TerminalKind): 'bridge' | 'ctrader' | 'csv';
  // mt5-pc -> 'bridge', ctrader -> 'ctrader', mt5-phone -> 'csv' with note "phone MT5 needs bridge on PC or CSV", unknown -> 'csv'
  export function helpCopy(mode: 'bridge'|'ctrader'|'csv'): { title: string; bullets: string[] };
  ```
- Create `lib/connectionHelp.test.ts` first:
  ```ts
  import { describe, it, expect } from 'vitest';
  import { recommendConnection, helpCopy } from './connectionHelp';
  describe('connectionHelp', () => {
    it('recommends bridge for mt5-pc', () => expect(recommendConnection('mt5-pc')).toBe('bridge'));
    it('recommends ctrader for ctrader', () => expect(recommendConnection('ctrader')).toBe('ctrader'));
    it('falls back to csv for phone', () => expect(recommendConnection('mt5-phone')).toBe('csv'));
    it('helpCopy bridge mentions Windows + MT5', () => expect(helpCopy('bridge').bullets.join(' ')).toMatch(/Windows/i));
  });
  ```
- Run: `npm run test -- lib/connectionHelp.test.ts --run` → FAIL, then implement file to pass. Commit: `feat(sync): add connectionHelp recommender with tests`.

### 5) Auto-sync chooser — add "Which one do I need?" banner + mobile bottom sheet
- Files: new `components/mobile/MobileSyncHelpSheet.tsx`, edit `components/EASetup.tsx` (small insertion at `~342-350` header), edits `components/mobile/MobileLayout.tsx` if needed to expose a help entry, plus `index.css` mobile tweaks.
- `MobileSyncHelpSheet.tsx` spec (copy-pasteable scaffold):
  ```tsx
  import React from 'react';
  import { X, Monitor, Layers, FileSpreadsheet } from 'lucide-react';
  export const MobileSyncHelpSheet: React.FC<{ open: boolean; onClose: () => void; onPick: (m: 'bridge'|'ctrader'|'csv')=>void }> = ({ open, onClose, onPick }) => {
    if (!open) return null;
    return (
      <div className="fixed inset-0 z-[80] flex items-end justify-center">
        <div className="absolute inset-0 bg-black/60" onClick={onClose} />
        <div className="relative w-full max-w-[560px] rounded-t-[28px] bg-[#0f0f0f] border border-white/10 p-5 pb-8 animate-in slide-in-from-bottom duration-300">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-black uppercase tracking-[0.2em] text-white">Which sync do I need?</h3>
            <button onClick={onClose} className="w-9 h-9 rounded-xl bg-white/5 border border-white/10 grid place-items-center text-zinc-400"><X size={16}/></button>
          </div>
          <ul className="mt-4 grid gap-3">
            <li><button onClick={()=>onPick('bridge')} className="w-full text-left rounded-2xl border border-[#FF4F01]/20 bg-[#FF4F01]/8 p-4 flex gap-3"><Monitor size={18} className="text-[#FF4F01] mt-0.5"/><span className="text-sm text-white font-bold">I trade MT5 on a Windows PC → Desktop Bridge <span className="text-zinc-500 font-medium block text-xs mt-1">Needs the Windows app + MT5 open. One-time setup on your PC.</span></span></button></li>
            <li><button onClick={()=>onPick('ctrader')} className="w-full text-left rounded-2xl border border-[#FF5B00]/20 bg-[#FF5B00]/5 p-4 flex gap-3"><Layers size={18} className="text-[#FF5B00] mt-0.5"/><span className="text-sm text-white font-bold">My broker uses cTrader → cTrader OAuth <span className="text-zinc-500 font-medium block text-xs mt-1">No download. You log in with cTrader ID.</span></span></button></li>
            <li><button onClick={()=>onPick('csv')} className="w-full text-left rounded-2xl border border-[#8B5CF6]/20 bg-[#8B5CF6]/5 p-4 flex gap-3"><FileSpreadsheet size={18} className="text-[#8B5CF6] mt-0.5"/><span className="text-sm text-white font-bold">I trade on my phone or want to test → CSV import <span className="text-zinc-500 font-medium block text-xs mt-1">Export trades from MT5/Exness/any broker and import here.</span></span></button></li>
          </ul>
          <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">Phone-only MT5 cannot auto-sync without a Windows PC. Use CSV until you have PC access — you are not stuck.</p>
        </div>
      </div>
    );
  };
  ```
- In `components/EASetup.tsx`, just below the `<h1>Choose Your Connection</h1>` at `342-350`, insert (mobile-gated via CSS class `mobile-sync-which-banner` that is `hidden` on desktop, `block` under `.mobile-settings`):
  ```tsx
  const [showWhichHelp, setShowWhichHelp] = React.useState(false);
  // ... in header:
  <button onClick={()=>setShowWhichHelp(true)} className="mobile-sync-which-banner hidden mt-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[11px] font-black uppercase tracking-wide text-zinc-300">
    Which one do I need? <Info size={12} className="text-[#FF4F01]" />
  </button>
  {showWhichHelp && <MobileSyncHelpSheet open={showWhichHelp} onClose={()=>setShowWhichHelp(false)} onPick={(m)=>{ setShowWhichHelp(false); handleCardClick(options.find(o=>o.id===m)!); }} />}
  ```
  Import the sheet with `import { MobileSyncHelpSheet } from './mobile/MobileSyncHelpSheet';`. Use a dynamic `import()` if bundle size is a concern — not needed for this size.
- Also add a one-line disclaimer under the Desktop Bridge card's description (in `options` at `~271`) gated to mobile CSS: `"Needs: Windows PC + MT5 terminal"` as `subtitle` tweak — keep desktop copy identical, add mobile tail via `index.css::after` or a second line that is `hidden` on desktop.
- Verify: `npm run lint` clean; `npm run build 2>&1 | tail -20` succeeds; manual: on mobile emulation the "Which one do I need?" pill appears above the 3 cards, opens the sheet, picking a row navigates to the right flow. Commit: `feat(sync): add Which-one-do-I-need help sheet for Choose Your Connection (mobile)`.

### 6) Bridge wizard — inline help banner on steps 0-2 + persist "seen" flag
- File: `components/EASetup.tsx` around `1195-1310` (BridgeSetupBoard).
- Add above the step content at `~1265` (inside the `min-h-[560px]` card):
  ```tsx
  const [bridgeHelpDismissed, setBridgeHelpDismissed] = useLocalStorage(`jfx_mobile_seen_bridge_help_${userId}`, false);
  // ... in JSX before requirements grid:
  {!bridgeHelpDismissed && (
    <div className="mobile-bridge-help mb-5 rounded-2xl border border-amber-500/15 bg-amber-500/8 p-4 flex gap-3">
      <Info size={14} className="text-amber-500 mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="text-[11px] font-black uppercase tracking-wide text-amber-600">Phone-only? Read this</p>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">Desktop Bridge needs a Windows PC with MT5. If you only trade on your phone, use CSV import — you can still journal fully. Revisit this when you have PC access.</p>
        <button onClick={()=>setBridgeHelpDismissed(true)} className="mt-2 text-[11px] font-black uppercase tracking-wide text-zinc-500 hover:text-white">Got it, hide this</button>
      </div>
    </div>
  )}
  ```
- Gate with CSS: `.mobile-bridge-help { display: none; }` globally and `.mobile-settings .mobile-bridge-help { display: flex; }` so desktop never sees it.
- Also rename step strings for clarity without touching desktop visual hierarchy: change `bridgeSteps[0].title` copy from the current value (read at `~1128` — starts around `Download` / `Install`) to explicitly say `Download the Windows app` (already present) and add `subtitle` suffix `"(Windows only)"` gated similarly if possible — if touching the `bridgeSteps` array would change desktop, instead add a mobile-only `::after` note via CSS rather than editing the string.
- Verify: `npm run lint` clean; manual: open `ea-setup` → `Desktop Bridge` on mobile — amber banner shows once, dismiss persists per `userId` via localStorage, not shown on desktop width. Commit: `feat(sync): add persistent mobile banner clarifying Bridge needs Windows PC`.

### 7) Mobile-only regression test + final verification
- Add `lib/connectionHelp.test.ts` already covers the recommender. For UI, add a lightweight render test `components/mobile/MobileSyncHelpSheet.test.tsx`:
  ```ts
  import { describe, it, expect } from 'vitest';
  import { render, screen } from '@testing-library/react';
  import { MobileSyncHelpSheet } from './MobileSyncHelpSheet';
  describe('MobileSyncHelpSheet', () => {
    it('renders 3 options when open', () => {
      render(<MobileSyncHelpSheet open onClose={()=>{}} onPick={()=>{}} />);
      expect(screen.getByText(/Which sync do I need/)).toBeInTheDocument();
      expect(screen.getByText(/Desktop Bridge/)).toBeInTheDocument();
      expect(screen.getByText(/cTrader/)).toBeInTheDocument();
      expect(screen.getByText(/CSV import/)).toBeInTheDocument();
    });
  });
  ```
  (If `@testing-library/react` is not yet configured for this project, fall back to a simple module-existence + snapshot test using `vitest` without DOM — just assert the file exports and `helpCopy` strings — to avoid adding a new test harness mid-plan.)
- Run: `npm run test -- --run 2>&1 | tail -20` → expect all tests including `connectionHelp` + `MobileSyncHelpSheet` green. Then `npm run build 2>&1 | tail -20` must succeed (no TS errors). Commit: `test(mobile): cover sync help sheet and recommender`.
- Final manual QA checklist (implementer must record a loom or screenshots):
  - [ ] Mobile emulation (375px): register view shows confirm + hint, errors are friendly, Google disabled, Forgot? sends link.
  - [ ] After register, verify banner appears.
  - [ ] `ea-setup` Choose screen: "Which one do I need?" pill + sheet; Bridge card clearly says Windows PC needed.
  - [ ] Bridge wizard step 0-2: amber phone-only banner shows once, dismiss persists after reload.
  - [ ] Desktop width (`lg`): no new banners, Auth and Choose screens visually identical to `main` (pixel-compare two `npx vite preview` screenshots).

## Tests / validation

- Per-task TDD as above. Do not batch tests at the end; each task's failing test must be shown red before implementing.
- Global gates that must stay green on every task: `npm run lint` (which is `tsc --noEmit` in this repo) and `npm run test -- --run`. Neither gate was found to be broken on `main` — if a gate fails due to the change, fix the change, not the gate.
- No Playwright/Cypress in this repo; manual emulation is the UX gate. Do not add e2e infra in this slice (YAGNI).

## Risks, tradeoffs, and open questions

- **Decision needed before task 2/3 ships:** Is Google OAuth actually configured in Supabase (Dashboard → Auth → Providers) and are redirect URLs allowlisted for the APK/web origins? If not, Task 2's `disabled` is correct — wiring it now would produce a "provider not enabled" Supabase error and increase confusion. Ask Phemelo to confirm; if yes, swap `disabled` for the `signInWithOAuth` handler (one-line change).
- **Scope risk — mobile-only rule vs shared Auth file:** Product wants mobile-only changes but the auth friction affects all surfaces. This plan deliberately gates every new registration affordance behind `.mobile-settings` CSS or mobile-only wrappers so desktop stays identical — that adds a small amount of conditional rendering vs the cleaner option of just fixing `Auth.tsx` for everyone. Tradeoff: slightly more code to respect the standing convention; worth it to avoid desktop regression.
- **EASetup is 2.5k lines and hard to test:** Touching it risks desktop regressions. Mitigation: keep diffs small (header banner + one localStorage flag + help sheet import), and add the help sheet as a new isolated component with its own test. Do not refactor EASetup in this slice.
- **"Auto sync PC" wording is ambiguous:** Testers literally said "I don't even know how to connect via auto sync pc" — could mean they expected phone MT5 to auto-sync. The "Which one do I need?" sheet and the amber Bridge banner directly address that by stating "phone-only → CSV until you have PC access." If beta re-test still shows confusion, the follow-up is a 60-second in-app demo video link in the sheet (not in this slice).
- **Supabase email verification behavior:** Today `Auth.tsx:42-44` calls `onRegister()` immediately after `signUp`, so the user never sees a verify step. Task 3 adds a banner but does not block navigation — that is intentional (avoid changing auth state machine). If Supabase is set to "confirm email" required, the user will still land in the app but `supabase.auth.getUser()` may be unverified; `hooks/useAuth.ts:50-80` should tolerate that. Follow-up ticket: decide whether to require verification before onboarding.
- **No new deps, no schema change:** Intentional YAGNI. If the team later wants a `has_seen_sync_help` profile column for cross-device persistence, it can be added after beta signals demand it.
- **Open question — cTrader on APK:** OAuth redirect on Capacitor (`capacitor.config.ts`) may need `appUrlOpen` handling. If the sheet drives cTrader on the APK, verify the redirect returns to the app (test on `~/build-apk.sh` debug APK). Out of scope for this plan's web verification but flag for QA.

