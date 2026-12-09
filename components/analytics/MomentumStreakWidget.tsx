import React, { useMemo } from 'react';
import { Trade } from '../../types';
import { HelpCircle } from 'lucide-react';
import { Tooltip } from '../ui/Tooltip';
import { momentumStreaks } from '../../lib/statsEngine';

interface MomentumStreakWidgetProps {
    trades: Trade[];
    isDarkMode: boolean;
    onInfoClick?: () => void;
}

export const MomentumStreakWidget: React.FC<MomentumStreakWidgetProps> = ({ trades = [], isDarkMode, onInfoClick }) => {
    const stats = useMemo(() => momentumStreaks(trades), [trades]);

    return (
        <div className="p-4 rounded-[20px] border-0 h-full flex flex-col bg-[#0a0a0a] text-white">
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-widest opacity-40">Streak</span>
                    <Tooltip content="Shows your current win/loss streak and your all-time longest winning and losing runs." isDarkMode={isDarkMode} onInfoClick={onInfoClick}>
                        <HelpCircle size={12} className="opacity-40 cursor-help hover:opacity-100" />
                    </Tooltip>
                </div>
                <div className="flex gap-3 text-[9px] font-bold uppercase tracking-wider">
                    <span className="opacity-40">Max</span>
                    <span className="text-emerald-500">{stats.longestWin}W</span>
                    <span className="text-rose-500">{stats.longestLoss}L</span>
                </div>
            </div>

            <div className="flex-1 flex items-center justify-center gap-4">
                <div className="flex gap-1">
                    {stats.recent.slice(0, 10).map((item, i) => (
                        <div
                            key={i}
                            className={`w-2.5 h-2.5 rounded-full ${item === 'Win' ? 'bg-emerald-500' : item === 'Loss' ? 'bg-rose-500' : 'bg-zinc-500 opacity-30'}`}
                        />
                    ))}
                </div>

                <div className="text-4xl font-black tabular-nums">
                    <span className={stats.currentStreakType === 'Win' ? 'text-emerald-500' : stats.currentStreakType === 'Loss' ? 'text-rose-500' : 'opacity-30'}>
                        {stats.currentStreakValue}
                    </span>
                </div>
            </div>
        </div>
    );
};
