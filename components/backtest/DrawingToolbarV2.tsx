import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
    MousePointer2, Slash, ArrowRight,
    Minus, Square, Trash2, GripVertical, Magnet, RotateCcw,
    Lock, Unlock, TrendingUp, TrendingDown, Undo, Redo,
    ChevronLeft, ChevronUp, ChevronRight, ChevronDown, Percent, Type, Ruler, Pin,
    Star, MoreHorizontal
} from 'lucide-react';
import { ToolType } from './types';

// ── Same glyphs as V1 — icons unchanged ──────────────────────────────────────
const RayToolIcon = ({ size = 16, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 19 12 12 19 5" />
        <circle cx="5" cy="19" r="2.6" fill="none" />
        <circle cx="12" cy="12" r="2.6" fill="none" />
    </svg>
);

const VerticalLineToolIcon = ({ size = 16, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3v18" />
        <path d="M8 4h8M8 20h8" />
    </svg>
);

const ChannelToolIcon = ({ size = 16, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 15 14 5" />
        <path d="M10 20 20 10" />
        <path d="M4 15 10 20M14 5 20 10" strokeDasharray="2 2" />
    </svg>
);

interface DrawingToolbarV2Props {
    activeTool: ToolType;
    setActiveTool: (tool: ToolType) => void;
    clearDrawings: () => void;
    magnetMode: boolean;
    toggleMagnetMode: () => void;
    isLocked: boolean;
    toggleLocked: () => void;
    orientation: 'horizontal' | 'vertical';
    toggleOrientation: () => void;
    isDarkMode?: boolean;
    /** Kept for drop-in compat with V1 — ignored (docked layout, no free position). */
    style?: React.CSSProperties;
    /** Kept for drop-in compat with V1 — ignored (no drag, nothing to commit). */
    onPositionChange?: (pos: { x: number; y: number }) => void;
    onUndo?: () => void;
    onRedo?: () => void;
    canUndo?: boolean;
    canRedo?: boolean;
    currentColor?: string;
    setCurrentColor?: (color: string) => void;
    currentStrokeWidth?: number;
    currentStrokeStyle?: 'solid' | 'dashed' | 'dotted';
    setStrokeWidth?: (width: number) => void;
    setStrokeStyle?: (style: 'solid' | 'dashed' | 'dotted') => void;
    selectedDrawingId?: string | null;
    selectedIds?: string[];
    onDeleteSelected?: () => void;
    drawingsCount?: number;
    stickyMode?: boolean;
    toggleStickyMode?: () => void;
    /** Persistence namespace so live / Backtest Lab / Replay keep their own
     *  collapse + free-position state. */
    surfaceId?: 'live' | 'backtest' | 'replay' | string;
}

const TOOLS: { id: ToolType; icon: any; title: string; shortcut?: string }[] = [
    { id: 'cursor', icon: MousePointer2, title: 'Cursor', shortcut: 'V' },
    { id: 'trendline', icon: Slash, title: 'Trend Line', shortcut: 'T' },
    { id: 'ray', icon: RayToolIcon, title: 'Ray', shortcut: 'R' },
    { id: 'arrow', icon: ArrowRight, title: 'Arrow', shortcut: 'A' },
    { id: 'horizontal', icon: Minus, title: 'Horizontal Line', shortcut: 'H' },
    { id: 'vertical', icon: VerticalLineToolIcon, title: 'Vertical Line', shortcut: 'N' },
    { id: 'rect', icon: Square, title: 'Rectangle', shortcut: 'B' },
    { id: 'channel', icon: ChannelToolIcon, title: 'Channel' },
    { id: 'long', icon: TrendingUp, title: 'Long Position', shortcut: 'L' },
    { id: 'short', icon: TrendingDown, title: 'Short Position', shortcut: 'S' },
    { id: 'fib', icon: Percent, title: 'Fib Retracement', shortcut: 'F' },
    { id: 'text', icon: Type, title: 'Text', shortcut: 'W' },
    { id: 'measure', icon: Ruler, title: 'Measure', shortcut: 'U' },
];

const FAVORITES_KEY = 'jfx_drawing_favorite_tools';
const TOOLBAR_STORAGE_PREFIX = 'jfx_drawing_toolbar_v3';
const TOOLBAR_SNAP_MARGIN = 8;
const TOOLBAR_SNAP_THRESHOLD = 56;

interface ToolbarSavedPosition {
    left: number;
    top: number;
}

const readSavedPosition = (key: string): ToolbarSavedPosition | null => {
    try {
        if (typeof window === 'undefined') return null;
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(parsed.left) && Number.isFinite(parsed.top)) {
            return { left: parsed.left, top: parsed.top };
        }
    } catch { /* storage blocked or corrupt */ }
    return null;
};
const DEFAULT_FAVORITES: ToolType[] = ['trendline', 'horizontal', 'long', 'short', 'measure'];
const TOOL_BY_ID = new Map(TOOLS.map(tool => [tool.id, tool]));

interface ToolGroupDef {
    id: 'lines' | 'shapes' | 'positions' | 'tools';
    label: string;
    icon: any;
    tools: ToolType[];
}

const TOOL_GROUPS: ToolGroupDef[] = [
    { id: 'lines', label: 'Lines', icon: Slash, tools: ['trendline', 'ray', 'arrow', 'horizontal', 'vertical', 'channel'] },
    { id: 'shapes', label: 'Shapes', icon: Square, tools: ['rect'] },
    { id: 'positions', label: 'Positions', icon: TrendingUp, tools: ['long', 'short'] },
    { id: 'tools', label: 'Tools', icon: Ruler, tools: ['fib', 'text', 'measure'] },
];

const readFavorites = (): ToolType[] => {
    try {
        if (typeof window === 'undefined') return DEFAULT_FAVORITES;
        const raw = window.localStorage.getItem(FAVORITES_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed.filter((id): id is ToolType => typeof id === 'string' && id !== 'cursor' && TOOL_BY_ID.has(id as ToolType));
            }
        }
    } catch { /* storage blocked or corrupt */ }
    return DEFAULT_FAVORITES;
};

const readCollapsed = (key: string): boolean => {
    try {
        if (typeof window === 'undefined') return false;
        const stored = window.localStorage.getItem(key);
        if (stored === '1') return true;
        if (stored === '0') return false;
    } catch { /* storage blocked */ }
    return typeof window !== 'undefined' && window.innerHeight < 520;
};

const ToolButton = React.memo(({
    active, title, onClick, onDoubleClick, onLongPress, pinned, dark, disabled, children, vertical,
}: {
    active: boolean; title: string; onClick: () => void; onDoubleClick?: () => void; onLongPress?: () => void;
    pinned?: boolean; dark: boolean; disabled?: boolean; children: React.ReactNode; vertical: boolean;
}) => {
    // Long-press a tool = toggle sticky (TV discoverability on touch; the
    // same action desktop does with double-click). Context menu is always
    // suppressed so Android does not fire a second toggle.
    const lpTimer = useRef<number | null>(null);
    const clearLp = useCallback(() => {
        if (lpTimer.current !== null) {
            window.clearTimeout(lpTimer.current);
            lpTimer.current = null;
        }
    }, []);
    useEffect(() => clearLp, [clearLp]);
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
            onContextMenu={(e) => e.preventDefault()}
            onTouchStart={() => {
                if (!onLongPress || disabled) return;
                clearLp();
                lpTimer.current = window.setTimeout(() => {
                    lpTimer.current = null;
                    onLongPress();
                }, 550);
            }}
            onTouchEnd={clearLp}
            onTouchCancel={clearLp}
            onTouchMove={clearLp}
            title={title + (onDoubleClick ? ' (double-click / long-press = sticky)' : '')}
            aria-label={title}
            aria-pressed={active}
            className={`relative w-11 h-11 grid place-items-center rounded-lg transition-colors duration-100 touch-manipulation shrink-0
                focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2962ff] focus-visible:ring-offset-2 focus-visible:ring-offset-black
                disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent
                ${active
                    ? 'bg-[#2962ff] text-white shadow-sm'
                    : dark ? 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`}
        >
            {children}
            {pinned && active && (
                <span aria-hidden="true" className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-amber-400" />
            )}
            {active && (
                <span aria-hidden="true" className={`absolute rounded-full bg-white/90 ${vertical ? 'left-0.5 top-2 bottom-2 w-0.5' : 'bottom-0.5 left-2 right-2 h-0.5'}`} />
            )}
        </button>
    );
});
ToolButton.displayName = 'ToolButtonV2';

