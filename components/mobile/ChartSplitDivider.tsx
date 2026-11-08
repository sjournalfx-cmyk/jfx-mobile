import React, { useCallback, useEffect, useRef } from 'react';
import { ArrowUpDown, MoreVertical } from 'lucide-react';
import { haptic } from '../../lib/haptics';
import { clampSplitRatio, SPLIT_DIVIDER_PX } from '../../lib/chartSplit';

interface ChartSplitDividerProps {
  ratio: number;
  containerHeight: number;
  pillOpen: boolean;
  disabled?: boolean;
  onResize: (ratio: number) => void;
  onResizeEnd: (ratio: number) => void;
  onTogglePill: () => void;
  onClosePill: () => void;
  onSwap: () => void;
}

/**
 * Divider between the two live-chart panes.
 *
 * The three-dot grip is the only control: a quick tap reveals the swap pill
 * (↑↓), holding and dragging resizes both panes, and a double-tap resets the
 * split to 50/50. Pointer capture keeps the drag alive when the finger leaves
 * the grip.
 */
export const ChartSplitDivider: React.FC<ChartSplitDividerProps> = ({
  ratio,
  containerHeight,
  pillOpen,
  disabled = false,
  onResize,
  onResizeEnd,
  onTogglePill,
  onClosePill,
  onSwap,
}) => {
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startRatio: number;
    moved: boolean;
  } | null>(null);
  const lastRatioRef = useRef(ratio);
  const tapTimer = useRef<number | null>(null);
  const lastTapAtRef = useRef(0);

  lastRatioRef.current = ratio;

  const clearTapTimer = useCallback(() => {
    if (tapTimer.current !== null) {
      window.clearTimeout(tapTimer.current);
      tapTimer.current = null;
    }
  }, []);

  useEffect(() => () => clearTapTimer(), [clearTapTimer]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (disabled) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* pointer capture unsupported */
      }
      dragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startRatio: lastRatioRef.current,
        moved: false,
      };
    },
    [disabled]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId || disabled) return;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.abs(dy) < 6) return;
      drag.moved = true;
      clearTapTimer();
      onClosePill();
      const grid = e.currentTarget.parentElement?.parentElement;
      const totalHeight = containerHeight || grid?.clientHeight || 0;
      if (totalHeight <= 0) return;
      const available = Math.max(1, totalHeight - SPLIT_DIVIDER_PX);
      const next = clampSplitRatio(drag.startRatio + dy / available, available);
      lastRatioRef.current = next;
      onResize(next);
    },
    [clearTapTimer, containerHeight, disabled, onClosePill, onResize]
  );

  const endDrag = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
      const drag = dragRef.current;
      dragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (!drag || disabled) return;
      if (drag.moved) {
        if (!cancelled) onResizeEnd(lastRatioRef.current);
        return;
      }

      if (cancelled) return;

      // Double-tap (or double-click) resets to 50/50 instead of opening the pill.
      const now = Date.now();
      if (now - lastTapAtRef.current < 260) {
        lastTapAtRef.current = 0;
        clearTapTimer();
        try {
          haptic.selection();
        } catch {}
        lastRatioRef.current = 0.5;
        onResize(0.5);
        onResizeEnd(0.5);
        onClosePill();
        return;
      }
      lastTapAtRef.current = now;

      // Delay the pill slightly so a double-tap can reset the split instead of
      // flashing the pill open and closed on every other tap.
      clearTapTimer();
      tapTimer.current = window.setTimeout(() => {
        tapTimer.current = null;
        try {
          haptic.selection();
        } catch {}
        onTogglePill();
      }, 240);
    },
    [clearTapTimer, disabled, onClosePill, onResize, onResizeEnd, onTogglePill]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => endDrag(e),
    [endDrag]
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => endDrag(e, true),
    [endDrag]
  );

  const handleDoubleTapReset = useCallback(() => {
    clearTapTimer();
    lastTapAtRef.current = 0;
    try {
      haptic.selection();
    } catch {}
    lastRatioRef.current = 0.5;
    onResize(0.5);
    onResizeEnd(0.5);
    onClosePill();
  }, [clearTapTimer, onClosePill, onResize, onResizeEnd]);

  return (
    <div
      className="relative z-30 flex items-center justify-center select-none"
      style={{ height: SPLIT_DIVIDER_PX, touchAction: 'none' }}
      aria-hidden={false}
    >
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/10" />

      <button
        type="button"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onDoubleClick={handleDoubleTapReset}
        disabled={disabled}
        aria-label="Chart divider: tap to swap charts, drag to resize, double-tap to reset"
        title="Tap to swap · drag to resize · double-tap to reset"
        className={`relative z-10 h-7 w-12 rounded-full border flex items-center justify-center transition-colors touch-none active:scale-95 ${
          disabled
            ? 'bg-zinc-900/80 border-white/5 text-zinc-600'
            : 'bg-zinc-800/95 border-white/10 text-zinc-400 shadow-[0_4px_16px_rgba(0,0,0,0.55)]'
        }`}
        style={{ touchAction: 'none' }}
      >
        <MoreVertical size={16} strokeWidth={2.4} />
      </button>

      {pillOpen && !disabled && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={onClosePill} aria-hidden />
          <div className="absolute left-1/2 top-1/2 z-[80] -translate-x-1/2 -translate-y-1/2">
            <button
              type="button"
              onClick={() => {
                try {
                  haptic.selection();
                } catch {}
                onSwap();
                onClosePill();
              }}
              aria-label="Swap chart positions"
              title="Swap chart positions"
              className="h-11 w-16 rounded-full bg-zinc-800/95 border border-white/15 text-white flex items-center justify-center shadow-[0_10px_30px_rgba(0,0,0,0.65)] backdrop-blur-xl active:scale-95 transition-transform"
            >
              <ArrowUpDown size={20} strokeWidth={2.4} />
            </button>
          </div>
        </>
      )}
    </div>
  );
};
