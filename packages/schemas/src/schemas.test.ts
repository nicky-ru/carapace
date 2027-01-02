import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EquityPriceCheckReasonSchema,
  KNOWN_REASON_CODES,
  PreSignSimulationFailedSchema,
  PresetsResponseSchema,
  ReasonCodeSchema,
  ReplayManifestSchema,
  ReplaySnapshotSchema,
  RpcBroadcastRejectedSchema,
  SAFE_ROUTE_BROADCAST_MAX_BASE64_LENGTH,
  SAFE_ROUTE_TX_VALID_FOR_SECONDS,
  SafeRouteBroadcastRequestSchema,
  SafeRouteBroadcastResponseSchema,
  SafeRouteBuildRequestSchema,
  SafeRouteBuildResponseSchema,
  SafeRouteStatusResponseSchema,
  SolanaGuardRequestSchema,
  SolanaGuardResponseSchema,
  SwapFundingErrorCodeSchema,
  SwapFundingErrorSchema,
  USDC_MINT,
  WSOL_MINT,
  formatEquityPriceUncheckedMessage,
  formatMemoReceipt,
  formatSwapSigningGuidance,
  resolveSafeRouteFee,
} from './index.js';

describe('@carapace/schemas', () => {
  it('validates SolanaGuardRequest defaults and rejects invalid mints or atomic amounts', () => {
    const parsed = SolanaGuardRequestSchema.parse({
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    });
    expect(parsed).toEqual({
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      maxSlippageBps: 150,
      mode: 'live',
      explain: false,
    });

    expect(() =>
      SolanaGuardRequestSchema.parse({
        mint: 'not-a-solana-mint',
      }),
    ).toThrow();
    expect(() =>
      SolanaGuardRequestSchema.parse({
        mint: WSOL_MINT,
        amountAtomic: '0',
      }),
    ).toThrow();
    expect(() =>
      SolanaGuardRequestSchema.parse({
        mint: WSOL_MINT,
        amountAtomic: '1.5',
      }),
    ).toThrow();
  });

  it('validates full SolanaGuardResponse shape and rejects opaque numeric reason codes', () => {
    const validResponse = {
      schemaVersion: '2.0.0',
      chain: 'solana',
      mint: 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo',
      symbol: 'BERN',
      dataMode: 'RECORDED_REPLAY',
      recordedAt: '2026-12-15T08:10:00Z',
      evaluatedAt: '2026-12-15T08:11:00Z',
      auditHash: 'a'.repeat(64),
      verdict: 'BLOCK_RISK',
      riskScore: 94,
      reasonCodes: ['TOKEN2022_TRANSFER_FEE_PRESENT', 'NO_EXIT_ROUTE'],
      flags: [
        {
          code: 'TOKEN2022_TRANSFER_FEE_PRESENT',
          severity: 'HIGH',
          category: 'TOKEN_2022',
          message: 'Active Token-2022 transfer fee extension detected.',
          sourceUrl:
            'https://solscan.io/token/CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo',
          observedValue: '269 bps',
        },
      ],
      telemetry: {
        tokenProgram: 'token-2022',
        decimals: 5,
        supplyAtomic: '94287125970971',
        mintAuthorityActive: false,
        freezeAuthorityActive: false,
        token2022Extensions: [
          {
            type: 'transferFeeConfig',
            risk: 'HIGH',
            details: { transferFeeBasisPoints: 269 },
          },
        ],
        top10ConcentrationBps: 4200,
        market: {
          priceUsd: '0.0065',
          liquidityUsd: '14210',
          volume24hUsd: '5400',
          fdvUsd: '612866',
          gtScore: 42,
          gtVerified: false,
          poolAgeHours: 720,
          attribution: 'On-chain data provided by GeckoTerminal',
          sourceUrl:
            'https://www.geckoterminal.com/solana/tokens/CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo',
        },
        jupiterSimulation: {
          inputMint: USDC_MINT,
          inputAmountAtomic: '100000000',
          entryOutAmountAtomic: '15183603174',
          exitOutAmountAtomic: null,
          roundTripLossBps: null,
          router: 'Deriverse',
          exitRouteAvailable: false,
          sourceUrl: 'https://api.jup.ag/swap/v2/order',
        },
        xstockPeg: {
          isXStock: false,
          underlyingTicker: null,
          referenceStatus: 'NOT_APPLICABLE',
          dexPriceUsd: null,
          referencePriceUsd: null,
          spreadBps: null,
          spreadLabel: null,
          referencePublishedAt: null,
          referenceSourceUrl: null,
        },
      },
      narrative: {
        status: 'SHORT_CIRCUITED',
        summary: 'Deterministic block: Token-2022 transfer fee and exit risk.',
        invalidationTriggers: ['Remove mutable transfer fee authority'],
        citations: [
          {
            claim: '269 bps transfer fee observed',
            sourceUrl:
              'https://solscan.io/token/CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo',
          },
        ],
        droppedMalformedCards: 0,
        metadataQuarantined: true,
        llmTelemetry: {
          model: null,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
        },
      },
      safeRoute: {
        allowed: false,
        requiresCautionAck: false,
        protocolFeeBps: 0,
        protocolFeeNotice:
          'Protocol Safe-Route Fee: 0 bps (Fee waived — Mainnet target: 10 bps blue-chip/xStocks, 15 bps long-tail)',
        buildEndpoint: '/api/v1/swap/build',
      },
    };

    const parsed = SolanaGuardResponseSchema.parse(validResponse);
    expect(parsed.verdict).toBe('BLOCK_RISK');
    expect(parsed.telemetry.jupiterSimulation.spotDivergenceBps).toBeNull();
    expect(parsed.telemetry.jupiterSimulation.inputMintSymbol).toBeNull();
    expect(parsed.telemetry.jupiterSimulation.inputMintDecimals).toBeNull();
    expect(parsed.telemetry.jupiterSimulation.inputMintDefaulted).toBe(false);
    expect(parsed.telemetry.xstockPeg.scaledUiMultiplier).toBeNull();
    expect(parsed.telemetry.xstockPeg.referenceSource).toBeNull();
    expect(parsed.telemetry.xstockPeg.marketSession).toBeNull();
    expect(parsed.telemetry.xstockPeg.xstockTradingOpen).toBeNull();
    expect(parsed.telemetry.xstockPeg.referenceAgeSeconds).toBeNull();

    const populated = SolanaGuardResponseSchema.parse({
      ...validResponse,
      telemetry: {
        ...validResponse.telemetry,
        jupiterSimulation: {
          ...validResponse.telemetry.jupiterSimulation,
          inputMintSymbol: 'USDC',
          inputMintDecimals: 6,
          inputMintDefaulted: true,
          spotDivergenceBps: 42,
        },
        xstockPeg: {
          ...validResponse.telemetry.xstockPeg,
          isXStock: true,
          underlyingTicker: 'TSLA',
          referenceStatus: 'FRESH',
          referenceSource: 'DIA_LUMINA',
          marketSession: 'EXTENDED',
          xstockTradingOpen: true,
          referenceAgeSeconds: 0,
          scaledUiMultiplier: '1.00282',
        },
      },
    });
    expect(populated.telemetry.jupiterSimulation.inputMintSymbol).toBe('USDC');
    expect(populated.telemetry.jupiterSimulation.inputMintDecimals).toBe(6);
    expect(populated.telemetry.jupiterSimulation.inputMintDefaulted).toBe(true);
    expect(populated.telemetry.jupiterSimulation.spotDivergenceBps).toBe(42);
    expect(populated.telemetry.xstockPeg.referenceStatus).toBe('FRESH');
    expect(populated.telemetry.xstockPeg.referenceSource).toBe('DIA_LUMINA');
    expect(populated.telemetry.xstockPeg.marketSession).toBe('EXTENDED');
    expect(populated.telemetry.xstockPeg.xstockTradingOpen).toBe(true);
    expect(populated.telemetry.xstockPeg.referenceAgeSeconds).toBe(0);
    expect(populated.telemetry.xstockPeg.scaledUiMultiplier).toBe('1.00282');

    const issuerUnverified = SolanaGuardResponseSchema.parse({
      ...validResponse,
      telemetry: {
        ...validResponse.telemetry,
        xstockPeg: {
          ...validResponse.telemetry.xstockPeg,
          isXStock: true,
          underlyingTicker: 'NVDA',
          referenceStatus: 'UNVERIFIED_AGE',
          referenceSource: 'XSTOCKS_ISSUER',
          referenceAgeSeconds: null,
        },
      },
    });
    expect(issuerUnverified.telemetry.xstockPeg.referenceStatus).toBe(
      'UNVERIFIED_AGE',
    );
    expect(issuerUnverified.telemetry.xstockPeg.referenceSource).toBe(
      'XSTOCKS_ISSUER',
    );

    expect(
      SolanaGuardResponseSchema.parse({
        ...validResponse,
        telemetry: {
          ...validResponse.telemetry,
          xstockPeg: {
            ...validResponse.telemetry.xstockPeg,
            referenceStatus: 'STALE',
          },
        },
      }).telemetry.xstockPeg.referenceStatus,
    ).toBe('STALE');

    expect(() =>
      SolanaGuardResponseSchema.parse({
        ...validResponse,
        telemetry: {
          ...validResponse.telemetry,
          xstockPeg: {
            ...validResponse.telemetry.xstockPeg,
            referenceStatus: 'STALE_OFF_HOURS',
          },
        },
      }),
    ).toThrow();

    expect(KNOWN_REASON_CODES).toContain('NOT_A_TOKEN_MINT');
    expect(KNOWN_REASON_CODES).toContain('EQUITY_OFF_HOURS');
    expect(KNOWN_REASON_CODES).toContain('EQUITY_MARKET_CLOSED');
    expect(KNOWN_REASON_CODES).toContain('ISSUER_QUOTE_UNVERIFIED_AGE');
    for (const code of KNOWN_REASON_CODES) {
      expect(ReasonCodeSchema.parse(code)).toBe(code);
    }

    expect(() =>
      SolanaGuardResponseSchema.parse({
        ...validResponse,
        reasonCodes: ['403'],
      }),
    ).toThrow();
  });

  it('resolves safe-route fees with zero-fee override and initialized ATA guard and formats Memo v2 receipts', () => {
    const feeAta = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

    expect(
      resolveSafeRouteFee('CORE', {
        hackathonFeeZero: true,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: feeAta,
        feeAccountInitialized: true,
      }),
    ).toMatchObject({
      protocolFeeBps: 0,
      feeAccount: null,
      reason: 'HACKATHON_FEE_ZERO',
    });

    expect(
      resolveSafeRouteFee('LONGTAIL', {
        hackathonFeeZero: false,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: feeAta,
        feeAccountInitialized: false,
      }),
    ).toMatchObject({
      protocolFeeBps: 0,
      feeAccount: null,
      reason: 'FEE_ATA_UNINITIALIZED',
    });

    expect(
      resolveSafeRouteFee('CORE', {
        hackathonFeeZero: false,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: feeAta,
        feeAccountInitialized: true,
      }),
    ).toMatchObject({
      protocolFeeBps: 10,
      feeAccount: feeAta,
      reason: 'TIER_CORE',
    });

    expect(
      resolveSafeRouteFee('LONGTAIL', {
        hackathonFeeZero: false,
        coreFeeBps: 10,
        longtailFeeBps: 15,
        feeAccount: feeAta,
        feeAccountInitialized: true,
      }),
    ).toMatchObject({
      protocolFeeBps: 15,
      feeAccount: feeAta,
      reason: 'TIER_LONGTAIL',
    });

    const memo = formatMemoReceipt(
      'EXECUTE',
      'ABCDEF0123456789'.repeat(4),
      481736150,
    );
    expect(memo).toBe('carapace:v1|EXECUTE|abcdef0123456789|481736150');
    expect(Buffer.byteLength(memo, 'utf8')).toBeLessThanOrEqual(80);
  });

  it('validates swap build and preset schemas cleanly', () => {
    expect(() =>
      SafeRouteBuildRequestSchema.parse({
        mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
        amountAtomic: '100000000',
        takerPublicKey: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      }),
    ).toThrow();

    const req = SafeRouteBuildRequestSchema.parse({
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      inputMint: USDC_MINT,
      amountAtomic: '100000000',
      takerPublicKey: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    });
    expect(req.inputMint).toBe(USDC_MINT);
    expect(req.includeMemoReceipt).toBe(true);
    expect(req.requireFreshReference).toBe(false);
    expect(() =>
      SafeRouteBuildRequestSchema.parse({
        ...req,
        requireFreshReference: 'true',
      }),
    ).toThrow();
    expect(req.mode).toBe('swap_with_memo');
    expect(req.transactionVersion).toBe(0);
    expect(
      SafeRouteBuildRequestSchema.parse({ ...req, transactionVersion: 1 })
        .transactionVersion,
    ).toBe(1);
    expect(() =>
      SafeRouteBuildRequestSchema.parse({ ...req, transactionVersion: 2 }),
    ).toThrow();
    expect(() =>
      SafeRouteBuildRequestSchema.parse({ ...req, transactionVersion: '1' }),
    ).toThrow();

    const res = SafeRouteBuildResponseSchema.parse({
      unsignedTransactionBase64: 'AQAAAAAAAA==',
      transactionVersion: 0,
      lastValidBlockHeight: 481736200,
      auditHash: 'b'.repeat(64),
      memoText: 'carapace:v1|EXECUTE|bbbbbbbbbbbbbbbb|481736150',
      protocolFeeBps: 0,
      feeAccountUsed: null,
      inputMint: USDC_MINT,
      inputMintSymbol: 'USDC',
      inputMintDecimals: 6,
      inputMintDefaulted: false,
      simulationSummary: {
        inAmountAtomic: '100000000',
        outAmountAtomic: '550866608',
        minOutAmountAtomic: '542603609',
        priceImpactBps: 1,
        router: 'Metis',
      },
      expiresAt: '2026-12-15T08:15:00Z',
      validForSeconds: SAFE_ROUTE_TX_VALID_FOR_SECONDS,
      signingGuidance: formatSwapSigningGuidance(
        SAFE_ROUTE_TX_VALID_FOR_SECONDS,
      ),
      preflight: {
        outputAtaAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
        outputAtaExists: false,
        outputAtaInstructionAdded: true,
        outputTokenProgram: 'spl-token',
        walletSolLamports: '10000000',
        estimatedAtaRentLamports: '2039280',
        estimatedNetworkFeeLamports: '55000',
        minimumRequiredLamports: '2985160',
        hasSufficientSol: true,
        inputAtaAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        walletInputBalanceAtomic: '250000000',
        requiredInputAmountAtomic: '100000000',
        hasSufficientInputBalance: true,
      },
    });
    expect(res.transactionVersion).toBe(0);
    expect(res.protocolFeeBps).toBe(0);
    expect(res.inputMint).toBe(USDC_MINT);
    expect(res.inputMintSymbol).toBe('USDC');
    expect(res.inputMintDecimals).toBe(6);
    expect(res.inputMintDefaulted).toBe(false);
    expect(res.validForSeconds).toBe(60);
    expect(res.signingGuidance).toContain('~60s');
    expect(res.signingGuidance).toContain('POST /api/v1/swap/build');
    expect(res.preflight?.outputAtaInstructionAdded).toBe(true);
    expect(res.preflight?.hasSufficientSol).toBe(true);
    expect(res.preflight?.hasSufficientInputBalance).toBe(true);
    expect(res.preflight?.walletInputBalanceAtomic).toBe('250000000');
    expect(res.preflight?.requiredInputAmountAtomic).toBe('100000000');

    const { preflight: _omitPreflight, ...memoOnlyBase } = res;
    const checkedRes = SafeRouteBuildResponseSchema.parse({
      ...res,
      equityPriceChecked: true,
      simulationSummary: {
        ...res.simulationSummary,
        effectiveSlippageBps: 70,
      },
    });
    expect(checkedRes.equityPriceChecked).toBe(true);
    expect(checkedRes.simulationSummary.effectiveSlippageBps).toBe(70);
    expect(() =>
      SafeRouteBuildResponseSchema.parse({
        ...checkedRes,
        equityPriceCheckReason: 'EQUITY_MARKET_CLOSED',
      }),
    ).toThrow();
    expect(() =>
      SafeRouteBuildResponseSchema.parse({
        ...checkedRes,
        equityPriceCheckMessage: 'should fail',
      }),
    ).toThrow();

    for (const reason of EquityPriceCheckReasonSchema.options) {
      const message = formatEquityPriceUncheckedMessage(reason, 150);
      expect(message).toContain(
        'Swap fill was not checked against a fresh equity reference',
      );
      expect(message).toContain('150 bps');
      expect(message).toContain('70 bps fresh-price cap inactive');
      const uncheckedRes = SafeRouteBuildResponseSchema.parse({
        ...res,
        equityPriceChecked: false,
        equityPriceCheckReason: reason,
        equityPriceCheckMessage: message,
        simulationSummary: {
          ...res.simulationSummary,
          effectiveSlippageBps: 150,
        },
      });
      expect(uncheckedRes.equityPriceChecked).toBe(false);
      expect(uncheckedRes.equityPriceCheckReason).toBe(reason);
      expect(uncheckedRes.equityPriceCheckMessage).toBe(message);
    }

    expect(() =>
      SafeRouteBuildResponseSchema.parse({
        ...res,
        equityPriceChecked: false,
        equityPriceCheckReason: 'EQUITY_MARKET_CLOSED',
      }),
    ).toThrow();
    expect(() =>
      SafeRouteBuildResponseSchema.parse({
        ...res,
        equityPriceChecked: false,
        equityPriceCheckMessage: 'missing reason',
      }),
    ).toThrow();

    const memoOnlyRes = SafeRouteBuildResponseSchema.parse(memoOnlyBase);
    expect(memoOnlyRes.equityPriceChecked).toBeUndefined();
    expect(memoOnlyRes.equityPriceCheckReason).toBeUndefined();
    expect(memoOnlyRes.equityPriceCheckMessage).toBeUndefined();
    expect(memoOnlyRes.simulationSummary.effectiveSlippageBps).toBeUndefined();
    expect(() =>
      SafeRouteBuildResponseSchema.parse({
        ...memoOnlyBase,
        equityPriceCheckReason: 'EQUITY_MARKET_CLOSED',
      }),
    ).toThrow();
    expect(() =>
      SafeRouteBuildResponseSchema.parse({
        ...memoOnlyBase,
        equityPriceCheckMessage: 'unexpected message',
      }),
    ).toThrow();

    const signature = '5'.repeat(88);
    const broadcastReq = SafeRouteBroadcastRequestSchema.parse({
      signedTransactionBase64: 'A'.repeat(
        SAFE_ROUTE_BROADCAST_MAX_BASE64_LENGTH,
      ),
    });
    expect(broadcastReq.skipPreflight).toBe(false);
    expect(broadcastReq.maxRetries).toBe(2);
    expect(SAFE_ROUTE_BROADCAST_MAX_BASE64_LENGTH).toBe(5464);
    expect(() =>
      SafeRouteBroadcastRequestSchema.parse({
        signedTransactionBase64: 'A'.repeat(
          SAFE_ROUTE_BROADCAST_MAX_BASE64_LENGTH + 4,
        ),
      }),
    ).toThrow();
    expect(() =>
      SafeRouteBroadcastRequestSchema.parse({
        signedTransactionBase64: `${'!'.repeat(64)}`,
      }),
    ).toThrow();
    expect(() =>
      SafeRouteBroadcastRequestSchema.parse({
        signedTransactionBase64: 'A'.repeat(64),
        payer: 'user',
      }),
    ).toThrow();

    const broadcastRes = SafeRouteBroadcastResponseSchema.parse({
      signature,
      explorerUrl: `https://solscan.io/tx/${signature}`,
    });
    expect(broadcastRes.explorerUrl).toBe(`https://solscan.io/tx/${signature}`);
    expect(() =>
      SafeRouteBroadcastResponseSchema.parse({
        signature,
        explorerUrl: 'https://example.com/tx/nope',
      }),
    ).toThrow();

    const simFailed = PreSignSimulationFailedSchema.parse({
      error: 'PRE_SIGN_SIMULATION_FAILED',
      message: 'Pre-sign simulation failed.',
      verdict: 'EXECUTE',
      auditHash: 'c'.repeat(64),
      transactionVersion: 1,
      reason: 'INSUFFICIENT_FUNDS',
      detail: 'Simulation failed: InsufficientFunds',
      blockhashRefreshed: true,
      blockhashRefreshAttempts: 2,
      retryable: true,
      retryAfterSeconds: 2,
    });
    expect(simFailed.transactionVersion).toBe(1);
    expect(simFailed.blockhashRefreshed).toBe(true);
    expect(simFailed.blockhashRefreshAttempts).toBe(2);
    expect(simFailed.retryable).toBe(true);
    expect(simFailed.retryAfterSeconds).toBe(2);
    expect(() =>
      PreSignSimulationFailedSchema.parse({
        ...simFailed,
        rpcHost: 'should-be-rejected',
      }),
    ).toThrow();

    const fundingCodes = SwapFundingErrorCodeSchema.options;
    expect(fundingCodes).toEqual([
      'INSUFFICIENT_USDC_BALANCE',
      'INSUFFICIENT_INPUT_BALANCE',
      'INSUFFICIENT_SOL',
      'INPUT_ACCOUNT_FROZEN',
      'BALANCE_UNAVAILABLE',
    ]);
    const basePreflight = {
      outputAtaAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
      outputAtaExists: false,
      outputAtaInstructionAdded: true,
      outputTokenProgram: 'token-2022' as const,
      walletSolLamports: '50000000',
      estimatedAtaRentLamports: '2039280',
      estimatedNetworkFeeLamports: '5000',
      minimumRequiredLamports: '2935160',
      hasSufficientSol: true,
      inputAtaAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      walletInputBalanceAtomic: '999322',
      requiredInputAmountAtomic: '5000000',
      hasSufficientInputBalance: false,
    };
    for (const code of fundingCodes) {
      const isUnavailable = code === 'BALANCE_UNAVAILABLE';
      const parsedFunding = SwapFundingErrorSchema.parse({
        error: code,
        message: 'Funding gate rejected swap.',
        verdict: 'EXECUTE',
        auditHash: 'd'.repeat(64),
        inputMint: USDC_MINT,
        inputMintSymbol: 'USDC',
        inputMintDecimals: 6,
        walletInputBalanceAtomic: isUnavailable ? null : '999322',
        requiredInputAmountAtomic: '5000000',
        walletSolLamports: isUnavailable ? null : '50000000',
        minimumRequiredLamports: '2935160',
        preflight: {
          ...basePreflight,
          walletSolLamports: isUnavailable ? null : '50000000',
          hasSufficientSol: isUnavailable ? null : code !== 'INSUFFICIENT_SOL',
          walletInputBalanceAtomic: isUnavailable ? null : '999322',
          hasSufficientInputBalance: isUnavailable ? null : false,
        },
      });
      expect(parsedFunding.error).toBe(code);
    }
    expect(() =>
      SwapFundingErrorSchema.parse({
        error: 'INSUFFICIENT_USDC_BALANCE',
        message: 'Short balance.',
        verdict: 'EXECUTE',
        auditHash: 'd'.repeat(64),
        inputMint: USDC_MINT,
        inputMintSymbol: 'USDC',
        inputMintDecimals: 6,
        walletInputBalanceAtomic: '0',
        requiredInputAmountAtomic: '5000000',
        walletSolLamports: '50000000',
        minimumRequiredLamports: '2935160',
        preflight: basePreflight,
        unsignedTransactionBase64: 'should-not-exist',
      }),
    ).toThrow();

    const statusOk = SafeRouteStatusResponseSchema.parse({
      signature,
      state: 'confirmed',
      confirmationStatus: 'confirmed',
      slot: 481740000,
      transactionVersion: 1,
      err: null,
      reason: null,
      explorerUrl: `https://solscan.io/tx/${signature}`,
    });
    expect(statusOk.transactionVersion).toBe(1);
    expect(() =>
      SafeRouteStatusResponseSchema.parse({
        ...statusOk,
        explorerUrl: 'https://example.com/tx/nope',
      }),
    ).toThrow();

    const rejected = RpcBroadcastRejectedSchema.parse({
      code: 'RPC_BROADCAST_REJECTED',
      message:
        'Your wallet has no token account for this token yet. Receive a small amount of it, or make a tiny swap into it in your wallet or on jup.ag (about 0.002 SOL refundable rent), then retry.',
      reason: 'TOKEN_ACCOUNT_NOT_INITIALIZED',
      detail: 'HTTP 200 code -32002: custom program error: 0x1789',
    });
    expect(rejected.reason).toBe('TOKEN_ACCOUNT_NOT_INITIALIZED');
    const rentRejected = RpcBroadcastRejectedSchema.parse({
      code: 'RPC_BROADCAST_REJECTED',
      message:
        'Not enough SOL to set up a first-time token slot in your wallet (~0.00204 SOL one-time refundable Solana network reserve, not a Carapace fee) plus network fees.',
      reason: 'INSUFFICIENT_SOL_FOR_RENT',
      detail: 'HTTP 200 code -32002: InsufficientFundsForRent',
    });
    expect(rentRejected.reason).toBe('INSUFFICIENT_SOL_FOR_RENT');
    expect(
      RpcBroadcastRejectedSchema.parse({
        code: 'RPC_BROADCAST_REJECTED',
        message: 'HTTP 403 code 403: Access forbidden',
      }).reason,
    ).toBeUndefined();
    expect(() =>
      RpcBroadcastRejectedSchema.parse({
        code: 'RPC_BROADCAST_REJECTED',
        message: 'rejected',
        reason: 'UNKNOWN_REASON',
      }),
    ).toThrow();

    const presets = PresetsResponseSchema.parse({
      schemaVersion: '2.0.0',
      dataMode: 'RECORDED_REPLAY',
      attribution: 'On-chain data provided by GeckoTerminal',
      presets: [
        {
          id: 'jup-usdc-safe',
          label: 'Safe Blue-Chip (JUP)',
          category: 'SAFE',
          mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
          symbol: 'JUP',
          replayFixtureId: 'jup-usdc-safe',
        },
      ],
    });
    expect(presets.presets).toHaveLength(1);
  });

  it('verifies fixtures/replay/manifest.json schema and SHA-256 checksums for every replay snapshot', () => {
    const manifestUrl = new URL(
      '../../../fixtures/replay/manifest.json',
      import.meta.url,
    );
    const manifestRaw = readFileSync(manifestUrl, 'utf8');
    const manifest = ReplayManifestSchema.parse(JSON.parse(manifestRaw));

    expect(manifest.fixtures.length).toBeGreaterThanOrEqual(4);

    for (const entry of manifest.fixtures) {
      const fixtureUrl = new URL(
        `../../../fixtures/replay/${entry.file}`,
        import.meta.url,
      );
      const fixtureBytes = readFileSync(fixtureUrl);
      const digest = createHash('sha256').update(fixtureBytes).digest('hex');
      expect(digest).toBe(entry.sha256);

      const snapshot = ReplaySnapshotSchema.parse(
        JSON.parse(fixtureBytes.toString('utf8')),
      );
      expect(snapshot.fixtureId).toBe(entry.fixtureId);
      expect(snapshot.mint).toBe(entry.mint);
      expect(snapshot.category).toBe(entry.category);
    }
  });
});
