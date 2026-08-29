import React from 'react';

export const DesktopOnlyStub: React.FC<{
  title?: string;
  description?: string;
  viewId?: string;
}> = ({ title = 'Available on Desktop', description, viewId }) => {
  const msg =
    description ||
    (viewId === 'charts' || viewId === 'market-grid'
      ? 'The Market Grid (live charts & watchlist) is desktop-only. Log and review trades on mobile, then open charts on jfxjournal.site from a PC.'
      : 'This section is desktop-only. Open jfxjournal.site on a PC to use it. Your data stays synced.');

  return (
    <div className="flex h-full w-full items-center justify-center bg-[#000000] p-6">
      <div className="w-full max-w-md rounded-2xl border border-[#27272a] bg-[#000000] p-6 text-center">
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[#FF4F01]/10 text-[#FF4F01]">◈</div>
        <h2 className="text-sm font-black tracking-widest text-white">{title}</h2>
        {viewId && <p className="mt-1 text-[10px] font-bold uppercase tracking-widest text-zinc-500">{viewId}</p>}
        <p className="mt-3 text-sm leading-relaxed text-zinc-400">{msg}</p>
        <div className="mt-5 rounded-xl border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs text-zinc-500">
          Tip: Your trades & journal work on this APK — charts stay on desktop.
        </div>
      </div>
    </div>
  );
};