/**
 * DrawingToolbarV2 — docked replacement for the floating DrawingToolbar.
 *
 * Why this fixes the lag:
 * - V1 was `position:fixed` + free-pixel drag over the chart canvas. Every
 *   pointermove rewrote `transform: translate3d()` on a `shadow-2xl` layer
 *   sitting ON TOP of the lightweight-charts canvas, forcing the browser to
 *   recomposite the (huge, GPU-resident) chart texture per frame — plus
 *   backdrop-blur / hover churn on 25+ buttons. On mobile GPUs that's jank.
 * - V2 is a STATIC flex sibling of the chart (left rail or top bar). It never
 *   moves, never overlaps the canvas, registers zero window listeners, uses
 *   zero transforms, zero backdrop-blur, and a small shadow. The chart lays
 *   out once beside it and never recomposites because of the toolbar.
 *
 * Same tool icons, same callbacks — only the integration changed:
 *  - `style` / `onPositionChange` (free-floating position) are ignored.
 *  - `orientation` now means dock side: 'vertical' = left rail,
 *    'horizontal' = top bar. Toggled with the dock-side button, persisted by
 *    the parent exactly like before.
 */
export const DrawingToolbarV2 = React.memo<DrawingToolbarV2Props>(({
    activeTool,
    setActiveTool,
    clearDrawings,
    magnetMode,
    toggleMagnetMode,
    isLocked,
    toggleLocked,
    orientation,
    toggleOrientation,
    isDarkMode,
    onUndo,
    onRedo,
    canUndo = false,
    canRedo = false,
    drawingsCount = 0,
    stickyMode,
    toggleStickyMode,
    surfaceId = 'live',
}) => {
    const dark = !!isDarkMode;
    const vertical = orientation === 'vertical';
    const surfaceKey = `${TOOLBAR_STORAGE_PREFIX}_${surfaceId}`;
    const collapsedKey = `${surfaceKey}_collapsed`;
    const positionKey = `${surfaceKey}_position`;
    const [collapsed, setCollapsedState] = useState<boolean>(() => readCollapsed(collapsedKey));
    const setCollapsed = useCallback((next: boolean) => {
        setCollapsedState(next);
        try { window.localStorage.setItem(collapsedKey, next ? '1' : '0'); } catch { /* storage blocked */ }
    }, [collapsedKey]);
    // Minimal two-tap confirm for delete-all (rail trash): 1st tap arms,
    // 2nd tap clears. Auto-disarms after 3s. No modal, no window.confirm.
    const [confirmClearAll, setConfirmClearAll] = useState(false);
    const confirmTimer = useRef<number | null>(null);
    useEffect(() => () => { if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current); }, []);
    useEffect(() => { if (!drawingsCount) setConfirmClearAll(false); }, [drawingsCount]);
    const handleClearAllClick = useCallback(() => {
        if (!drawingsCount) return;
        if (!confirmClearAll) {
            setConfirmClearAll(true);
            if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current);
            confirmTimer.current = window.setTimeout(() => setConfirmClearAll(false), 3000);
            return;
        }
        if (confirmTimer.current !== null) { window.clearTimeout(confirmTimer.current); confirmTimer.current = null; }
        setConfirmClearAll(false);
        clearDrawings();
    }, [drawingsCount, confirmClearAll, clearDrawings]);
    // Recently-used tools (TV one-tap re-arm) + first-run sticky hint.
    const [showStickyHint, setShowStickyHint] = useState(false);
    const hintTimerRef = useRef<number | null>(null);
    useEffect(() => () => { if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current); }, []);
    // Favorited tools live in the frequent-tools row at the start of the rail;
    // every tool inside a group flyout has a star toggle. Persisted so the
    // layout survives reloads across live chart / Backtest Lab / Replay.
    const [favorites, setFavorites] = useState<ToolType[]>(readFavorites);
    useEffect(() => {
        try { window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); } catch { /* storage blocked */ }
    }, [favorites]);
    const toggleFavorite = useCallback((toolId: ToolType) => {
        setFavorites(prev => (prev.includes(toolId) ? prev.filter(id => id !== toolId) : [...prev, toolId]));
    }, []);
    const favoriteTools = favorites
        .filter((id, index) => id !== 'cursor' && favorites.indexOf(id) === index)
        .map(id => TOOL_BY_ID.get(id))
        .filter((tool): tool is NonNullable<typeof tool> => !!tool);
    // Group flyout + compact overflow menus: mutually exclusive, closed on
    // outside pointerdown / Escape.
    const [openGroup, setOpenGroup] = useState<ToolGroupDef['id'] | null>(null);
    const [overflowOpen, setOverflowOpen] = useState(false);
    const flyoutRef = useRef<HTMLDivElement | null>(null);
    const overflowRef = useRef<HTMLDivElement | null>(null);
    // Horizontal toolbars on narrow screens hide low-frequency controls into
    // an overflow menu; magnet/lock/overflow/collapse stay pinned outside the
    // scroll area so they are always reachable.
    const [compactHorizontal, setCompactHorizontal] = useState(false);
    // Free-drag state: the 8-dot grip freezes the docked bar into pixels
    // and moves it with direct style writes (no re-renders mid-drag).
    const barRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<{ pid: number; sx: number; sy: number; ol: number; ot: number; pw: number; ph: number; bw: number; bh: number; moved: boolean } | null>(null);
    const gripCleanupRef = useRef<(() => void) | null>(null);
    const suppressClickRef = useRef(false);
    const [savedPos, setSavedPos] = useState<ToolbarSavedPosition | null>(() => readSavedPosition(positionKey));
    const [docked, setDocked] = useState(() => readSavedPosition(positionKey) === null);
    useEffect(() => () => { gripCleanupRef.current?.(); }, []);
    // Restore a previously dragged (snapped) position after expand / remount.
    // Clamp against the current host so rotation / panel resize cannot strand
    // the bar off-canvas.
    useEffect(() => {
        if (collapsed || !savedPos) return;
        const bar = barRef.current;
        const host = (bar?.offsetParent as HTMLElement | null) || bar?.parentElement;
        if (!bar || !host) return;
        const pr = host.getBoundingClientRect();
        const r = bar.getBoundingClientRect();
        const maxLeft = Math.max(TOOLBAR_SNAP_MARGIN, pr.width - r.width - TOOLBAR_SNAP_MARGIN);
        const maxTop = Math.max(TOOLBAR_SNAP_MARGIN, pr.height - r.height - TOOLBAR_SNAP_MARGIN);
        const left = Math.min(Math.max(savedPos.left, TOOLBAR_SNAP_MARGIN), maxLeft);
        const top = Math.min(Math.max(savedPos.top, TOOLBAR_SNAP_MARGIN), maxTop);
        bar.style.left = `${left}px`;
        bar.style.top = `${top}px`;
        (bar.style as any).translate = 'none';
        if (left !== savedPos.left || top !== savedPos.top) {
            setSavedPos({ left, top });
            try { window.localStorage.setItem(positionKey, JSON.stringify({ left, top })); } catch { /* storage blocked */ }
        }
    }, [savedPos, collapsed, vertical, positionKey]);
    // Measure the toolbar's positioned host (not window) so split panes and
    // landscape phones both pick the right density.
    useEffect(() => {
        if (vertical || collapsed) {
            setCompactHorizontal(false);
            return;
        }
        const measure = () => {
            const bar = barRef.current;
            const host = (bar?.offsetParent as HTMLElement | null) || bar?.parentElement;
            const width = host?.getBoundingClientRect().width || (typeof window !== 'undefined' ? window.innerWidth : 1024);
            setCompactHorizontal(width < 700);
        };
        measure();
        let ro: ResizeObserver | null = null;
        const bar = barRef.current;
        const host = (bar?.offsetParent as HTMLElement | null) || bar?.parentElement;
        if (typeof ResizeObserver !== 'undefined' && host) {
            ro = new ResizeObserver(measure);
            ro.observe(host);
        }
        window.addEventListener('resize', measure);
        return () => {
            ro?.disconnect();
            window.removeEventListener('resize', measure);
        };
    }, [vertical, collapsed]);
    useEffect(() => {
        if (!openGroup && !overflowOpen) return;
        const onDown = (e: PointerEvent) => {
            const target = e.target as Element | null;
            if (openGroup && !flyoutRef.current?.contains(target) && !target?.closest?.('[data-tool-group-btn]')) {
                setOpenGroup(null);
            }
            if (overflowOpen && !overflowRef.current?.contains(target) && !target?.closest?.('[data-overflow-btn]')) {
                setOverflowOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setOpenGroup(null);
                setOverflowOpen(false);
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey);
        };
    }, [openGroup, overflowOpen]);
    const resetDock = useCallback(() => {
        const bar = barRef.current;
        if (bar) {
            bar.style.left = '';
            bar.style.top = '';
            bar.style.transform = '';
            bar.style.willChange = '';
            (bar.style as any).translate = '';
        }
        setDocked(true);
        setSavedPos(null);
        setOverflowOpen(false);
        try { window.localStorage.removeItem(positionKey); } catch { /* storage blocked */ }
    }, [positionKey]);
    // Re-dock whenever the dock side flips.
    const handleOrientationToggle = useCallback(() => {
        setOpenGroup(null);
        setOverflowOpen(false);
        resetDock();
        toggleOrientation();
    }, [resetDock, toggleOrientation]);
    const onGripPointerDown = useCallback((e: React.PointerEvent) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        const bar = barRef.current;
        // Absolute positioning (and therefore our drag coordinates) are
        // relative to the nearest positioned ancestor — NOT necessarily the
        // direct parent. In TradeReplayOverlay the bar sits inside a static
        // flex wrapper, so measuring parentElement gave a ~0px-wide box and
        // pinned the bar at x=4.
        const host = (bar?.offsetParent as HTMLElement | null) || bar?.parentElement;
        if (!bar || !host) return;
        const r = bar.getBoundingClientRect();
        const pr = host.getBoundingClientRect();
        const ol = r.left - pr.left;
        const ot = r.top - pr.top;
        // Freeze the docked spot into pixels and drop the centering translate.
        // Movement itself goes through translate3d (compositor-only) so the
        // chart texture never recomposites mid-drag; left/top commit on release.
        bar.style.left = `${ol}px`;
        bar.style.top = `${ot}px`;
        (bar.style as any).translate = 'none';
        bar.style.willChange = 'transform';
        dragRef.current = { pid: e.pointerId, sx: e.clientX, sy: e.clientY, ol, ot, pw: pr.width, ph: pr.height, bw: r.width, bh: r.height, moved: false };
        try { bar.setPointerCapture?.(e.pointerId); } catch { /* unsupported */ }
        const onMove = (ev: PointerEvent) => {
            const st = dragRef.current;
            if (!st || ev.pointerId !== st.pid) return;
            if (ev.cancelable) ev.preventDefault();
            const dx = ev.clientX - st.sx;
            const dy = ev.clientY - st.sy;
            if (Math.hypot(dx, dy) > 6) st.moved = true;
            const nl = Math.min(Math.max(st.ol + dx, 4), Math.max(4, st.pw - st.bw - 4));
            const nt = Math.min(Math.max(st.ot + dy, 4), Math.max(4, st.ph - st.bh - 4));
            bar.style.transform = `translate3d(${nl - st.ol}px, ${nt - st.ot}px, 0)`;
        };
        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            gripCleanupRef.current = null;
        };
        const onUp = (ev: PointerEvent) => {
            const st = dragRef.current;
            if (st?.pid !== ev.pointerId) return;
            const wasDrag = st?.moved;
            dragRef.current = null;
            cleanup();
            try { bar.releasePointerCapture?.(ev.pointerId); } catch { /* unsupported */ }
            // Commit final position into left/top, snapping to the nearest
            // edge/corner with a small margin, and clear the transform.
            const m = /translate3d\((-?\d+\.?\d*)px, (-?\d+\.?\d*)px/.exec(bar.style.transform);
            let finalPos: ToolbarSavedPosition | null = null;
            if (m && st) {
                const maxLeft = Math.max(TOOLBAR_SNAP_MARGIN, st.pw - st.bw - TOOLBAR_SNAP_MARGIN);
                const maxTop = Math.max(TOOLBAR_SNAP_MARGIN, st.ph - st.bh - TOOLBAR_SNAP_MARGIN);
                let nx = Math.min(Math.max(st.ol + parseFloat(m[1]), TOOLBAR_SNAP_MARGIN), maxLeft);
                let ny = Math.min(Math.max(st.ot + parseFloat(m[2]), TOOLBAR_SNAP_MARGIN), maxTop);
                const nearLeft = nx - TOOLBAR_SNAP_MARGIN <= TOOLBAR_SNAP_THRESHOLD;
                const nearRight = maxLeft - nx <= TOOLBAR_SNAP_THRESHOLD;
                const nearTop = ny - TOOLBAR_SNAP_MARGIN <= TOOLBAR_SNAP_THRESHOLD;
                const nearBottom = maxTop - ny <= TOOLBAR_SNAP_THRESHOLD;
                if (nearLeft) nx = TOOLBAR_SNAP_MARGIN; else if (nearRight) nx = maxLeft;
                if (nearTop) ny = TOOLBAR_SNAP_MARGIN; else if (nearBottom) ny = maxTop;
                if (!nearLeft && !nearRight && !nearTop && !nearBottom) {
                    const candidates = [
                        { axis: 'x' as const, value: TOOLBAR_SNAP_MARGIN, dist: nx - TOOLBAR_SNAP_MARGIN },
                        { axis: 'x' as const, value: maxLeft, dist: maxLeft - nx },
                        { axis: 'y' as const, value: TOOLBAR_SNAP_MARGIN, dist: ny - TOOLBAR_SNAP_MARGIN },
                        { axis: 'y' as const, value: maxTop, dist: maxTop - ny },
                    ];
                    candidates.sort((a, b) => a.dist - b.dist);
                    if (candidates[0].axis === 'x') nx = candidates[0].value; else ny = candidates[0].value;
                }
                bar.style.left = `${nx}px`;
                bar.style.top = `${ny}px`;
                finalPos = { left: nx, top: ny };
            }
            bar.style.transform = '';
            bar.style.willChange = '';
            (bar.style as any).translate = 'none';
            if (wasDrag) {
                suppressClickRef.current = true;
                setDocked(false);
                if (finalPos) {
                    setSavedPos(finalPos);
                    try { window.localStorage.setItem(positionKey, JSON.stringify(finalPos)); } catch { /* storage blocked */ }
                }
                // Touch click can arrive a beat after pointerup on Android;
                // keep suppression long enough that a drag never collapses.
                window.setTimeout(() => { suppressClickRef.current = false; }, 500);
            }
        };
        gripCleanupRef.current = cleanup;
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    }, [positionKey]);
    // Drag from the bar's empty surface (dividers/padding) too, not only the
    // 44px grip — buttons keep their click behaviour.
    const onBarPointerDown = useCallback((e: React.PointerEvent) => {
        e.stopPropagation();
        const target = e.target as Element | null;
        if (target?.closest?.('button, input, select, textarea, a, [role="button"]')) return;
        // Touch needs touch-action:none to own the gesture; only the grip
        // declares that (so the inner rail stays scrollable).
        if (e.pointerType === 'touch') return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        onGripPointerDown(e);
    }, [onGripPointerDown]);
    const onGripClick = useCallback(() => {
        if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
        }
        setCollapsed(true);
    }, [setCollapsed]);
    const handleToolSelect = useCallback((toolId: ToolType) => {
        setActiveTool(toolId);
        if (toolId !== 'cursor') {
            // First-run hint: how to keep drawing + sticky gesture (mobile).
            try {
                if (!localStorage.getItem('jfx_tool_hint_seen')) {
                    localStorage.setItem('jfx_tool_hint_seen', '1');
                    setShowStickyHint(true);
                    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
                    hintTimerRef.current = window.setTimeout(() => {
                        hintTimerRef.current = null;
                        setShowStickyHint(false);
                    }, 3200);
                }
            } catch { /* no-op */ }
        }
    }, [setActiveTool]);

    const barTheme = dark
        ? 'bg-zinc-700/95 border-white/10 text-zinc-100 shadow-black/50'
        : 'bg-zinc-200/95 border-zinc-300 text-zinc-800 shadow-slate-400/30';
    const divider = dark ? 'bg-white/10' : 'bg-slate-200';
    const subtleBtn = dark
        ? 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100'
        : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800';
    const popTheme = dark
        ? 'bg-zinc-800 border-white/10 shadow-black/50'
        : 'bg-zinc-100 border-zinc-300 shadow-slate-300/40';
    const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2962ff] focus-visible:ring-offset-2 focus-visible:ring-offset-black';
    // Popovers open away from the canvas: right of the rail, below the top bar.
    const popPos = vertical ? 'left-full ml-2 top-0' : 'top-full mt-2 left-0';

    const CollapseIcon = vertical ? ChevronLeft : ChevronUp;
    const ExpandIcon = vertical ? ChevronRight : ChevronDown;

    const handleToolbarKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        const bar = barRef.current;
        if (!bar) return;
        const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
            .filter((b) => b.offsetParent !== null);
        const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (idx === -1) return;
        e.preventDefault();
        const dir = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : -1;
        buttons[(idx + dir + buttons.length) % buttons.length]?.focus();
    }, []);

    // Collapsed: a single 44px button showing the active tool + an expand
    // chevron (no duplicate expand buttons). Keeps chart chrome minimal on
    // small screens without unmounting state.
    if (collapsed) {
        const ActiveIcon = (TOOLS.find(t => t.id === activeTool)?.icon ?? MousePointer2) as any;
        return (
            <div
                className={`absolute z-30 flex ${vertical ? 'left-2 top-1/2 -translate-y-1/2' : 'top-2 left-1/2 -translate-x-1/2'} items-center justify-center border rounded-xl shadow-lg ${barTheme}`}
                style={{ contain: 'layout style' }}
                onMouseDown={e => e.stopPropagation()}
                onTouchStart={e => e.stopPropagation()}
                onContextMenu={e => e.stopPropagation()}
            >
                <button
                    type="button"
                    onClick={() => setCollapsed(false)}
                    title="Expand drawing tools"
                    aria-label={`Expand drawing tools${activeTool !== 'cursor' ? ` (${TOOL_BY_ID.get(activeTool)?.title || activeTool} armed)` : ''}`}
                    className={`relative w-11 h-11 grid place-items-center rounded-xl bg-[#2962ff] text-white shrink-0 touch-manipulation ${focusRing}`}
                >
                    <ActiveIcon size={17} strokeWidth={1.8} />
                    <span className="absolute bottom-0.5 right-0.5 grid place-items-center" aria-hidden="true">
                        <ExpandIcon size={10} strokeWidth={2.5} />
                    </span>
                </button>
            </div>
        );
    }

    const compact = compactHorizontal;
    const menuRowCls = `w-full h-10 px-2.5 flex items-center gap-2 rounded-lg text-left text-xs font-semibold touch-manipulation transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${dark ? 'text-zinc-200 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'}`;

    return (
        <div
            ref={barRef}
            className={`absolute z-30 flex ${vertical ? 'left-2 top-1/2 -translate-y-1/2 flex-col w-[58px] max-h-[calc(100%-16px)] py-2' : 'top-2 left-1/2 -translate-x-1/2 flex-row h-[58px] max-w-[calc(100%-16px)] px-2'} items-center gap-1 border rounded-xl shadow-lg ${barTheme}`}
            style={{ contain: 'layout style' }}
            role="toolbar"
            aria-label="Drawing tools"
            aria-orientation={vertical ? 'vertical' : 'horizontal'}
            onKeyDown={handleToolbarKeyDown}
            onMouseDown={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onPointerDown={onBarPointerDown}
            onContextMenu={e => e.stopPropagation()}
        >
            {/* Drag grip: pinned outside the scroll area so it is always
                reachable. Drag to float the menu, tap to collapse; a re-dock
                button appears after moving. 44px hit target for touch. */}
            <button
                type="button"
                onPointerDown={onGripPointerDown}
                onClick={onGripClick}
                title="Drag to move · tap to collapse"
                aria-label="Drag to move toolbar or tap to collapse"
                className={`w-11 h-11 grid place-items-center rounded-lg touch-none select-none cursor-grab active:cursor-grabbing shrink-0 ${subtleBtn} ${focusRing}`}
            >
                <GripVertical size={15} />
            </button>

            {/* Scrollable body holds the frequent tools and group buttons
                (plus inline utilities on wide/vertical layouts). Grip,
                collapse, and compact-mode magnet/lock/overflow stay pinned. */}
            <div className={`flex ${vertical ? 'flex-col w-full overflow-y-auto' : 'flex-row h-full flex-1 min-w-0 overflow-x-auto'} items-center gap-1 flex-1 min-h-0 no-scrollbar`}>
                {!compact && (
                    <>
                        {/* Dock side toggle */}
                        <button
                            type="button"
                            onClick={handleOrientationToggle}
                            title={vertical ? 'Dock to top' : 'Dock to left'}
                            aria-label={vertical ? 'Dock to top' : 'Dock to left'}
                            className={`w-9 h-9 grid place-items-center rounded-lg touch-manipulation shrink-0 text-zinc-500 hover:bg-[#2962ff]/10 hover:text-[#2962ff] ${focusRing}`}
                        >
                            <RotateCcw size={15} />
                        </button>

                        {!docked && (
                            <button
                                type="button"
                                onClick={resetDock}
                                title="Re-dock toolbar"
                                aria-label="Re-dock toolbar"
                                className={`w-9 h-9 grid place-items-center rounded-lg touch-manipulation shrink-0 ${subtleBtn} ${focusRing}`}
                            >
                                <Pin size={14} />
                            </button>
                        )}

                        <div aria-hidden="true" className={`${vertical ? 'w-6 h-px' : 'w-px h-6'} mx-0.5 shrink-0 ${divider}`} />
                    </>
                )}

                {/* Frequent tools: cursor is always pinned first; favorited
                    tools from any group flyout join this row immediately. */}
                <div role="group" aria-label="Frequent tools" className={`flex ${vertical ? 'flex-col' : 'flex-row'} items-center gap-1 shrink-0`}>
                    <ToolButton
                        active={activeTool === 'cursor'}
                        title="Cursor (V)"
                        dark={dark}
                        vertical={vertical}
                        onClick={() => handleToolSelect('cursor')}
                    >
                        <MousePointer2 size={17} strokeWidth={1.8} />
                    </ToolButton>
                    {favoriteTools.map(tool => (
                        <ToolButton
                            key={tool.id}
                            active={activeTool === tool.id}
                            title={tool.shortcut ? `${tool.title} (${tool.shortcut})` : tool.title}
                            dark={dark}
                            vertical={vertical}
                            disabled={isLocked && tool.id !== 'cursor'}
                            onClick={() => handleToolSelect(tool.id)}
                            onDoubleClick={() => { handleToolSelect(tool.id); toggleStickyMode?.(); }}
                            onLongPress={() => { handleToolSelect(tool.id); toggleStickyMode?.(); }}
                            pinned={stickyMode}
                        >
                            <tool.icon size={17} strokeWidth={1.8} />
                        </ToolButton>
                    ))}
                </div>

                <div aria-hidden="true" className={`${vertical ? 'w-6 h-px' : 'w-px h-6'} mx-0.5 shrink-0 ${divider}`} />

                {/* Grouped flyout buttons keep the rail compact; the active
                    group stays highlighted even when its tool is not favorited. */}
                {TOOL_GROUPS.map(group => {
                    const GroupIcon = group.icon;
                    const groupOpen = openGroup === group.id;
                    const groupActive = group.tools.includes(activeTool);
                    return (
                        <button
                            key={group.id}
                            type="button"
                            data-tool-group-btn
                            onClick={() => {
                                setOverflowOpen(false);
                                setOpenGroup(prev => (prev === group.id ? null : group.id));
                            }}
                            title={`${group.label} tools`}
                            aria-label={`${group.label} tools`}
                            aria-haspopup="menu"
                            aria-expanded={groupOpen}
                            className={`relative w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 transition-colors ${focusRing} ${
                                groupOpen
                                    ? 'bg-[#2962ff] text-white shadow-sm'
                                    : groupActive
                                        ? 'bg-[#2962ff]/15 text-[#2962ff]'
                                        : dark ? 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                            }`}
                        >
                            <GroupIcon size={17} strokeWidth={1.8} />
                            <ChevronDown size={8} strokeWidth={2.5} className="absolute bottom-1 right-1 opacity-70" aria-hidden="true" />
                        </button>
                    );
                })}

                {!compact && (
                    <>
                        <div aria-hidden="true" className={`${vertical ? 'w-6 h-px' : 'w-px h-6'} mx-0.5 shrink-0 ${divider}`} />

                        {/* Undo/redo (touch + desktop) */}
                        <button
                            type="button"
                            onClick={() => onUndo?.()}
                            disabled={!canUndo}
                            title="Undo drawing"
                            aria-label="Undo drawing"
                            className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 ${focusRing} ${canUndo ? subtleBtn : 'opacity-30 cursor-not-allowed ' + subtleBtn}`}
                        >
                            <Undo size={16} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onRedo?.()}
                            disabled={!canRedo}
                            title="Redo drawing"
                            aria-label="Redo drawing"
                            className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 ${focusRing} ${canRedo ? subtleBtn : 'opacity-30 cursor-not-allowed ' + subtleBtn}`}
                        >
                            <Redo size={16} />
                        </button>
                        <div aria-hidden="true" className={`${vertical ? 'w-6 h-px' : 'w-px h-6'} mx-0.5 shrink-0 ${divider}`} />

                        {/* Magnet + lock quick toggles (always visible, like TradingView) */}
                        <button
                            type="button"
                            onClick={toggleMagnetMode}
                            title="Magnet mode — snap to OHLC"
                            aria-label="Magnet mode"
                            aria-pressed={magnetMode}
                            className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 ${focusRing} ${magnetMode ? 'bg-[#2962ff] text-white' : subtleBtn}`}
                        >
                            <Magnet size={16} />
                        </button>
                        <button
                            type="button"
                            onClick={toggleLocked}
                            title={isLocked ? 'Unlock drawings' : 'Lock drawings'}
                            aria-label={isLocked ? 'Unlock drawings' : 'Lock drawings'}
                            aria-pressed={isLocked}
                            className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 ${focusRing} ${isLocked ? 'bg-[#2962ff] text-white' : subtleBtn}`}
                        >
                            {isLocked ? <Lock size={16} /> : <Unlock size={16} />}
                        </button>
                        {/* Delete ALL drawings on this chart — minimal two-tap confirm */}
                        <button
                            type="button"
                            onClick={handleClearAllClick}
                            onBlur={() => setConfirmClearAll(false)}
                            disabled={!drawingsCount}
                            title={confirmClearAll ? `Tap again to delete all ${drawingsCount} drawings on this chart` : 'Delete all drawings on this chart'}
                            aria-label={confirmClearAll ? 'Confirm delete all drawings on this chart' : 'Delete all drawings on this chart'}
                            className={`min-w-11 h-11 px-2 flex items-center justify-center gap-1 rounded-lg touch-manipulation shrink-0 ${focusRing} ${!drawingsCount ? 'opacity-30 cursor-not-allowed ' + subtleBtn : confirmClearAll ? 'bg-rose-500 text-white hover:bg-rose-600' : 'text-rose-500 hover:bg-rose-500/10'}`} >
                            <Trash2 size={16} />
                            {confirmClearAll && <span className="text-[11px] font-bold leading-none">Sure?</span>}
                        </button>
                    </>
                )}
            </div>

            {/* Compact horizontal rail: magnet/lock stay pinned; low-frequency
                utilities move into the ⋯ menu so drawing tools claim the width. */}
            {compact && (
                <>
                    <button
                        type="button"
                        onClick={toggleMagnetMode}
                        title="Magnet mode — snap to OHLC"
                        aria-label="Magnet mode"
                        aria-pressed={magnetMode}
                        className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 ${focusRing} ${magnetMode ? 'bg-[#2962ff] text-white' : subtleBtn}`}
                    >
                        <Magnet size={16} />
                    </button>
                    <button
                        type="button"
                        onClick={toggleLocked}
                        title={isLocked ? 'Unlock drawings' : 'Lock drawings'}
                        aria-label={isLocked ? 'Unlock drawings' : 'Lock drawings'}
                        aria-pressed={isLocked}
                        className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation shrink-0 ${focusRing} ${isLocked ? 'bg-[#2962ff] text-white' : subtleBtn}`}
                    >
                        {isLocked ? <Lock size={16} /> : <Unlock size={16} />}
                    </button>
                    <div className="relative shrink-0">
                        <button
                            type="button"
                            data-overflow-btn
                            onClick={() => {
                                setOpenGroup(null);
                                setOverflowOpen(prev => !prev);
                            }}
                            title="More drawing actions"
                            aria-label="More drawing actions"
                            aria-haspopup="menu"
                            aria-expanded={overflowOpen}
                            className={`w-11 h-11 grid place-items-center rounded-lg touch-manipulation ${focusRing} ${overflowOpen ? 'bg-[#2962ff] text-white' : subtleBtn}`}
                        >
                            <MoreHorizontal size={17} />
                        </button>
                        {overflowOpen && (
                            <div
                                ref={overflowRef}
                                data-overflow-menu
                                onPointerDown={e => e.stopPropagation()}
                                className={`absolute right-0 top-full mt-2 z-50 w-48 rounded-xl border shadow-lg p-1.5 ${popTheme}`}
                                role="menu"
                                aria-label="More drawing actions"
                            >
                                <button
                                    type="button"
                                    role="menuitem"
                                    disabled={!canUndo}
                                    onClick={() => { onUndo?.(); setOverflowOpen(false); }}
                                    className={menuRowCls}
                                >
                                    <Undo size={15} />
                                    <span>Undo</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    disabled={!canRedo}
                                    onClick={() => { onRedo?.(); setOverflowOpen(false); }}
                                    className={menuRowCls}
                                >
                                    <Redo size={15} />
                                    <span>Redo</span>
                                </button>
                                <div aria-hidden="true" className={`h-px my-1 ${divider}`} />
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={handleOrientationToggle}
                                    className={menuRowCls}
                                >
                                    <RotateCcw size={15} />
                                    <span>{vertical ? 'Dock to top' : 'Dock to left'}</span>
                                </button>
                                {!docked && (
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={resetDock}
                                        className={menuRowCls}
                                    >
                                        <Pin size={15} />
                                        <span>Re-dock toolbar</span>
                                    </button>
                                )}
                                <div aria-hidden="true" className={`h-px my-1 ${divider}`} />
                                <button
                                    type="button"
                                    role="menuitem"
                                    disabled={!drawingsCount}
                                    onClick={() => {
                                        const confirming = confirmClearAll;
                                        handleClearAllClick();
                                        if (confirming) setOverflowOpen(false);
                                    }}
                                    className={`w-full h-10 px-2.5 flex items-center gap-2 rounded-lg text-left text-xs font-semibold touch-manipulation transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
                                        confirmClearAll
                                            ? 'bg-rose-500 text-white hover:bg-rose-600'
                                            : dark ? 'text-rose-400 hover:bg-rose-500/10' : 'text-rose-500 hover:bg-rose-500/10'
                                    }`}
                                >
                                    <Trash2 size={15} />
                                    <span>{confirmClearAll ? `Tap again (${drawingsCount})` : 'Delete all drawings'}</span>
                                </button>
                            </div>
                        )}
                    </div>
                </>
            )}

            {/* Collapse toggle — pinned outside the scroll area */}
            <button
                type="button"
                onClick={() => { setOpenGroup(null); setOverflowOpen(false); setCollapsed(true); }}
                title="Collapse toolbar"
                aria-label="Collapse toolbar"
                className={`w-9 h-9 grid place-items-center rounded-lg touch-manipulation shrink-0 ${subtleBtn} ${focusRing}`}
            >
                <CollapseIcon size={14} />
            </button>

            {/* Group flyout: tool rows + star toggles for the frequent row. */}
            {openGroup && (() => {
                const group = TOOL_GROUPS.find(g => g.id === openGroup);
                if (!group) return null;
                return (
                    <div
                        ref={flyoutRef}
                        data-tool-flyout
                        onPointerDown={e => e.stopPropagation()}
                        className={`absolute ${popPos} z-50 w-56 rounded-xl border shadow-lg p-1.5 ${popTheme}`}
                        role="menu"
                        aria-label={`${group.label} tools`}
                    >
                        <div className={`px-2 pt-1 pb-1.5 text-[10px] font-bold uppercase tracking-wider ${dark ? 'text-zinc-500' : 'text-slate-500'}`}>
                            {group.label}
                        </div>
                        <div className="flex flex-col gap-0.5">
                            {group.tools.map(toolId => {
                                const tool = TOOL_BY_ID.get(toolId);
                                if (!tool) return null;
                                const ToolIcon = tool.icon;
                                const isFav = favorites.includes(toolId);
                                const isActive = activeTool === toolId;
                                const isDisabled = isLocked;
                                return (
                                    <div key={toolId} className="flex items-center gap-1">
                                        <button
                                            type="button"
                                            role="menuitem"
                                            disabled={isDisabled}
                                            onClick={() => {
                                                if (isDisabled) return;
                                                handleToolSelect(toolId);
                                                setOpenGroup(null);
                                            }}
                                            title={tool.shortcut ? `${tool.title} (${tool.shortcut})` : tool.title}
                                            className={`flex-1 h-10 min-w-0 flex items-center gap-2 px-2 rounded-lg text-left text-xs font-semibold touch-manipulation transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
                                                isActive
                                                    ? 'bg-[#2962ff] text-white'
                                                    : dark ? 'text-zinc-200 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'
                                            }`}
                                        >
                                            <ToolIcon size={16} strokeWidth={1.8} />
                                            <span className="truncate">{tool.title}</span>
                                            {tool.shortcut && (
                                                <span className={`ml-auto text-[10px] font-bold ${isActive ? 'text-white/70' : dark ? 'text-zinc-500' : 'text-slate-400'}`}>
                                                    {tool.shortcut}
                                                </span>
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); toggleFavorite(toolId); }}
                                            title={isFav ? 'Remove from frequent tools' : 'Add to frequent tools'}
                                            aria-label={isFav ? `Remove ${tool.title} from frequent tools` : `Add ${tool.title} to frequent tools`}
                                            aria-pressed={isFav}
                                            className={`w-10 h-10 grid place-items-center rounded-lg shrink-0 touch-manipulation transition-colors ${focusRing} ${
                                                isFav ? 'text-amber-400 hover:bg-amber-400/10' : subtleBtn
                                            }`}
                                        >
                                            <Star size={15} fill={isFav ? 'currentColor' : 'none'} />
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                );
            })()}

            {/* First-run sticky hint (rendered outside the scroll container so it is never clipped). */}
            {showStickyHint && (
                <div className={`absolute ${popPos} z-50 w-52 rounded-xl border shadow-lg px-3 py-2 text-[11px] font-semibold leading-snug pointer-events-none ${popTheme}`}>
                    Tap the chart twice to draw · long-press a tool = keep it armed (sticky)
                </div>
            )}
        </div>
    );
});

DrawingToolbarV2.displayName = 'DrawingToolbarV2';
