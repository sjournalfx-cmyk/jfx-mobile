/**
 * Pure helpers extracted from components/AIChat.tsx: daily-credit state,
 * currency formatting, and the [WIDGET:MERMAID] structured-block parser.
 * No React/DOM dependencies — unit-testable in isolation.
 */

// --- Utilities ---
export const DAILY_CREDIT_MAX = 10;
// Longest single message accepted. Keeps payloads far below the proxy's
// 512KB cap and bounds model latency for everyone sharing the quota.
export const MAX_INPUT_CHARS = 6000;
// Cap persisted history so power users can never blow the localStorage quota.
export const MAX_STORED_MESSAGES = 150;

export type DailyCreditState = {
  date: string;
  researchRemaining: number;
  mentorRemaining: number;
};

export const getLocalDateKey = (date = new Date()) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
);

export const createDailyCreditState = (date = getLocalDateKey()): DailyCreditState => ({
  date,
  researchRemaining: DAILY_CREDIT_MAX,
  mentorRemaining: DAILY_CREDIT_MAX,
});

export const formatSignedCurrency = (value: number, symbol: string) => (
  `${value < 0 ? '-' : ''}${symbol}${Math.abs(value).toFixed(2)}`
);

export type StructuredWidget =
  | {
      kind: 'mermaid';
      title: string;
      type: string;
      raw: string;
      body: string;
    };

export type StructuredBlock =
  | { type: 'text'; content: string }
  | { type: 'widget'; widget: StructuredWidget };

const WIDGET_OPEN_REGEX = /\[WIDGET:(MERMAID)(?::([^\]]+))?\]/g;
const WIDGET_CLOSE_REGEX = /\[\/WIDGET:(MERMAID)\]|\[\/WIDGET\]/g;

export const findWidgetCloseIndex = (text: string, kind: string, fromIndex: number) => {
  WIDGET_CLOSE_REGEX.lastIndex = fromIndex;
  let match: RegExpExecArray | null;

  while ((match = WIDGET_CLOSE_REGEX.exec(text)) !== null) {
    const matchedKind = match[1];
    if (!matchedKind || matchedKind === kind) {
      return {
        closeStart: match.index,
        closeEnd: WIDGET_CLOSE_REGEX.lastIndex,
      };
    }
  }

  return null;
};

export const parseStructuredBlocks = (text: string): StructuredBlock[] => {
  const blocks: StructuredBlock[] = [];
  WIDGET_OPEN_REGEX.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = WIDGET_OPEN_REGEX.exec(text)) !== null) {
    const before = text.slice(lastIndex, match.index);
    if (before) {
      blocks.push({ type: 'text', content: before });
    }

    const kind = match[1];
    const meta = (match[2] || '').trim();
    const bodyStart = WIDGET_OPEN_REGEX.lastIndex;
    const closeMatch = findWidgetCloseIndex(text, kind, bodyStart);
    const closeStart = closeMatch?.closeStart ?? text.length;
    const closeEnd = closeMatch?.closeEnd ?? text.length;
    const body = text
      .slice(bodyStart, closeStart)
      .replace(/\[\/WIDGET(?::(?:CHECKLIST|MERMAID))?\]\s*$/i, '')
      .trim();

    blocks.push({
      type: 'widget',
      widget: {
        kind: 'mermaid',
        title: meta || 'Flowchart',
        type: meta || 'FLOWCHART',
        body,
        raw: text.slice(match.index, closeEnd),
      },
    });

    lastIndex = closeEnd;
    WIDGET_OPEN_REGEX.lastIndex = closeEnd;
  }

  const after = text.slice(lastIndex);
  if (after) {
    blocks.push({ type: 'text', content: after });
  }

  return blocks.length > 0 ? blocks : [{ type: 'text', content: text }];
};

export const stripStructuredBlocks = (text: string) => parseStructuredBlocks(text)
  .filter((block): block is Extract<StructuredBlock, { type: 'text' }> => block.type === 'text')
  .map((block) => block.content)
  .join('')
  .replace(/\[SECTION:[A-Z_]+\]/g, '')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

export const isPairPerformanceQuestion = (input: string) => {
  const normalized = input.toLowerCase();
  return (
    normalized.includes('biggest losing pair') ||
    normalized.includes('biggest lossing pair') ||
    normalized.includes('worst pair') ||
    normalized.includes('losing pair') ||
    normalized.includes('best pair') ||
    normalized.includes('winning pair') ||
    normalized.includes('most profitable pair') ||
    normalized.includes('least profitable pair')
  );
};
