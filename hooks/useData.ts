
import { useState, useEffect, useRef } from 'react';
import { Trade, Note, DailyBias, UserProfile, EASession, CashTransaction } from '../types';
import { dataService, mapTradeFromDB, mapCashTransactionFromDB, readTradePortfolioOverlay } from '../services/dataService';
import { supabase } from '../lib/supabase';
import { useToast } from '../components/ui/Toast';

import { useLocalStorage } from './useLocalStorage';
import { repairCtraderTradeDirections } from '../lib/tradeDirectionRepair';
import { hydrateUserKeysFromNative } from '../lib/persistentStore';
import { hasShownJournalReminderToday, markJournalReminderShown } from '../lib/journalReminder';
import { readTradesCache, writeTradesCache, clearTradesCache } from '../lib/tradesCache';
import { isNative } from '../lib/capacitor';

export const useData = (userId: string | null, userProfile: UserProfile | null) => {
  const [trades, setTrades] = useState<Trade[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [dailyBias, setDailyBias] = useState<DailyBias[]>([]);
  const [cashTransactions, setCashTransactions] = useState<CashTransaction[]>([]);
  const [eaSession, setEASession] = useLocalStorage<EASession | null>(`jfx_ea_session_${userId}`, null);
  const [lastKnownBridgeBalance, setLastKnownBridgeBalance] = useLocalStorage<import('../lib/bridgeBalance').StoredBridgeBalance | null>(`jfx_last_bridge_balance_${userId}`, null);
  const [editingTrade, setEditingTrade] = useState<Trade | null>(null);
  const [isDataLoading, setIsDataLoading] = useState(false);
  const [isBridgeOnline, setIsBridgeOnline] = useState(false);
  const [offlineQueue, setOfflineQueue] = useLocalStorage<Trade[]>(`jfx_offline_trades_${userId}`, []);
  const [isSyncing, setIsSyncing] = useState(false);
  const syncingRef = useRef(false);
  const loadGenerationRef = useRef(0);
  const hadUserRef = useRef<string | null>(null);
  const userProfileRef = useRef<UserProfile | null>(userProfile);
  useEffect(() => {
    userProfileRef.current = userProfile;
  }, [userProfile]);
  const { addToast } = useToast();

  // Native boot: copy durable Preferences copies (overlay, portfolios,
  // offline queue) into the sync localStorage mirror BEFORE first fetch.
  useEffect(() => {
    void hydrateUserKeysFromNative(userId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addToOfflineQueue = (trade: Trade) => {
    // Demo mode must never touch the real offline sync queue. Checked via
    // localStorage because this hook has no access to App's isDemoMode state.
    if (localStorage.getItem('jfx_demo_mode') === 'true') return;
    setOfflineQueue(prev => [...prev, trade]);
    addToast({
      type: 'info',
      title: 'Offline Mode',
      message: 'Trade saved locally. It will sync automatically when you are back online.',
      duration: 5000
    });
  };

  const syncOfflineTrades = async () => {
    if (!userId || offlineQueue.length === 0 || isSyncing || syncingRef.current) return;

    syncingRef.current = true;
    setIsSyncing(true);
    const successfullySynced: string[] = [];
    const syncedRows: Trade[] = [];

    // We use a temporary array to avoid state staleness issues during the loop
    const queueToProcess = [...offlineQueue];

    for (const trade of queueToProcess) {
      try {
        const saved = await dataService.addTrade(trade);
        const key = trade.ticketId || trade.id;
        if (key) successfullySynced.push(key);
        if (saved) syncedRows.push(saved);
      } catch (error) {
        console.error("Failed to sync offline trade:", error);
        // Stop processing if we hit a network error again
        break;
      }
    }

    if (successfullySynced.length > 0) {
      setOfflineQueue(prev => prev.filter(t => !successfullySynced.includes(t.ticketId || t.id || '')));
      if (syncedRows.length > 0) {
        setTrades(prev => {
          const syncedIds = new Set(syncedRows.map(r => r.id));
          return [...syncedRows, ...prev.filter(t => !syncedIds.has(t.id))];
        });
      }
      addToast({
        type: 'success',
        title: 'Sync Complete',
        message: `Successfully synced ${successfullySynced.length} offline trade(s).`,
        duration: 5000
      });
    }
    syncingRef.current = false;
    setIsSyncing(false);
  };

  useEffect(() => {
    const handleOnline = () => {
      syncOfflineTrades();
    };

    window.addEventListener('online', handleOnline);
    // Also try syncing on mount if online
    if (navigator.onLine) {
      syncOfflineTrades();
    }

    return () => window.removeEventListener('online', handleOnline);
  }, [offlineQueue, userId]);

  const loadInitialData = async (currentUserId: string, currentUserProfile: UserProfile | null) => {
    const loadGeneration = ++loadGenerationRef.current;
    const isCurrentLoad = () => loadGeneration === loadGenerationRef.current;
    setIsDataLoading(true);
    // Stale-while-revalidate: paint the last-good cache instantly so a slow
    // handshake never flashes an empty journal (which used to trigger demo
    // mode and look like a wipe). Server data replaces it below.
    try {
      const cached = await readTradesCache(currentUserId);
      if (cached && cached.length > 0 && isCurrentLoad()) {
        const { trades: repairedCached } = repairCtraderTradeDirections(cached);
        setTrades(repairedCached);
      }
    } catch {
      /* cache is best-effort */
    }
    try {
      const [fetchedTrades, fetchedNotes, fetchedBias] = await Promise.all([
        dataService.getTrades(currentUserId),
        dataService.getNotes(currentUserId),
        dataService.getDailyBias(currentUserId)
      ]);

      // Cash transactions load independently and NEVER blank out existing
      // state on failure — a flaky request must not wipe visible rows.
      // (dataService already serves cache + unsynced queue when offline.)
      let fetchedCashTransactions: CashTransaction[] | null = null;
      try {
        fetchedCashTransactions = await dataService.getCashTransactions(currentUserId);
      } catch (cashError) {
        console.warn('Cash transactions fetch failed; keeping current state:', cashError);
      }

      const { trades: repairedTrades, changed: directionFixes } = repairCtraderTradeDirections(fetchedTrades);
      if (!isCurrentLoad()) return;
      setTrades(repairedTrades);
      // Durable last-good snapshot for the next cold start (offline-safe).
      writeTradesCache(currentUserId, repairedTrades);

      if (directionFixes.length > 0) {
        // Background repair in small chunks — never blocks paint, never
        // floods Supabase with N concurrent full updateTrade round-trips.
        void (async () => {
          const CHUNK = 10;
          let fixed = 0;
          for (let i = 0; i < directionFixes.length; i += CHUNK) {
            if (!isCurrentLoad()) return;
            const slice = directionFixes.slice(i, i + CHUNK);
            const results = await Promise.allSettled(slice.map(trade => dataService.updateTrade(trade)));
            fixed += results.filter(r => r.status === 'fulfilled').length;
          }
          if (!isCurrentLoad() || fixed === 0) return;
          addToast({
            type: 'info',
            title: 'Trade Directions Corrected',
            message: `${fixed} cTrader trade(s) were synced with an inverted direction and have been fixed.`,
            duration: 8000
          });
        })();
      }
      if (!isCurrentLoad()) return;
      setNotes(fetchedNotes);
      setDailyBias(fetchedBias);
      if (fetchedCashTransactions !== null) {
        setCashTransactions(fetchedCashTransactions);
      }
      
      if (currentUserProfile && currentUserProfile.eaConnected && currentUserProfile.syncKey) {
        const session = await dataService.getEASession(currentUserProfile.syncKey);
        if (session && isCurrentLoad()) {
          setEASession(session);
        }
      }

      if (fetchedTrades.length > 0 && isCurrentLoad()) {
        const lastTradeDate = new Date(fetchedTrades[0].date); // First is newest
        const now = new Date();
        const diffTime = Math.abs(now.getTime() - lastTradeDate.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        if (diffDays > 3) {
          setTimeout(() => {
            void (async () => {
              if (!isCurrentLoad()) return;
              const now = Date.now();
              const alreadyShown = await hasShownJournalReminderToday(
                currentUserId,
                now,
                currentUserProfile?.timezone,
              );
              if (!isCurrentLoad() || alreadyShown) return;
              markJournalReminderShown(currentUserId, now, currentUserProfile?.timezone);
              addToast({
                type: 'info',
                title: 'Time to Journal?',
                message: `It's been ${diffDays} days since your last logged trade. Consistency is key!`,
                duration: 6000
              });
            })();
          }, 2000);
        }
      }
    } catch (error) {
      console.error("Error loading user data:", error);
    } finally {
      if (isCurrentLoad()) setIsDataLoading(false);
    }
  };

  useEffect(() => {
    if (userId) {
      hadUserRef.current = userId;
      void loadInitialData(userId, userProfileRef.current);
      return;
    }
    // Only clear on a REAL sign-out transition (had a user, now none).
    // The initial null during auth bootstrap — or a transient flicker —
    // must NEVER blank the journal; the cache-first paint above covers it.
    if (hadUserRef.current !== null) {
      const prevUser = hadUserRef.current;
      hadUserRef.current = null;
      clearTradesCache(prevUser);
      loadGenerationRef.current += 1;
      setTrades([]);
      setNotes([]);
      setDailyBias([]);
      setCashTransactions([]);
      setEditingTrade(null);
      setIsDataLoading(false);
    }
  }, [userId]);

  // Keep the offline last-good snapshot fresh as realtime echoes land.
  // writeTradesCache is internally throttled (5s) so this is cheap.
  useEffect(() => {
    if (userId && trades.length > 0) writeTradesCache(userId, trades);
  }, [trades, userId]);

  useEffect(() => {
    if (!userId) return;

    const handleCashTransactionsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string }>).detail;
      if (detail?.userId !== userId) return;

      dataService.getCashTransactions(userId)
        .then(setCashTransactions)
        .catch((error) => {
          console.error('Failed to refresh cash transactions:', error);
        });
    };

    window.addEventListener('jfx-cash-transactions-changed', handleCashTransactionsChanged as EventListener);
    return () => window.removeEventListener('jfx-cash-transactions-changed', handleCashTransactionsChanged as EventListener);
  }, [userId]);

  useEffect(() => {
    // dataService still broadcasts availability; we only use it to clear any
    // stale persisted flag from older versions. Fetching is no longer gated.
    const handleCashTransactionsAvailability = (event: Event) => {
      try {
        window.localStorage.setItem('jfx_cash_transactions_available', 'true');
      } catch { /* blocked */ }
    };

    window.addEventListener('jfx-cash-transactions-availability', handleCashTransactionsAvailability as EventListener);
    return () => window.removeEventListener('jfx-cash-transactions-availability', handleCashTransactionsAvailability as EventListener);
  }, [userId]);

  useEffect(() => {
    if (!userId) return;

    const channels = [];

    if (userProfile?.syncKey) {
      const sessionChannel = supabase
        .channel('ea_session_global_sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ea_sessions', filter: `sync_key=eq.${userProfile.syncKey}` }, (payload) => {
          if (payload.new) setEASession(payload.new as EASession);
        })
        .subscribe();

      channels.push(sessionChannel);
    }

    const tradesChannel = supabase
      .channel(`trades_sync_${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trades', filter: `user_id=eq.${userId}` }, (payload) => {
        // Reattach the portfolio overlay for rows written before the
        // portfolio_id migration (server value null) so live echoes never
        // strip the assignment and hide the row from its portfolio.
        const withPid = (t: Trade): Trade => {
          if ((t as Trade).portfolio_id) return t;
          try {
            const pid = readTradePortfolioOverlay(userId)[t.id];
            if (pid) (t as Trade).portfolio_id = pid;
          } catch {
            /* non-fatal */
          }
          return t;
        };
        if (payload.eventType === 'INSERT') {
          if (payload.new.deleted_at) return;
          const newTrade = withPid(mapTradeFromDB(payload.new as any));
          setTrades(prev => {
            const existing = prev.find(t => t.id === newTrade.id);
            if (existing) {
              if (existing.portfolio_id && !newTrade.portfolio_id) {
                return prev.map(t => (t.id === newTrade.id ? { ...newTrade, portfolio_id: existing.portfolio_id } : t));
              }
              return prev;
            }
            return [newTrade, ...prev];
          });
        }
        else if (payload.eventType === 'UPDATE') {
          if (payload.new.deleted_at) {
            setTrades(prev => prev.filter(t => t.id !== payload.new.id));
          } else {
            setTrades(prev => prev.map(t => {
              if (t.id !== payload.new.id) return t;
              const mapped = mapTradeFromDB(payload.new as any);
              const resolved = withPid(mapped);
              return { ...resolved, portfolio_id: resolved.portfolio_id || t.portfolio_id };
            }));
          }
        }
        else if (payload.eventType === 'DELETE') {
          setTrades(prev => prev.filter(t => t.id !== (payload.old as any).id));
        }
      })
      .subscribe();

    const notesChannel = supabase
      .channel(`notes_sync_${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notes', filter: `user_id=eq.${userId}` }, (payload) => {
        const mapNote = (dbNote: any): Note => ({
          ...dbNote,
          isPinned: dbNote.is_pinned,
          isArchived: dbNote.is_archived,
          isTrashed: dbNote.is_trashed,
          isList: dbNote.is_list,
          listItems: dbNote.list_items,
          tableData: dbNote.table_data,
          date: dbNote.date || dbNote.created_at,
          updatedAt: dbNote.updated_at,
        });

        if (payload.eventType === 'INSERT') {
          const newNote = mapNote(payload.new);
          setNotes(prev => {
            if (prev.some(n => n.id === newNote.id)) return prev;
            return [newNote, ...prev];
          });
        }
        else if (payload.eventType === 'UPDATE') {
          const updatedNote = mapNote(payload.new);
          setNotes(prev => prev.map(n => n.id === payload.new.id ? updatedNote : n));
        }
        else if (payload.eventType === 'DELETE') {
          setNotes(prev => prev.filter(n => n.id !== (payload.old as any).id));
        }
      }).subscribe();

const biasChannel = supabase
    .channel(`bias_sync_${userId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_bias', filter: `user_id=eq.${userId}` }, (payload) => {
      if (payload.eventType === 'INSERT') {
        setDailyBias(prev => {
          if (prev.some(b => b.date === payload.new.date)) return prev;
          return [...prev, { ...payload.new, actualOutcome: (payload.new as any).actual_outcome } as DailyBias];
        });
      }
      else if (payload.eventType === 'UPDATE') {
        setDailyBias(prev => prev.map(b => b.date === payload.new.date ? { ...payload.new, actualOutcome: (payload.new as any).actual_outcome } as DailyBias : b));
      }
    }).subscribe();

  // Cash transactions table may not exist yet - wrap in try/catch
  try {
    const cashTransactionsChannel = supabase
      .channel(`cash_transactions_sync_${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_transactions', filter: `user_id=eq.${userId}` }, (payload) => {
        if (payload.eventType === 'INSERT') {
          const newTx = mapCashTransactionFromDB(payload.new as any);
          setCashTransactions(prev => {
            if (prev.some(t => t.id === newTx.id)) return prev;
            return [newTx, ...prev];
          });
        }
        else if (payload.eventType === 'UPDATE') {
          const updatedTx = mapCashTransactionFromDB(payload.new as any);
          setCashTransactions(prev => prev.map(t => t.id === payload.new.id ? updatedTx : t));
        }
        else if (payload.eventType === 'DELETE') {
          setCashTransactions(prev => prev.filter(t => t.id !== (payload.old as any).id));
        }
      }).subscribe();
    channels.push(cashTransactionsChannel);
  } catch (e) {
    // Table doesn't exist, skip
  }

  channels.push(tradesChannel, notesChannel, biasChannel);

    return () => {
      channels.forEach((channel) => supabase.removeChannel(channel));
    };
  }, [userId, userProfile?.syncKey]);

  // Track bridge online status by checking eaSession freshness (same 15s rule as Sidebar)
  useEffect(() => {
    const checkBridgeHealth = () => {
      if (!userProfile?.eaConnected || !eaSession?.last_updated) {
        setIsBridgeOnline(false);
        return;
      }
      if (eaSession.data?.isHeartbeat === false) {
        setIsBridgeOnline(false);
        return;
      }
      const diffSeconds = (Date.now() - new Date(eaSession.last_updated).getTime()) / 1000;
      setIsBridgeOnline(diffSeconds < 15);
    };

    checkBridgeHealth();
    const healthInterval = setInterval(checkBridgeHealth, 2000);
    return () => clearInterval(healthInterval);
  }, [eaSession, userProfile?.eaConnected]);

  // Poll the local MQL5 bridge in the background if the bridge connection is active.
  // Desktop-only: the bridge runs on the user's PC at http://localhost:8888.
  // Inside the native app shell localhost is the phone itself, so polling
  // there can never succeed — skip it to avoid pointless error churn.
  useEffect(() => {
    if (!userId || !userProfile?.eaConnected || isNative) return;

    let isActive = true;
    const pollLocalBridge = async () => {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1500);
        
        const response = await fetch('http://localhost:8888/api/account', { signal: controller.signal });
        clearTimeout(timeoutId);

        if (response.ok) {
          const accData = await response.json();
          if (accData && accData.account && isActive) {
            // Persist the last known balance so it survives disconnects —
            // timestamped so stale snapshots expire (see bridgeBalance.ts).
            // Only write when the balance actually moved: every write
            // re-renders App and rebuilds the analytics snapshot.
            if (typeof accData.account.balance === 'number') {
              setLastKnownBridgeBalance(prev => {
                if (prev && prev.balance === accData.account.balance) return prev;
                return {
                  v: 1,
                  balance: accData.account.balance,
                  capturedAt: new Date().toISOString(),
                };
              });
            }
            setEASession(prev => {
              const currentData = prev?.data || {
                account: {} as any,
                openPositions: [],
                trades: []
              };
              const prevAccount = currentData.account || {};
              const nextAccount = { ...prevAccount, ...accData.account };
              // Stable identity when nothing meaningful changed — otherwise
              // every 3s poll rebuilds analytics + psychology memos.
              if (JSON.stringify(prevAccount) === JSON.stringify(nextAccount)) return prev;
              return {
                id: prev?.id || 'local-session',
                sync_key: userProfile.syncKey || '',
                last_updated: new Date().toISOString(),
                data: {
                  ...currentData,
                  account: nextAccount
                }
              };
            });
          }
        }
      } catch (e) {
        // Ignore fetch errors
      }
    };

    // 5s cadence (was 3s): the stable-identity guard above already prevents
    // no-op re-renders, this just reduces network churn on top.
    const interval = setInterval(pollLocalBridge, 5000);
    pollLocalBridge();

    return () => {
      isActive = false;
      clearInterval(interval);
    };
  }, [userId, userProfile?.eaConnected, userProfile?.syncKey]);

  return {
    trades,
    notes,
    dailyBias,
    cashTransactions,
    eaSession,
    lastKnownBridgeBalance,
    isBridgeOnline,
    editingTrade,
    isDataLoading,
    setTrades,
    setNotes,
    setDailyBias,
    setCashTransactions,
    setEASession,
    setEditingTrade,
    offlineQueue,
    addToOfflineQueue
  };
};
