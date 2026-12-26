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

function getReferenceSourceLabels(
  source: SolanaGuardResponse['telemetry']['xstockPeg']['referenceSource'],
): { readonly short: string; readonly link: string } {
  if (source === 'DIA_LUMINA') {
    return { short: 'DIA', link: 'DIA Lumina v2 ↗' };
  }
  if (source === 'XSTOCKS_ISSUER') {
    return { short: 'xStocks', link: 'xStocks Issuer v2 ↗' };
  }
  return { short: 'Ref', link: 'xStocks API v2 ↗' };
}

function formatXStockSpreadText(guard: SolanaGuardResponse): string {
  const { xstockPeg } = guard.telemetry;
  const sourceLabels = getReferenceSourceLabels(xstockPeg.referenceSource);
  const tags = [
    xstockPeg.referenceStatus,
    ...(xstockPeg.marketSession ? [xstockPeg.marketSession] : []),
    ...(xstockPeg.referenceAgeSeconds !== null
      ? [`${xstockPeg.referenceAgeSeconds}s age`]
      : []),
  ].join(' · ');
  if (xstockPeg.spreadBps !== null) {
    const sign = xstockPeg.spreadBps >= 0 ? '+' : '';
    const refPrice = formatUsdPrice(xstockPeg.referencePriceUsd);
    return `${sign}${xstockPeg.spreadBps} bps · ${sourceLabels.short} ${refPrice} (${tags})`;
  }
  return `Reference ${tags}`;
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
  const spotSubtext = `GT Score ${gtScoreText} · ${coingecko.gtVerified ? 'gt_verified' : 'unverified'}`;

  const depthValue =
    coingecko.liquidityUsd !== null
      ? formatUsdDepth(coingecko.liquidityUsd)
      : guard.verdict === 'NO_POOL'
        ? 'NO POOL'
        : 'N/A';
  const depthSubtext = `FDV ${formatUsdCompact(coingecko.fdvUsd)} · Age ${formatPoolAge(coingecko.poolAgeHours)}`;

  const exitValue =
    !jupiterSimulation.exitRouteAvailable ||
    jupiterSimulation.roundTripLossBps === null
      ? 'UNROUTABLE'
      : `${jupiterSimulation.roundTripLossBps} bps`;
  const exitSubtext = `Router: ${jupiterSimulation.router ?? 'none'} · ${jupiterSimulation.exitRouteAvailable ? 'Exit route OK' : 'Sell quote fail'}`;

  const top10Value = formatBpsPercent(telemetry.top10ConcentrationBps);
  const programName =
    telemetry.tokenProgram === 'token-2022'
      ? 'Token-2022'
      : telemetry.tokenProgram === 'spl-token'
        ? 'SPL Token'
        : 'Unknown';
  const top10Subtext = `Program: ${programName}`;
  const top10SourceLabel =
    telemetry.top10ConcentrationBps !== null ? 'RPC ↗' : cgBadge;
  const top10SourceUrl =
    telemetry.top10ConcentrationBps !== null ? solscanUrl : coingecko.sourceUrl;

  const referenceLabels = getReferenceSourceLabels(xstockPeg.referenceSource);
  const referenceUrl =
    xstockPeg.referenceSourceUrl ??
    'https://api.xstocks.fi/api/v2/public/assets';

  return (
    <section aria-label="Key Telemetry Metrics" className="c-kpi-section">
      <div className="c-kpi-grid">
        <KpiCell
          label="SPOT PRICE (USD)"
          value={formatUsdPrice(coingecko.priceUsd)}
          subtext={spotSubtext}
          sourceLabel={cgBadge}
          sourceUrl={coingecko.sourceUrl}
          loading={loading}
        />
        <KpiCell
          label="POOL DEPTH"
          value={depthValue}
          subtext={depthSubtext}
          sourceLabel={cgBadge}
          sourceUrl={coingecko.sourceUrl}
          loading={loading}
        />
        <KpiCell
          label="EXIT IMPACT"
          value={exitValue}
          subtext={exitSubtext}
          sourceLabel={
            guard.dataMode === 'RECORDED_REPLAY' ? 'Jup live ↗' : 'Jup ↗'
          }
          sourceTitle="View the exit pair on Jupiter. Live quotes may differ from this simulation."
          sourceUrl={jupiterSimulation.sourceUrl}
          loading={loading}
        />
        <KpiCell
          label="TOP-10 HOLDERS"
          value={top10Value}
          subtext={top10Subtext}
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
