import { z } from 'zod';
import type { SignalCard } from './types.js';

export const DEFAULT_ALLOWED_CITATION_HOSTS = [
  'coingecko.com',
  'geckoterminal.com',
  'jup.ag',
  'solscan.io',
  'explorer.solana.com',
  'solana.fm',
  'solana.com',
  'api.mainnet-beta.solana.com',
  'pyth.network',
  'pyth.dourolabs.app',
  'xstocks.fi',
] as const;

const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function isAllowedCitationUrl(
  rawUrl: string,
  allowedHosts: readonly string[] = DEFAULT_ALLOWED_CITATION_HOSTS,
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.port !== '') return false;

    const hostname = parsed.hostname.toLowerCase();
    if (
      !hostname ||
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.startsWith('[') ||
      IPV4_LITERAL_RE.test(hostname)
    ) {
      return false;
    }

    return allowedHosts.some((allowed) => {
      const normalized = allowed.toLowerCase();
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    });
  } catch {
    return false;
  }
}

const rawSignalCardSchema = z.object({
  toolId: z.string().trim().min(1),
  asset: z.string().trim().min(1),
  metric: z.string().trim().min(1),
  value: z.union([
    z.number().refine((n) => Number.isFinite(n)),
    z.string().trim().min(1),
  ]),
  unit: z.string().trim().min(1),
  direction: z.enum(['safe', 'warn', 'risk', 'neutral']),
  confidence: z.number().refine((n) => Number.isFinite(n) && n >= 0 && n <= 1),
  sourceUrl: z.string().trim().min(1),
  relatedSourceUrls: z.array(z.string().trim().min(1)).optional(),
  claim: z.string().trim().min(1).optional(),
  observedAt: z.string().trim().min(1),
});

export interface SanitizeSignalCardsOptions {
  readonly expectedAsset?: string | undefined;
  readonly expectedAliases?: readonly string[] | undefined;
  readonly expectedToolId?: string | undefined;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly allowedNumericTokens?: ReadonlySet<string> | undefined;
}

export interface SanitizeSignalCardsResult {
  readonly validCards: readonly SignalCard[];
  readonly droppedCount: number;
  readonly droppedReasons: readonly string[];
}

function validateCardUrls(
  card: z.infer<typeof rawSignalCardSchema>,
  allowedHosts: readonly string[],
): string | null {
  if (!isAllowedCitationUrl(card.sourceUrl, allowedHosts)) {
    return 'disallowed_source_url';
  }
  if (
    card.relatedSourceUrls?.some(
      (relatedUrl) => !isAllowedCitationUrl(relatedUrl, allowedHosts),
    )
  ) {
    return 'disallowed_related_url';
  }
  return null;
}

function validateCardBinding(
  card: z.infer<typeof rawSignalCardSchema>,
  options: SanitizeSignalCardsOptions,
): string | null {
  if (options.expectedToolId && card.toolId !== options.expectedToolId) {
    return 'tool_identity_mismatch';
  }
  if (options.expectedAsset) {
    const validAssets = new Set<string>([
      options.expectedAsset,
      ...(options.expectedAliases ?? []),
    ]);
    if (!validAssets.has(card.asset)) {
      return 'asset_binding_mismatch';
    }
  }
  return null;
}

