import {
  type ReasonCode,
  type SolanaGuardResponse,
  USDC_MINT,
  USDT_MINT,
  type UnsupportedInstrumentReasonCode,
  WSOL_MINT,
} from '@carapace/schemas';
import type { IssuerListedMint } from './coingecko-client.js';
import {
  BACKED_XSTOCKS_KNOWN_AUTHORITIES,
  OFFLINE_RWA_SEED_MINTS,
  PINNED_SETTLEMENT_MINTS,
  REGULATED_RWA_ISSUERS,
  XSTOCKS_ISSUER_ID,
  XSTOCKS_SYMBOL_TO_UNDERLYING,
  verifyIssuerRoles,
} from './rwa-registry.js';
import type { ParsedSolanaMintAccount } from './solana-rpc.js';

export const APPROVED_SETTLEMENT_MINTS: ReadonlySet<string> =
  PINNED_SETTLEMENT_MINTS;
export const APPROVED_SETTLEMENT_MINT_LIST = [
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
] as const;
const APPROVED_SETTLEMENT_ASSETS = ['USDC', 'USDT', 'SOL'] as const;
const SUPPORTED_EQUITY_ISSUERS = [XSTOCKS_ISSUER_ID] as const;

function isApprovedSettlementMint(mint: string): boolean {
  return APPROVED_SETTLEMENT_MINTS.has(mint);
}

export type TradeDirection = 'BUY' | 'SELL';

export interface EligibleTradePair {
  readonly eligibleShape: true;
  readonly direction: TradeDirection;
  readonly inputMint: string;
  readonly mint: string;
  readonly settlementMint: string;
  readonly securityMint: string;
}

interface IneligibleTradePair {
  readonly eligibleShape: false;
  readonly reasonCode: UnsupportedInstrumentReasonCode;
  readonly message: string;
  readonly inputMint: string;
  readonly mint: string;
}

type TradePairShape = EligibleTradePair | IneligibleTradePair;

export type IssuerMembershipCheck =
  | {
      readonly status: 'LISTED';
      readonly entry: IssuerListedMint;
      readonly source: 'XSTOCKS_V2';
    }
  | {
      readonly status: 'MINT_MISMATCH';
      readonly symbol: string;
      readonly expectedMint: string;
    }
  | { readonly status: 'UNLISTED' }
  | { readonly status: 'UNAVAILABLE' };

type InstrumentEligibilityResult =
  | {
      readonly status: 'ELIGIBLE';
      readonly direction: TradeDirection;
      readonly securityMint: string;
      readonly settlementMint: string;
      readonly issuerId: typeof XSTOCKS_ISSUER_ID;
      readonly source: 'REPLAY' | 'XSTOCKS_V2';
    }
  | {
      readonly status: 'UNSUPPORTED';
      readonly reasonCode: 'UNSUPPORTED_INSTRUMENT';
      readonly message: string;
      readonly direction: TradeDirection;
      readonly securityMint: string;
      readonly settlementMint: string;
    }
  | {
      readonly status: 'UNVERIFIED_IDENTITY';
      readonly reasonCode:
        | 'UNVERIFIED_INSTRUMENT_IDENTITY'
        | 'ISSUER_AUTHORITY_MISMATCH';
      readonly message: string;
      readonly direction: TradeDirection;
      readonly securityMint: string;
      readonly settlementMint: string;
      readonly issuerId: typeof XSTOCKS_ISSUER_ID;
    }
  | {
      readonly status: 'UNAVAILABLE';
      readonly degradedReasonCodes: readonly ReasonCode[];
      readonly message: string;
      readonly direction: TradeDirection;
      readonly securityMint: string;
      readonly settlementMint: string;
    };

export interface SecurityIdentityFailure {
  readonly code: 'UNVERIFIED_INSTRUMENT_IDENTITY' | 'ISSUER_AUTHORITY_MISMATCH';
  readonly message: string;
  readonly mint: string;
}

interface UnsupportedInstrumentErrorParams {
  readonly reasonCode: UnsupportedInstrumentReasonCode;
  readonly reasonCodes?: readonly UnsupportedInstrumentReasonCode[];
  readonly message: string;
  readonly mint: string;
  readonly inputMint: string;
  readonly tradeDirection?: TradeDirection | null;
  readonly securityMint?: string | null;
  readonly settlementMint?: string | null;
}

