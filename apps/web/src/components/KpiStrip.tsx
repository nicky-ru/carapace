import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import { hasSpread, securityEvidence } from '../lib/equity.js';
import {
  COINGECKO_API_UTM_URL,
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_UTM_URL,
  GECKOTERMINAL_ATTRIBUTION_TEXT,
  GECKOTERMINAL_UTM_URL,
  XSTOCK_COMPUTED_LABEL,
  formatUsdDepth,
  formatUsdPrice,
} from '../lib/format.js';
import { KpiCell } from './ui/KpiCell.js';

interface KpiStripProps {
  readonly guard: SolanaGuardResponse;
  readonly loading?: boolean | undefined;
}

function isHttpsDiaHostname(referenceUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(referenceUrl);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.hostname === 'api.diadata.org'
  );
}

export function getReferenceSourceLabels(
  source: SolanaGuardResponse['telemetry']['xstockPeg']['referenceSource'],
  referenceUrl?: string | null,
): { readonly short: string; readonly link: string } {
  if (source === 'DIA_LUMINA') {
    return { short: 'DIA', link: 'DIA Lumina v2 ↗' };
  }
  if (source === 'XSTOCKS_ISSUER') {
    return { short: 'xStocks', link: 'xStocks Issuer v2 ↗' };
  }
  if (referenceUrl && isHttpsDiaHostname(referenceUrl)) {
    return { short: 'DIA', link: 'DIA Lumina v2 ↗' };
  }
  return { short: 'Ref', link: 'xStocks API v2 ↗' };
}

function formatScaledMultiplierPrefix(
  scaledUiMultiplier: string | null,
  dexPriceUsd: string | null,
): string {
  if (scaledUiMultiplier === null || dexPriceUsd === null) {
    return '';
  }
  const trimmed = scaledUiMultiplier.trim();
  if (!trimmed) {
    return '';
  }
  const mult = Number(trimmed);
  if (!Number.isFinite(mult) || mult <= 0 || mult === 1) {
    return '';
  }
  const formatted = Number.isInteger(mult) ? mult : Number(mult.toFixed(4));
  if (formatted === 0 || formatted === 1) {
    return '';
  }
  return `Per-share DEX ${formatUsdPrice(dexPriceUsd)} (${formatted}×) · `;
}

export function formatXStockSpreadText(guard: SolanaGuardResponse): string {
  const { xstockPeg } = guard.telemetry;
  const sourceLabels = getReferenceSourceLabels(
    xstockPeg.referenceSource,
    xstockPeg.referenceSourceUrl,
  );
  const multiplierPrefix =
    xstockPeg.dexPriceSource === 'JUPITER_USDC_EXECUTION' &&
    xstockPeg.dexPriceUsd !== null
      ? `Jupiter execution ${formatUsdPrice(xstockPeg.dexPriceUsd)}/share (USDC) · `
      : formatScaledMultiplierPrefix(
          xstockPeg.scaledUiMultiplier,
          xstockPeg.dexPriceUsd,
        );
  const tags = [
    ...(xstockPeg.dexPriceUnavailableReason
      ? [`DEX unavailable (${xstockPeg.dexPriceUnavailableReason})`]
      : []),
    xstockPeg.referenceStatus,
    ...(xstockPeg.marketSession ? [xstockPeg.marketSession] : []),
    ...(xstockPeg.referenceAgeSeconds !== null
      ? [`${xstockPeg.referenceAgeSeconds}s age`]
      : []),
  ].join(' · ');
  if (xstockPeg.referencePriceUsd !== null) {
    const spread = formatSpread(xstockPeg);
    const refPrice = formatUsdPrice(xstockPeg.referencePriceUsd);
    return `${multiplierPrefix}${spread ? `${spread} · ` : ''}${sourceLabels.short} ${refPrice} (${tags})`;
  }
  return `${multiplierPrefix}Reference ${tags}`;
}

function formatSpread(peg: SolanaGuardResponse['telemetry']['xstockPeg']) {
  const spread = peg.spreadBps;
  return hasSpread(peg) && spread !== null
    ? `${spread >= 0 ? '+' : ''}${spread} bps`
    : null;
}

export function equityMetrics(guard: SolanaGuardResponse) {
  const { xstockPeg, market: coingecko, jupiterSimulation } = guard.telemetry;
  const execution = xstockPeg.dexPriceSource === 'JUPITER_USDC_EXECUTION';
  const computed = hasSpread(xstockPeg);
  const pegLabel =
    execution && xstockPeg.dexPriceUsd !== null
      ? computed
        ? 'Jupiter execution for this trade size vs. equity reference'
        : 'Jupiter execution for this trade size · spread unavailable'
      : !computed
        ? 'Equity spread unavailable'
        : coingecko.attribution
          ? XSTOCK_COMPUTED_LABEL
          : 'Per-share DEX price vs. equity reference';
  const noRoute = guard.reasonCodes.some(
    (c) => c === 'NO_ENTRY_ROUTE' || c === 'NO_EXIT_ROUTE',
  );
  const loss = jupiterSimulation.roundTripLossBps;
  const liquidity = noRoute
    ? 'NO ROUTE'
    : !jupiterSimulation.exitRouteAvailable || loss === null
      ? 'UNAVAILABLE'
      : `${loss} bps`;
  const restriction = guard.flags.find(
    (f) =>
      f.code === 'TOKEN2022_MINT_PAUSED' ||
      f.code === 'INPUT_TRANSFER_RESTRICTED' ||
      f.code === 'EQUITY_MARKET_CLOSED' ||
      (f.code === 'EQUITY_REFERENCE_UNAVAILABLE' &&
        f.observedValue.includes('halt status unverified')),
  );
  const sessionDetail =
    restriction?.code === 'EQUITY_REFERENCE_UNAVAILABLE'
      ? 'Halt status unverified'
      : (restriction?.observedValue ??
        (xstockPeg.xstockTradingOpen === true
          ? '24/5 session open'
          : xstockPeg.xstockTradingOpen === false
            ? 'Session closed'
            : 'Trading status unknown'));
  const referenceLabels = getReferenceSourceLabels(
    xstockPeg.referenceSource,
    xstockPeg.referenceSourceUrl,
  );
  const status =
    xstockPeg.referenceStatus === 'UNVERIFIED_AGE'
      ? 'Age unverified'
      : xstockPeg.referenceStatus.replaceAll('_', ' ');
  const price = xstockPeg.referencePriceUsd;
  const refValue = price === null ? status : formatUsdPrice(price);
  const refDetail =
    price === null
      ? guard.dataMode === 'RECORDED_REPLAY'
        ? 'No reference at capture'
        : 'No reference for this check'
      : [
          referenceLabels.short,
          status,
          formatSpread(xstockPeg) ?? 'Spread unavailable',
        ].join(' · ');
  return {
    pegLabel,
    liquidity,
    sessionDetail,
    refValue,
    refDetail,
    referenceLabels,
  };
}

