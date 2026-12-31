export type ApiKeyScope =
  | 'trades:read'
  | 'trades:write'
  | 'account:read'
  | 'calendar:read'
  | 'checklists:read'
  | 'checklists:write'
  | 'locks:read'
  | 'locks:write'
  | 'notes:read'
  | 'notes:write'
  | 'bridge:read'
  | 'me:read';

export interface ApiKeyScopeItem {
  value: ApiKeyScope;
  label: string;
  desc?: string;
}

export interface ApiKeyScopeGroup {
  label: string;
  items: ApiKeyScopeItem[];
}

/** Canonical permission catalog shared by Dev Tools and Agent onboarding. */
export const API_KEY_SCOPE_GROUPS: ApiKeyScopeGroup[] = [
  {
    label: 'Trades & cTrader',
    items: [
      { value: 'trades:read', label: 'Read trades & stats', desc: 'Query journal trades & analytics' },
      { value: 'trades:write', label: 'Execute & log trades', desc: 'Open, close, modify trades and journal entries' },
      { value: 'account:read', label: 'Account balance & equity', desc: 'Read balance/equity/margin via account_summary' },
    ],
  },
  {
    label: 'Discipline',
    items: [
      { value: 'calendar:read', label: 'Economic calendar', desc: "This week's economic events" },
      { value: 'checklists:read', label: 'Read checklists', desc: 'Strategy checklist templates & items' },
      { value: 'checklists:write', label: 'Write checklists', desc: 'Create/update/delete checklist templates & items' },
      { value: 'locks:read', label: 'Read trading locks', desc: 'Portfolio lock rules & summaries' },
      { value: 'locks:write', label: 'Write trading locks', desc: 'Set/disable portfolio lock rules (24h cooling-off)' },
    ],
  },
  {
    label: 'Bridge & Positions',
    items: [
      { value: 'bridge:read', label: 'Live positions', desc: 'MT5 bridge & open positions' },
    ],
  },
  {
    label: 'Notes & Profile',
    items: [
      { value: 'notes:read', label: 'Read notes', desc: 'Access playbook notes' },
      { value: 'notes:write', label: 'Write notes', desc: 'Save & edit playbook notes' },
      { value: 'me:read', label: 'Profile info', desc: 'Read user metadata' },
    ],
  },
];

export const ALL_API_KEY_SCOPES: ApiKeyScope[] = API_KEY_SCOPE_GROUPS.flatMap((g) =>
  g.items.map((i) => i.value),
);