export class UnsupportedInstrumentError extends Error {
  readonly code = 'UNSUPPORTED_INSTRUMENT' as const;
  readonly statusCode = 422 as const;
  readonly reasonCode: UnsupportedInstrumentReasonCode;
  readonly reasonCodes: readonly UnsupportedInstrumentReasonCode[];
  readonly mint: string;
  readonly inputMint: string;
  readonly tradeDirection: TradeDirection | null;
  readonly securityMint: string | null;
  readonly settlementMint: string | null;
  readonly supportedSettlementAssets = APPROVED_SETTLEMENT_ASSETS;
  readonly supportedSettlementMints = APPROVED_SETTLEMENT_MINT_LIST;
  readonly supportedIssuers = SUPPORTED_EQUITY_ISSUERS;
  readonly retryable = false as const;
  readonly requiresCautionAck = false as const;

  constructor(params: UnsupportedInstrumentErrorParams) {
    super(params.message);
    this.name = 'UnsupportedInstrumentError';
    this.reasonCode = params.reasonCode;
    this.reasonCodes =
      params.reasonCodes && params.reasonCodes.length > 0
        ? params.reasonCodes
        : [params.reasonCode];
    this.mint = params.mint;
    this.inputMint = params.inputMint;
    this.tradeDirection = params.tradeDirection ?? null;
    this.securityMint = params.securityMint ?? null;
    this.settlementMint = params.settlementMint ?? null;
  }
}

const CURATED_XSTOCK_SYMBOLS: ReadonlySet<string> = new Set([
  ...Object.keys(XSTOCKS_SYMBOL_TO_UNDERLYING),
  ...Object.values(OFFLINE_RWA_SEED_MINTS).map((entry) =>
    entry.symbol.toUpperCase(),
  ),
]);

function isKnownXStockMint(mint: string): boolean {
  return OFFLINE_RWA_SEED_MINTS[mint] !== undefined;
}

export function resolveTradePairShape(
  inputMint: string,
  mint: string,
): TradePairShape {
  if (inputMint === mint) {
    return {
      eligibleShape: false,
      reasonCode: 'SAME_MINT_PAIR',
      message:
        'Input mint and output mint must differ; evaluate a verified tokenized stock/ETF paired with USDC, USDT, or SOL (WSOL).',
      inputMint,
      mint,
    };
  }

  const inputIsSettlement = isApprovedSettlementMint(inputMint);
  const outputIsSettlement = isApprovedSettlementMint(mint);

  if (inputIsSettlement && outputIsSettlement) {
    return {
      eligibleShape: false,
      reasonCode: 'SETTLEMENT_TO_SETTLEMENT_PAIR',
      message:
        'Settlement-to-settlement pairs are not supported; pair a verified tokenized stock/ETF with USDC, USDT, or SOL (WSOL).',
      inputMint,
      mint,
    };
  }

  if (!inputIsSettlement && !outputIsSettlement) {
    const bothKnownXStocks =
      isKnownXStockMint(inputMint) && isKnownXStockMint(mint);
    return {
      eligibleShape: false,
      reasonCode: 'UNSUPPORTED_SETTLEMENT_ASSET',
      message: bothKnownXStocks
        ? 'Direct stock-to-stock pairs are not supported; trade each verified tokenized stock/ETF against USDC, USDT, or SOL (WSOL).'
        : 'Pair must include an approved settlement asset: USDC, USDT, or SOL (WSOL).',
      inputMint,
      mint,
    };
  }

  if (inputIsSettlement) {
    return {
      eligibleShape: true,
      direction: 'BUY',
      inputMint,
      mint,
      settlementMint: inputMint,
      securityMint: mint,
    };
  }

  return {
    eligibleShape: true,
    direction: 'SELL',
    inputMint,
    mint,
    settlementMint: mint,
    securityMint: inputMint,
  };
}

function uriReferencesXStocks(uri: string | null): boolean {
  if (!uri) return false;
  const trimmed = uri.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    return (
      hostname === 'backed.fi' ||
      hostname.endsWith('.backed.fi') ||
      hostname.includes('xstocks') ||
      pathname.includes('xstocks')
    );
  } catch {
    const lower = trimmed.toLowerCase();
    return lower.includes('backed.fi') || lower.includes('xstocks');
  }
}

function hasCuratedXStockSymbol(rawSymbol: unknown): boolean {
  if (typeof rawSymbol !== 'string') return false;
  const normalized = rawSymbol.trim().toUpperCase();
  return normalized.length > 0 && CURATED_XSTOCK_SYMBOLS.has(normalized);
}

