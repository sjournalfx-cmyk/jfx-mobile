import { hydrateKeysFromNative, persistentGetSync, persistentSet } from './persistentStore';
import { getSASTDateTime } from './timeUtils';

const REMINDER_KEY_PREFIX = 'jfx_journal_reminder_last_shown_';
const hydrationPromises = new Map<string, Promise<void>>();
const shownToday = new Map<string, string>();

export const journalReminderStorageKey = (userId: string): string =>
  `${REMINDER_KEY_PREFIX}${userId || 'guest'}`;

export const journalReminderDayKey = (now = Date.now(), timezone?: string): string => {
  try {
    return getSASTDateTime(new Date(now), timezone).date;
  } catch {
    return getSASTDateTime(new Date(now)).date;
  }
};

const ensureKeyHydrated = (key: string): Promise<void> => {
  const existing = hydrationPromises.get(key);
  if (existing) return existing;
  const pending = hydrateKeysFromNative([key]).catch(() => {});
  hydrationPromises.set(key, pending);
  return pending;
};

export const hasShownJournalReminderToday = async (
  userId: string,
  now = Date.now(),
  timezone?: string,
): Promise<boolean> => {
  if (!userId) return false;
  const dayKey = journalReminderDayKey(now, timezone);
  if (shownToday.get(userId) === dayKey) return true;
  const key = journalReminderStorageKey(userId);
  await ensureKeyHydrated(key);
  if (shownToday.get(userId) === dayKey) return true;
  return persistentGetSync(key) === dayKey;
};

export const markJournalReminderShown = (
  userId: string,
  now = Date.now(),
  timezone?: string,
): void => {
  if (!userId) return;
  const dayKey = journalReminderDayKey(now, timezone);
  shownToday.set(userId, dayKey);
  persistentSet(journalReminderStorageKey(userId), dayKey);
};
