export type IntegrationTab = 'mcp' | 'curl' | 'json';
export type GuardMode = 'live' | 'replay';
export type TradeSide = 'buy' | 'sell';

interface UrlState {
  readonly mint?: string | undefined;
  readonly mode?: GuardMode | undefined;
  readonly side?: TradeSide | undefined;
  readonly amount?: string | undefined;
  readonly tab?: IntegrationTab | undefined;
}

export interface UrlStateDefaults {
  readonly mint: string;
  readonly mode: GuardMode;
  readonly side: TradeSide;
  readonly amount: string;
  readonly tab: IntegrationTab;
}

const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const POSITIVE_DECIMAL_RE = /^\d+(?:\.\d*)?$/;

function parseMint(raw: string | null): string | undefined {
  const trimmed = raw?.trim() ?? '';
  return BASE58_MINT_RE.test(trimmed) ? trimmed : undefined;
}

function parseMode(raw: string | null): GuardMode | undefined {
  return raw === 'live' || raw === 'replay' ? raw : undefined;
}

function parseSide(raw: string | null): TradeSide | undefined {
  return raw === 'buy' || raw === 'sell' ? raw : undefined;
}

function parseAmount(raw: string | null): string | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed || !POSITIVE_DECIMAL_RE.test(trimmed)) return undefined;
  return /[1-9]/.test(trimmed) ? trimmed : undefined;
}

function parseTab(raw: string | null): IntegrationTab | undefined {
  return raw === 'mcp' || raw === 'curl' || raw === 'json' ? raw : undefined;
}

export function parseUrlState(search: string): UrlState {
  const params = new URLSearchParams(search);
  const mint = parseMint(params.get('mint'));
  const side = parseSide(params.get('side'));
  const rawMode = parseMode(params.get('mode'));
  const mode = side === 'sell' ? 'live' : rawMode;
  const amount = parseAmount(params.get('amount'));
  const tab = parseTab(params.get('tab'));

  return {
    ...(mint !== undefined ? { mint } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(side !== undefined ? { side } : {}),
    ...(amount !== undefined ? { amount } : {}),
    ...(tab !== undefined ? { tab } : {}),
  };
}

export function buildUrlSearch(
  state: UrlStateDefaults,
  defaults: UrlStateDefaults,
): string {
  const params = new URLSearchParams();
  const normalizedMode: GuardMode = state.side === 'sell' ? 'live' : state.mode;
  const normalizedAmount = state.amount.trim();

  if (state.mint !== defaults.mint && BASE58_MINT_RE.test(state.mint)) {
    params.set('mint', state.mint);
  }
  if (state.side !== defaults.side) {
    params.set('side', state.side);
  }
  if (normalizedMode !== defaults.mode) {
    params.set('mode', normalizedMode);
  }
  if (
    normalizedAmount !== defaults.amount &&
    parseAmount(normalizedAmount) !== undefined
  ) {
    params.set('amount', normalizedAmount);
  }
  if (state.tab !== defaults.tab) {
    params.set('tab', state.tab);
  }

  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

export function syncUrlState(
  state: UrlStateDefaults,
  defaults: UrlStateDefaults,
): void {
  if (typeof window === 'undefined') return;
  const nextSearch = buildUrlSearch(state, defaults);
  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState(null, '', nextUrl);
  }
}