export function KpiStrip({
  guard,
  loading = false,
}: KpiStripProps): ReactElement {
  const { telemetry } = guard;
  const { market: coingecko, jupiterSimulation, xstockPeg } = telemetry;
  const execution = xstockPeg.dexPriceSource === 'JUPITER_USDC_EXECUTION';
  const security = securityEvidence(guard);
  const {
    pegLabel,
    liquidity,
    sessionDetail,
    refValue,
    refDetail,
    referenceLabels,
  } = equityMetrics(guard);
  const referenceUrl =
    xstockPeg.referenceSourceUrl ??
    'https://api.xstocks.fi/api/v2/public/assets';

  return (
    <section aria-label="Key Telemetry Metrics" className="c-kpi-section">
      <div className="c-kpi-grid">
        <KpiCell
          label="ISSUER AUTHENTICITY"
          value={security.status}
          subtext={
            security.sell
              ? `Held instrument · ${security.symbol ?? 'Unknown'}`
              : security.verified
                ? `Backed xStocks · ${telemetry.issuerVerification?.source ?? 'Unknown source'}`
                : 'Check issuer and mint'
          }
          sourceLabel="RPC ↗"
          sourceUrl={security.url}
          loading={loading}
        />
        <KpiCell
          label="TRADING SESSION"
          value={xstockPeg.marketSession ?? 'UNKNOWN'}
          subtext={sessionDetail}
          sourceLabel="xStocks ↗"
          sourceUrl="https://api.xstocks.fi/api/v2/public/assets"
          loading={loading}
        />
        <KpiCell
          label="EQUITY REFERENCE"
          value={refValue}
          subtext={refDetail}
          sourceLabel={`${referenceLabels.short} ↗`}
          sourceUrl={referenceUrl}
          loading={loading}
        />
        <KpiCell
          label="ENTRY & EXIT LIQUIDITY"
          value={liquidity}
          subtext={[
            'Round-trip loss',
            jupiterSimulation.router,
            !security.sell && coingecko.liquidityUsd !== null
              ? `Depth ${formatUsdDepth(coingecko.liquidityUsd)}`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          sourceLabel={
            guard.dataMode === 'RECORDED_REPLAY' ? 'Jup live ↗' : 'Jup ↗'
          }
          sourceTitle="View the exit pair on Jupiter. Live quotes may differ from this simulation."
          sourceUrl={jupiterSimulation.sourceUrl}
          loading={loading}
        />
      </div>

      {xstockPeg.isXStock ? (
        <div className="c-xstock-bar">
          <div>
            <strong>{pegLabel}</strong>{' '}
            <span className="mono-tabular">
              ({formatXStockSpreadText(guard)})
            </span>
          </div>
          <div className="c-xstock-citations">
            {((execution && xstockPeg.dexPriceUsd !== null) ||
              (xstockPeg.dexPriceUsd !== null && coingecko.attribution)) && (
              <a
                href={
                  execution
                    ? `https://jup.ag/swap?sell=${jupiterSimulation.inputMint}&buy=${guard.mint}`
                    : coingecko.sourceUrl
                }
                target="_blank"
                rel="noopener noreferrer"
                className="c-source-link"
              >
                {execution ? 'Jupiter ↗' : 'CoinGecko DEX ↗'}
              </a>
            )}
            <a
              href={referenceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="c-source-link"
            >
              {referenceLabels.link}
            </a>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function Attribution() {
  return (
    <div className="c-attribution-bar">
      <div className="c-attribution-links">
        <a
          href={COINGECKO_API_UTM_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="c-cg-logo-link"
          aria-label="CoinGecko API attribution"
        >
          <img
            src="/brand/coingecko-api-logo.png"
            alt="CoinGecko API"
            width={512}
            height={89}
            className="c-cg-api-logo"
          />
        </a>
        <a
          href={COINGECKO_UTM_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="c-source-link"
        >
          {COINGECKO_ATTRIBUTION_TEXT}
        </a>
        <a
          href={GECKOTERMINAL_UTM_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="c-source-link"
        >
          {GECKOTERMINAL_ATTRIBUTION_TEXT}
        </a>
      </div>
      <span>
        Routing by Jupiter · Equity references from DIA Lumina &amp; xStocks
      </span>
    </div>
  );
}
