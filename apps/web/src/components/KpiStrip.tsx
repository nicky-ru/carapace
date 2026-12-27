import type { SolanaGuardResponse } from '@carapace/schemas';
import type { ReactElement } from 'react';
import {
  COINGECKO_API_UTM_URL,
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_UTM_URL,
  GECKOTERMINAL_ATTRIBUTION_TEXT,
  GECKOTERMINAL_UTM_URL,
  XSTOCK_COMPUTED_LABEL,
  formatBpsPercent,
  formatPoolAge,
  formatUsdCompact,
  formatUsdDepth,
  formatUsdPrice,
  getTelemetrySourceBadge,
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
  return `Per-share DEX ${formatUsdPrice(dexPriceUsd)} (${formatted}×), `;
}

export function formatXStockSpreadText(guard: SolanaGuardResponse): string {
  const { xstockPeg } = guard.telemetry;
  const sourceLabels = getReferenceSourceLabels(
    xstockPeg.referenceSource,
    xstockPeg.referenceSourceUrl,
  );
  const multiplierPrefix = formatScaledMultiplierPrefix(
    xstockPeg.scaledUiMultiplier,
    xstockPeg.dexPriceUsd,
  );
  const tags = [
    xstockPeg.referenceStatus,
    ...(xstockPeg.marketSession ? [xstockPeg.marketSession] : []),
    ...(xstockPeg.referenceAgeSeconds !== null
      ? [`${xstockPeg.referenceAgeSeconds}s age`]
      : []),
  ].join(', ');
  if (xstockPeg.spreadBps !== null) {
    const sign = xstockPeg.spreadBps >= 0 ? '+' : '';
    const refPrice = formatUsdPrice(xstockPeg.referencePriceUsd);
    return `${multiplierPrefix}${sign}${xstockPeg.spreadBps} bps vs ${sourceLabels.short} ${refPrice} (${tags})`;
  }
  return `${multiplierPrefix}Reference ${tags}`;
}

export function KpiStrip({
  guard,
  loading = false,
}: KpiStripProps): ReactElement {
  const { telemetry } = guard;
  const { coingecko, jupiterSimulation, xstockPeg } = telemetry;
  const cgBadge = getTelemetrySourceBadge(coingecko.attribution);
  const solscanUrl = `https://solscan.io/token/${guard.mint}`;

  const gtScoreText =
    coingecko.gtScore !== null ? `${coingecko.gtScore.toFixed(1)}/100` : 'N/A';

  const depthValue =
    coingecko.liquidityUsd !== null
      ? formatUsdDepth(coingecko.liquidityUsd)
      : guard.verdict === 'NO_POOL'
        ? 'No pool'
        : 'N/A';

  const exitValue =
    !jupiterSimulation.exitRouteAvailable ||
    jupiterSimulation.roundTripLossBps === null
      ? 'Unroutable'
      : `${jupiterSimulation.roundTripLossBps} bps`;

  const top10Value = formatBpsPercent(telemetry.top10ConcentrationBps);
  const programName =
    telemetry.tokenProgram === 'token-2022'
      ? 'Token-2022'
      : telemetry.tokenProgram === 'spl-token'
        ? 'SPL Token'
        : 'Unknown';
  const top10SourceLabel =
    telemetry.top10ConcentrationBps !== null ? 'RPC ↗' : cgBadge;
  const top10SourceUrl =
    telemetry.top10ConcentrationBps !== null ? solscanUrl : coingecko.sourceUrl;

  const referenceUrl =
    xstockPeg.referenceSourceUrl ??
    'https://api.xstocks.fi/api/v2/public/assets';
  const referenceLabels = getReferenceSourceLabels(
    xstockPeg.referenceSource,
    referenceUrl,
  );

  return (
    <section aria-label="Key telemetry metrics" className="c-kpi-section">
      <div className="c-kpi-grid">
        <KpiCell
          label="Spot price"
          value={formatUsdPrice(coingecko.priceUsd)}
          subtext={
            <div className="c-kpi-meta">
              <span className="mono-tabular">GT Score {gtScoreText}</span>
              <span>{coingecko.gtVerified ? 'Verified' : 'Unverified'}</span>
            </div>
          }
          sourceLabel={cgBadge}
          sourceUrl={coingecko.sourceUrl}
          loading={loading}
        />
        <KpiCell
          label="Pool depth"
          value={depthValue}
          subtext={
            <div className="c-kpi-meta">
              <span className="mono-tabular">
                FDV {formatUsdCompact(coingecko.fdvUsd)}
              </span>
              <span className="mono-tabular">
                Age {formatPoolAge(coingecko.poolAgeHours)}
              </span>
            </div>
          }
          sourceLabel={cgBadge}
          sourceUrl={coingecko.sourceUrl}
          loading={loading}
        />
        <KpiCell
          label="Exit impact"
          value={exitValue}
          subtext={
            <div className="c-kpi-meta">
              <span>Router: {jupiterSimulation.router ?? 'none'}</span>
              <span>
                {jupiterSimulation.exitRouteAvailable
                  ? 'Exit route OK'
                  : 'Sell quote failed'}
              </span>
            </div>
          }
          sourceLabel={
            guard.dataMode === 'RECORDED_REPLAY' ? 'Jup live ↗' : 'Jup ↗'
          }
          sourceTitle="View the exit pair on Jupiter. Live quotes may differ from this simulation."
          sourceUrl={jupiterSimulation.sourceUrl}
          loading={loading}
        />
        <KpiCell
          label="Top-10 holders"
          value={top10Value}
          subtext={
            <div className="c-kpi-meta">
              <span>Program: {programName}</span>
            </div>
          }
          sourceLabel={top10SourceLabel}
          sourceUrl={top10SourceUrl}
          loading={loading}
        />
      </div>

      {xstockPeg.isXStock ? (
        <div className="c-xstock-bar">
          <div>
            <strong>{XSTOCK_COMPUTED_LABEL}</strong>{' '}
            <span className="mono-tabular">
              ({formatXStockSpreadText(guard)})
            </span>
          </div>
          <div className="c-xstock-citations">
            <a
              href={coingecko.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="c-source-link"
            >
              CoinGecko DEX ↗
            </a>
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

export function Attribution(): ReactElement {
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
        Routing by Jupiter; equity references from DIA Lumina and xStocks.
      </span>
    </div>
  );
}