function isKnownXStockAuthority(value: unknown): boolean {
  return (
    typeof value === 'string' && BACKED_XSTOCKS_KNOWN_AUTHORITIES.has(value)
  );
}

function extensionHasXStockImitationSignal(
  ext: ParsedSolanaMintAccount['token2022Extensions'][number],
): boolean {
  switch (ext.type) {
    case 'tokenMetadata':
      return (
        hasCuratedXStockSymbol(ext.details.symbol) ||
        (typeof ext.details.uri === 'string' &&
          uriReferencesXStocks(ext.details.uri))
      );
    case 'permanentDelegate':
      return isKnownXStockAuthority(ext.details.delegate);
    case 'pausable':
    case 'pausableConfig':
    case 'confidentialTransferMint':
    case 'confidentialTransferFeeConfig':
      return isKnownXStockAuthority(ext.details.authority);
    default:
      return false;
  }
}

export function hasXStockImitationSignals(
  account: ParsedSolanaMintAccount,
): boolean {
  if (account.degraded || !account.exists || !account.isMint) {
    return false;
  }
  if (account.scaledUiAmountConfig !== null) {
    return true;
  }
  if (
    isKnownXStockAuthority(account.mintAuthority) ||
    isKnownXStockAuthority(account.freezeAuthority) ||
    uriReferencesXStocks(account.metadataUri)
  ) {
    return true;
  }
  return account.token2022Extensions.some(extensionHasXStockImitationSignal);
}

export function evaluateInstrumentEligibility(params: {
  readonly pair: EligibleTradePair;
  readonly securityAccount: ParsedSolanaMintAccount;
  readonly membership: IssuerMembershipCheck;
  readonly replay: boolean;
}): InstrumentEligibilityResult {
  const { pair, securityAccount, membership, replay } = params;
  const { direction, securityMint, settlementMint } = pair;

  if (securityAccount.degraded) {
    return {
      status: 'UNAVAILABLE',
      degradedReasonCodes: [
        'SOLANA_RPC_DEGRADED',
        'ISSUER_VERIFICATION_UNAVAILABLE',
      ],
      message:
        'Solana RPC mint account telemetry is temporarily unavailable; issuer identity cannot be verified.',
      direction,
      securityMint,
      settlementMint,
    };
  }

  const issuer = REGULATED_RWA_ISSUERS[XSTOCKS_ISSUER_ID];
  const rolesValid =
    issuer !== undefined && verifyIssuerRoles(issuer, securityAccount, replay);

  if (membership.status === 'LISTED') {
    if (rolesValid) {
      return {
        status: 'ELIGIBLE',
        direction,
        securityMint,
        settlementMint,
        issuerId: XSTOCKS_ISSUER_ID,
        source: replay ? 'REPLAY' : membership.source,
      };
    }
    return {
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'ISSUER_AUTHORITY_MISMATCH',
      message:
        'Token is listed in the issuer catalog but its on-chain Token-2022 program or authority configuration does not match Backed xStocks.',
      direction,
      securityMint,
      settlementMint,
      issuerId: XSTOCKS_ISSUER_ID,
    };
  }

  if (membership.status === 'MINT_MISMATCH') {
    return {
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'UNVERIFIED_INSTRUMENT_IDENTITY',
      message: `Issuer catalog symbol ${membership.symbol} resolves to mint ${membership.expectedMint}, not ${securityMint}.`,
      direction,
      securityMint,
      settlementMint,
      issuerId: XSTOCKS_ISSUER_ID,
    };
  }

  if (membership.status === 'UNAVAILABLE') {
    if (rolesValid) {
      return {
        status: 'UNAVAILABLE',
        degradedReasonCodes: ['ISSUER_VERIFICATION_UNAVAILABLE'],
        message:
          'Issuer catalog verification is temporarily unavailable for a mint with matching Backed xStocks authorities.',
        direction,
        securityMint,
        settlementMint,
      };
    }
    if (hasXStockImitationSignals(securityAccount)) {
      return {
        status: 'UNVERIFIED_IDENTITY',
        reasonCode: 'UNVERIFIED_INSTRUMENT_IDENTITY',
        message:
          'Token exhibits xStocks metadata, authority, or scaled-UI signals but failed issuer authority verification while catalog verification was unavailable.',
        direction,
        securityMint,
        settlementMint,
        issuerId: XSTOCKS_ISSUER_ID,
      };
    }
    return {
      status: 'UNSUPPORTED',
      reasonCode: 'UNSUPPORTED_INSTRUMENT',
      message:
        'Token is not a verified tokenized stock/ETF eligible for Carapace evaluation.',
      direction,
      securityMint,
      settlementMint,
    };
  }

  if (rolesValid || hasXStockImitationSignals(securityAccount)) {
    return {
      status: 'UNVERIFIED_IDENTITY',
      reasonCode: 'UNVERIFIED_INSTRUMENT_IDENTITY',
      message:
        'Token carries xStocks authority or imitation signals but is not listed as an official Solana deployment by Backed xStocks.',
      direction,
      securityMint,
      settlementMint,
      issuerId: XSTOCKS_ISSUER_ID,
    };
  }

  return {
    status: 'UNSUPPORTED',
    reasonCode: 'UNSUPPORTED_INSTRUMENT',
    message:
      'Token is not a verified tokenized stock/ETF eligible for Carapace evaluation.',
    direction,
    securityMint,
    settlementMint,
  };
}

