import React, { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { HelpCircle } from 'lucide-react';
import type { Trade } from '../../../types';
import { winRateByGrade } from '../../../lib/disciplineChecklist';
import { Tooltip } from '../../ui/Tooltip';

interface WinRateByGradeChartProps {
  trades: Trade[];
  isDarkMode: boolean;
  onInfoClick?: () => void;
}

const BAR_COLORS: Record<string, string> = {
  A: '#10b981',
  B: '#38bdf8',
  'C–D': '#f59e0b',
  F: '#f43f5e',
};

export const WinRateByGradeChart: React.FC<WinRateByGradeChartProps> = ({ trades, isDarkMode, onInfoClick }) => {
  // All four buckets (A / B / C–D / F) always render: an empty grade shows
  // as a zero bar with its trade count on the axis, never as a vanished bar.
  const data = useMemo(() => winRateByGrade(trades), [trades]);
  const hasData = data.some((b) => b.count > 0);
  const countByGrade = useMemo(() => new Map(data.map((b) => [b.grade, b.count])), [data]);

  const card = isDarkMode ? 'bg-[#0a0a0a] text-white' : 'bg-white text-slate-900 border border-slate-100 shadow-sm';
  const grid = isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.07)';
  const mutedTick = isDarkMode ? '#71717a' : '#64748b';
  const labelTick = isDarkMode ? '#a1a1aa' : '#475569';
  const emptyText = isDarkMode ? 'text-[#71717a]' : 'text-slate-500';
  const tooltipBox = isDarkMode
    ? { background: '#101012', border: '1px solid #3f3f46', color: '#ffffff' }
    : { background: '#ffffff', border: '1px solid #e2e8f0', color: '#0f172a' };

  return (
    <div className={`${card} rounded-[20px] p-4 sm:p-6 flex flex-col`}>
      <div className="flex items-center gap-2 mb-4">
        <h2 className="text-[15px] font-semibold tracking-tight">Win Rate by Execution Grade</h2>
        <Tooltip content="Win rate per execution grade. Grade measures rule-following only — never profitability." isDarkMode={isDarkMode} onInfoClick={onInfoClick}>
          <HelpCircle size={14} className="opacity-40 cursor-help hover:opacity-100" />
        </Tooltip>
      </div>
      <div className="min-h-[240px] flex-1">
        {!hasData ? (
          <p className={`text-center text-[14px] ${emptyText} pt-20`}>No graded trades yet.</p>
        ) : (
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={data} margin={{ top: 10, right: 8, bottom: 0, left: -16 }} barCategoryGap="28%">
              <CartesianGrid stroke={grid} vertical={false} />
              {/* Grade + trade count on the axis so empty buckets stay readable */}
              <XAxis
                dataKey="grade"
                tick={{ fill: labelTick, fontSize: 11, fontWeight: 800 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(grade: string) => `${grade} · ${countByGrade.get(grade) ?? 0}`}
              />
              <YAxis domain={[0, 100]} tick={{ fill: mutedTick, fontSize: 9 }} tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => `${v}%`} />
              <RechartsTooltip
                cursor={{ fill: isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)' }}
                content={({ active, payload }: any) => {
                  if (!active || !payload?.length) return null;
                  const row = payload[0]?.payload;
                  if (!row) return null;
                  return (
                    <div style={{ ...tooltipBox, borderRadius: 12, padding: '10px 14px', fontSize: 12, boxShadow: '0 8px 32px rgba(0,0,0,0.6)' }}>
                      <p style={{ fontWeight: 800, margin: 0 }}>Grade {row.grade}</p>
                      <p style={{ color: isDarkMode ? '#d4d4d8' : '#475569', margin: '6px 0 0' }}>
                        {row.count === 0 ? (
                          <>No completed trades</>
                        ) : (
                          <>
                            Win rate:{' '}
                            <span style={{ color: tooltipBox.color, fontWeight: 700 }}>
                              {row.winRate === null ? '—' : `${row.winRate}%`} ({row.wins}/{row.count} trades)
                            </span>
                          </>
                        )}
                      </p>
                      <p style={{ color: isDarkMode ? '#d4d4d8' : '#475569', margin: '4px 0 0' }}>
                        Net P&L:{' '}
                        <span style={{ color: row.netPnl < 0 ? '#fb7185' : '#34d399', fontWeight: 700 }}>
                          {row.netPnl < 0 ? '−' : row.netPnl > 0 ? '+' : ''}{Math.abs(row.netPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </p>
                    </div>
                  );
                }}
              />
              <Bar dataKey="winRate" radius={[8, 8, 4, 4]} maxBarSize={56}>
                {data.map((row) => (
                  <Cell key={row.grade} fill={BAR_COLORS[row.grade] ?? (isDarkMode ? '#71717a' : '#94a3b8')} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
};