export function sanitizeSignalCards(
  cards: readonly unknown[],
  options: SanitizeSignalCardsOptions = {},
): SanitizeSignalCardsResult {
  const allowedHosts = options.allowedHosts ?? DEFAULT_ALLOWED_CITATION_HOSTS;
  const validCards: SignalCard[] = [];
  const droppedReasons: string[] = [];

  for (const [index, rawCard] of cards.entries()) {
    const parsed = rawSignalCardSchema.safeParse(rawCard);
    if (!parsed.success) {
      droppedReasons.push(`card[${index}]:schema_invalid`);
      continue;
    }

    const card = parsed.data;
    if (!Number.isFinite(Date.parse(card.observedAt))) {
      droppedReasons.push(`card[${index}]:invalid_observed_at`);
      continue;
    }

    const urlIssue = validateCardUrls(card, allowedHosts);
    if (urlIssue) {
      droppedReasons.push(`card[${index}]:${urlIssue}`);
      continue;
    }

    const bindingIssue = validateCardBinding(card, options);
    if (bindingIssue) {
      droppedReasons.push(`card[${index}]:${bindingIssue}`);
      continue;
    }

    if (
      card.claim !== undefined &&
      options.allowedNumericTokens !== undefined &&
      !hasOnlyAllowedNumbers(card.claim, options.allowedNumericTokens)
    ) {
      droppedReasons.push(`card[${index}]:ungrounded_claim_digits`);
      continue;
    }

    const normalized: SignalCard = {
      toolId: card.toolId,
      asset: card.asset,
      metric: card.metric,
      value: card.value,
      unit: card.unit,
      direction: card.direction,
      confidence: card.confidence,
      sourceUrl: card.sourceUrl,
      observedAt: card.observedAt,
      ...(card.claim !== undefined ? { claim: card.claim } : {}),
      ...(card.relatedSourceUrls
        ? { relatedSourceUrls: card.relatedSourceUrls }
        : {}),
    };
    validCards.push(normalized);
  }

  return {
    validCards,
    droppedCount: droppedReasons.length,
    droppedReasons,
  };
}

const NUMBER_TOKEN_RE = /\d+(?:,\d{3})*(?:\.\d+)?/g;
const CITATION_ANCHOR_RE = /\[\d+\]/g;
const URL_RE = /https?:\/\/\S+/g;
const KNOWN_IDENTIFIER_TOKENS_RE =
  /\b(?:Token-2022|Token2022|Memo\s+v2|Swap\s+V2|ERC-8004|ERC-8021|Top-10|24h|24\/[57]|v[0-2]|V[0-2])\b/gi;

function extractNormalizedNumbers(text: string): string[] {
  const cleaned = text
    .replace(URL_RE, ' ')
    .replace(CITATION_ANCHOR_RE, ' ')
    .replace(KNOWN_IDENTIFIER_TOKENS_RE, ' ');
  const matches = cleaned.match(NUMBER_TOKEN_RE) ?? [];
  return matches.map((token) => token.replaceAll(',', ''));
}

export function collectAllowedNumericTokens(
  cards: readonly SignalCard[],
  extraTexts: readonly string[] = [],
): Set<string> {
  const tokens = new Set<string>();
  for (const card of cards) {
    for (const num of extractNormalizedNumbers(String(card.value))) {
      tokens.add(num);
    }
    for (const num of extractNormalizedNumbers(card.unit)) {
      tokens.add(num);
    }
  }
  for (const text of extraTexts) {
    for (const num of extractNormalizedNumbers(text)) {
      tokens.add(num);
    }
  }
  return tokens;
}

export function hasOnlyAllowedNumbers(
  text: string,
  allowedNumericTokens: ReadonlySet<string>,
): boolean {
  return extractNormalizedNumbers(text).every((token) =>
    allowedNumericTokens.has(token),
  );
}

export interface ZeroDigitCheckResult {
  readonly ok: boolean;
  readonly uncitedTokens: readonly string[];
  readonly missingCitationAnchor: boolean;
}

export function verifyZeroUncitedDigits(
  prose: string,
  allowedNumericTokens: ReadonlySet<string>,
): ZeroDigitCheckResult {
  const numbersInProse = extractNormalizedNumbers(prose);
  if (numbersInProse.length === 0) {
    return { ok: true, uncitedTokens: [], missingCitationAnchor: false };
  }

  const hasAnchor = /\[\d+\]/.test(prose);
  const uncitedTokens = numbersInProse.filter(
    (token) => !allowedNumericTokens.has(token),
  );

  return {
    ok: hasAnchor && uncitedTokens.length === 0,
    uncitedTokens,
    missingCitationAnchor: !hasAnchor,
  };
}
