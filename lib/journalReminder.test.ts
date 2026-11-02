import { beforeEach, describe, expect, it } from 'vitest';
import {
  hasShownJournalReminderToday,
  journalReminderDayKey,
  journalReminderStorageKey,
  markJournalReminderShown,
} from './journalReminder';
import { persistentRemove } from './persistentStore';

const DAILY_USER_ID = 'journal-reminder-daily-user';
const INDEPENDENT_USER_ID = 'journal-reminder-independent-user';
const OTHER_USER_ID = 'journal-reminder-other-user';
const TZ = 'UTC';

beforeEach(() => {
  persistentRemove(journalReminderStorageKey(DAILY_USER_ID));
  persistentRemove(journalReminderStorageKey(INDEPENDENT_USER_ID));
  persistentRemove(journalReminderStorageKey(OTHER_USER_ID));
});

describe('journal reminder daily guard', () => {
  it('allows one reminder per calendar day', async () => {
    const dayOne = Date.parse('2026-10-23T09:00:00Z');
    const dayTwo = Date.parse('2026-10-24T09:00:00Z');

    expect(await hasShownJournalReminderToday(DAILY_USER_ID, dayOne, TZ)).toBe(false);
    markJournalReminderShown(DAILY_USER_ID, dayOne, TZ);
    expect(await hasShownJournalReminderToday(DAILY_USER_ID, dayOne, TZ)).toBe(true);
    expect(await hasShownJournalReminderToday(DAILY_USER_ID, dayTwo, TZ)).toBe(false);
  });

  it('uses the user timezone for the day boundary', () => {
    const lateUtc = Date.parse('2026-10-23T22:30:00Z');
    expect(journalReminderDayKey(lateUtc, 'UTC')).toBe('2026-10-23');
    expect(journalReminderDayKey(lateUtc, 'Africa/Johannesburg')).toBe('2026-10-24');
  });

  it('keeps users independent', async () => {
    const now = Date.parse('2026-10-23T09:00:00Z');
    markJournalReminderShown(INDEPENDENT_USER_ID, now, TZ);

    expect(await hasShownJournalReminderToday(INDEPENDENT_USER_ID, now, TZ)).toBe(true);
    expect(await hasShownJournalReminderToday(OTHER_USER_ID, now, TZ)).toBe(false);
  });
});