export function assertGuardResponseVerifiedIdentity(
  pair: EligibleTradePair,
  guard: SolanaGuardResponse,
  callbacks: {
    readonly onUnavailable: (
      codes: readonly ReasonCode[],
      message: string,
    ) => never;
    readonly onBlocked: (
      failure: SecurityIdentityFailure,
      auditHash: string,
    ) => never;
  },
): void {
  const definitiveCode = guard.reasonCodes.includes('ISSUER_AUTHORITY_MISMATCH')
    ? ('ISSUER_AUTHORITY_MISMATCH' as const)
    : guard.reasonCodes.includes('UNVERIFIED_INSTRUMENT_IDENTITY')
      ? ('UNVERIFIED_INSTRUMENT_IDENTITY' as const)
      : null;
  if (definitiveCode !== null) {
    callbacks.onBlocked(
      {
        code: definitiveCode,
        message:
          pair.direction === 'BUY'
            ? 'Target tokenized stock/ETF did not pass independent Backed xStocks issuer verification.'
            : 'Held tokenized stock/ETF did not pass independent Backed xStocks issuer verification.',
        mint: pair.securityMint,
      },
      guard.auditHash,
    );
  }
  if (pair.direction === 'BUY') {
    const verification = guard.telemetry.issuerVerification;
    if (verification?.status === 'UNAVAILABLE') {
      callbacks.onUnavailable(
        ['ISSUER_VERIFICATION_UNAVAILABLE'],
        'Issuer identity verification is temporarily unavailable for the target tokenized stock/ETF.',
      );
    }
    if (
      !verification ||
      verification.issuer !== XSTOCKS_ISSUER_ID ||
      verification.status !== 'VERIFIED'
    ) {
      callbacks.onBlocked(
        {
          code:
            verification?.status === 'REJECTED'
              ? 'ISSUER_AUTHORITY_MISMATCH'
              : 'UNVERIFIED_INSTRUMENT_IDENTITY',
          message:
            'Target tokenized stock/ETF did not pass independent Backed xStocks issuer verification.',
          mint: pair.securityMint,
        },
        guard.auditHash,
      );
    }
  } else {
    const heldToken = guard.telemetry.heldToken;
    if (
      heldToken?.mint === pair.securityMint &&
      heldToken.issuerStatus === 'UNAVAILABLE'
    ) {
      callbacks.onUnavailable(
        ['ISSUER_VERIFICATION_UNAVAILABLE'],
        'Issuer identity verification is temporarily unavailable for the held tokenized stock/ETF.',
      );
    }
    if (
      !heldToken ||
      heldToken.mint !== pair.securityMint ||
      heldToken.issuerStatus !== 'VERIFIED'
    ) {
      callbacks.onBlocked(
        {
          code:
            heldToken?.issuerStatus === 'REJECTED'
              ? 'ISSUER_AUTHORITY_MISMATCH'
              : 'UNVERIFIED_INSTRUMENT_IDENTITY',
          message:
            'Held tokenized stock/ETF did not pass independent Backed xStocks issuer verification.',
          mint: pair.securityMint,
        },
        guard.auditHash,
      );
    }
  }

  if (!guard.telemetry.xstockPeg.isXStock) {
    callbacks.onBlocked(
      {
        code: 'UNVERIFIED_INSTRUMENT_IDENTITY',
        message:
          'Guard telemetry did not confirm an eligible tokenized stock/ETF instrument.',
        mint: pair.securityMint,
      },
      guard.auditHash,
    );
  }
}
