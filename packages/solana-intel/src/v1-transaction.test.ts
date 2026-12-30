import { MEMO_PROGRAM_ID, USDC_MINT } from '@carapace/schemas';
import {
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit';
import { describe, expect, it, vi } from 'vitest';
import { mockLiveSwapInputs } from '../../../tests/live-swap.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  CREATE_ATA_IDEMPOTENT_DISCRIMINATOR,
  deriveAssociatedTokenAddress,
} from './ata.js';
import {
  PolicyGateBlockedError,
  createSolanaGuardService,
} from './guard-service.js';
import { UnsupportedInstrumentError } from './instrument-eligibility.js';
import {
  type JupiterBuildPayload,
  fetchJupiterBuildPayload,
  parseJupiterBuildPayload,
} from './jupiter-v2.js';
import { COMPUTE_BUDGET_PROGRAM_ID } from './memo-receipt.js';
import {
  BACKED_XSTOCKS_DELEGATE,
  BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
  BACKED_XSTOCKS_MINT_AUTHORITY,
} from './rwa-registry.js';
import {
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  fetchSwapTransactionStatus,
} from './solana-rpc.js';
import {
  V1_LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
  V1_MAX_COMPUTE_UNIT_LIMIT,
  assembleV1SwapWithMemoTransaction,
  clampComputeUnitPrice,
  computeV1ComputeUnitLimit,
  computeV1PriorityFeeLamports,
  inspectCompiledV1SwapTransaction,
} from './v1-transaction.js';

const TAKER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
const BERN_MINT = 'CKfatsPMUf8SkiURsDXs7eK6GWb4Jsd6UDbs7twMCWxo';
const BLOCKHASH = '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw';
const SIG = '5'.repeat(88);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeBuildPayload(
  overrides: Partial<JupiterBuildPayload> = {},
): JupiterBuildPayload {
  return {
    inputMint: USDC_MINT,
    outputMint: JUP_MINT,
    inAmount: '100000000',
    outAmount: '550000000',
    minOutAmount: '544000000',
    priceImpactBps: 2,
    router: 'Metis',
    slot: 481739999,
    transactionVersion: 1,
    computeUnitPriceMicroLamports: 250_000n,
    computeBudgetInstructions: [
      {
        programId: COMPUTE_BUDGET_PROGRAM_ID,
        accounts: [],
        data: Buffer.from([2, 0x40, 0x0d, 0x03, 0x00]).toString('base64'),
      },
    ],
    setupInstructions: [],
    otherInstructions: [],
    swapInstruction: {
      programId: MEMO_PROGRAM_ID,
      accounts: [{ pubkey: TAKER, isSigner: true, isWritable: false }],
      data: Buffer.from('swap-ix').toString('base64'),
    },
    cleanupInstruction: null,
    tipInstruction: null,
    addressesByLookupTableAddress: {
      [JUP_MINT]: [USDC_MINT],
    },
    blockhashWithMetadata: {
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 481740500,
    },
    feeResolution: {
      protocolFeeBps: 0,
      feeAccount: null,
      reason: 'HACKATHON_FEE_ZERO',
      notice: '0 bps',
    },
    effectiveSlippageBps: 150,
    ...overrides,
  };
}

describe('v1 BigInt compute unit and priority fee math', () => {
  it('adds proactive headroom and caps the v1 compute unit limit', () => {
    expect(computeV1ComputeUnitLimit(100_000n)).toBe(200_000);
    expect(computeV1ComputeUnitLimit(100_001n)).toBe(200_001);
    expect(computeV1ComputeUnitLimit(221_849n)).toBe(321_849);
    expect(computeV1ComputeUnitLimit(400_000n)).toBe(520_000);
    expect(computeV1ComputeUnitLimit(1_200_000n)).toBe(
      V1_MAX_COMPUTE_UNIT_LIMIT,
    );
    expect(computeV1ComputeUnitLimit(null)).toBe(V1_MAX_COMPUTE_UNIT_LIMIT);
    expect(computeV1ComputeUnitLimit(0n)).toBe(V1_MAX_COMPUTE_UNIT_LIMIT);
  });

  it("honours Jupiter's SetComputeUnitLimit instruction", () => {
    const data = Buffer.alloc(5);
    data[0] = 2;
    data.writeUInt32LE(900_000, 1);
    expect(
      computeV1ComputeUnitLimit(100_000n, [
        {
          programId: COMPUTE_BUDGET_PROGRAM_ID,
          accounts: [],
          data: data.toString('base64'),
        },
      ]),
    ).toBe(900_000);
  });

  it('clamps computeUnitPrice and computes ceil priorityFeeLamports', () => {
    expect(clampComputeUnitPrice(2_500_000n, 1_000_000n)).toBe(1_000_000n);
    expect(clampComputeUnitPrice(250_000n, 1_000_000n)).toBe(250_000n);
    expect(clampComputeUnitPrice(-1n, 1_000_000n)).toBe(0n);
    expect(computeV1PriorityFeeLamports(2_500_000n, 200_000, 1_000_000n)).toBe(
      200_000n,
    );
    expect(computeV1PriorityFeeLamports(3n, 100_001, 1_000_000n)).toBe(1n);
    expect(computeV1PriorityFeeLamports(0n, 200_000, 1_000_000n)).toBe(0n);
  });
});

describe('v1 transaction assembly and round-trip inspection', () => {
  it('builds v1 without ALTs or ComputeBudget instructions, injects idempotent output ATA, and attaches Memo v2', () => {
    const payload = makeBuildPayload({
      // Even if Jupiter leaked a ComputeBudget ix inside otherInstructions, v1 strips it
      otherInstructions: [
        {
          programId: COMPUTE_BUDGET_PROGRAM_ID,
          accounts: [],
          data: Buffer.from([2, 0, 0, 0, 0]).toString('base64'),
        },
      ],
    });
    const assembled = assembleV1SwapWithMemoTransaction({
      takerPublicKey: TAKER,
      buildPayload: payload,
      memoText: 'carapace:v1|EXECUTE|0123456789abcdef|481739999',
      outputMint: JUP_MINT,
      outputTokenProgram: 'spl-token',
      config: {
        computeUnitLimit: 240_000,
        priorityFeeLamports: 60_000n,
      },
    });

    expect(assembled.memoAttached).toBe(true);
    expect(assembled.outputAtaInstructionAdded).toBe(true);
    expect(assembled.createdAtas).toHaveLength(1);
    expect(assembled.createdAtas[0]?.idempotent).toBe(true);

    const inspected = inspectCompiledV1SwapTransaction({
      unsignedTransactionBase64: assembled.unsignedTransactionBase64,
      takerPublicKey: TAKER,
      outputAtaAddress: assembled.outputAtaAddress,
    });
    expect(inspected.computeUnitLimit).toBe(240_000);
    expect(inspected.loadedAccountsDataSizeLimit).toBe(
      V1_LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
    );
    expect(inspected.priorityFeeLamports).toBe(60_000n);
    expect(inspected.hasComputeBudgetInstruction).toBe(false);
    expect(inspected.estimatedNetworkFeeLamports).toBe(65_000n);

    const decoded = getTransactionDecoder().decode(
      Uint8Array.from(
        Buffer.from(assembled.unsignedTransactionBase64, 'base64'),
      ),
    );
    const msg = getCompiledTransactionMessageDecoder().decode(
      decoded.messageBytes,
    );
    expect(msg.version).toBe(1);
    expect(msg.lifetimeToken).toBe(BLOCKHASH);
    // Ensure output ATA address is present and non-idempotent upgrade works
    const ata = deriveAssociatedTokenAddress(
      TAKER,
      JUP_MINT,
      SPL_TOKEN_PROGRAM_ID,
    ).toBase58();
    expect(msg.staticAccounts).toContain(ata);
    expect(msg.staticAccounts).toContain(ASSOCIATED_TOKEN_PROGRAM_ID);
    expect(msg.staticAccounts).not.toContain(COMPUTE_BUDGET_PROGRAM_ID);
    expect(CREATE_ATA_IDEMPOTENT_DISCRIMINATOR).toBe(1);
  });

  it('omits memo cleanly if memo pushes v1 over 4096 bytes', () => {
    const oversizedSwapIx = {
      programId: MEMO_PROGRAM_ID,
      accounts: [{ pubkey: TAKER, isSigner: true, isWritable: false }],
      // Leave enough headroom for bare swap (~3950 bytes), not for an extra memo (~4097+)
      data: Buffer.alloc(3850, 0x41).toString('base64'),
    };
    const assembled = assembleV1SwapWithMemoTransaction({
      takerPublicKey: TAKER,
      buildPayload: makeBuildPayload({ swapInstruction: oversizedSwapIx }),
      memoText: `carapace:v1|EXECUTE|${'a'.repeat(16)}|${'9'.repeat(200)}`,
      config: {
        computeUnitLimit: 200_000,
        priorityFeeLamports: 0n,
      },
    });
    expect(assembled.memoAttached).toBe(false);
    expect(assembled.memoText).toBeNull();
    expect(assembled.serializedBytes).toBeLessThanOrEqual(4096);
  });
});

describe('Jupiter /swap/v2/build v1 query and version validation', () => {
  it('sends transactionVersion=1, omits maxBytes and maxSupportedTransactionVersion, and validates response version', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        seenUrls.push(url);
        return jsonResponse({
          inAmount: '100000000',
          outAmount: '550000000',
          transactionVersion: 1,
          computeUnitPrice: '200000',
          swapInstruction: {
            programId: MEMO_PROGRAM_ID,
            accounts: [{ pubkey: TAKER, isSigner: true, isWritable: false }],
            data: Buffer.from('swap-ix').toString('base64'),
          },
          blockhashWithMetadata: {
            blockhash: BLOCKHASH,
            lastValidBlockHeight: 481740500,
          },
        });
      }),
    );

    const payload = await fetchJupiterBuildPayload({
      inputMint: USDC_MINT,
      outputMint: JUP_MINT,
      amountAtomic: '100000000',
      takerPublicKey: TAKER,
      slippageBps: 150,
      maxAllowedSlippageBps: 150,
      tier: 'CORE',
      feeConfig: { hackathonFeeZero: true },
      transactionVersion: 1,
      maxBytes: 820,
    });

    const parsedUrl = new URL(seenUrls[0] ?? '');
    expect(parsedUrl.searchParams.get('transactionVersion')).toBe('1');
    expect(parsedUrl.searchParams.has('maxBytes')).toBe(false);
    expect(parsedUrl.searchParams.has('maxSupportedTransactionVersion')).toBe(
      false,
    );
    expect(payload.transactionVersion).toBe(1);
    expect(payload.computeUnitPriceMicroLamports).toBe(200_000n);

    expect(() =>
      parseJupiterBuildPayload(
        {
          inAmount: '1',
          outAmount: '2',
          transactionVersion: 0,
          swapInstruction: payload.swapInstruction,
          blockhashWithMetadata: payload.blockhashWithMetadata,
        },
        payload.feeResolution,
        150,
        1,
      ),
    ).toThrow(/JUPITER_BUILD_VERSION_MISMATCH/);
  });
});

describe('SolanaGuardService v1 build, 2-pass sim, guard gate, and status read', () => {
  const request = {
    mint: NVDAX_MINT,
    inputMint: USDC_MINT,
    amountAtomic: '100000000',
    takerPublicKey: TAKER,
    transactionVersion: 1,
    acknowledgeCaution: true,
  } as const;
  const FINALIZED_BLOCKHASH = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
  function mockBuild({
    hashFailures = [],
    computeBudgetFailures = [],
    failSim = 0,
    failError,
    rpcErrorEnvelope = false,
    failLogs = [],
    failUnitsConsumed = 50_000,
    unavailable = false,
    diagnostics = false,
    sameConfirmedHash = false,
    rpcUrl,
  }: {
    hashFailures?: number[];
    computeBudgetFailures?: number[];
    failSim?: number;
    failError?: unknown;
    rpcErrorEnvelope?: boolean;
    failLogs?: string[];
    failUnitsConsumed?: number;
    unavailable?: boolean;
    diagnostics?: boolean;
    sameConfirmedHash?: boolean;
    rpcUrl?: string;
  } = {}) {
    const simConfigs: Array<Record<string, unknown>> = [];
    const bytes = Array.from({ length: 32 }, (_, i) => i);
    // Independent base58 vector for bytes 00..1f, including the leading zero.
    const expectedHash = '1thX6LZfHDZZKUs92febYZhYRcXddmzfzF2NvTkPNE';
    const transactions: string[] = [];
    const probes: unknown[] = [];
    const refreshes: unknown[] = [];
    function probe(params: unknown) {
      probes.push(params);
      if (probes.length === 1) throw new Error('probe unavailable');
      return jsonResponse({ result: { value: true } });
    }
    function refresh(params: unknown) {
      refreshes.push(params);
      if (unavailable)
        return jsonResponse({ error: { code: -32000, message: 'offline' } });
      const commitment = (
        params as Array<{ commitment?: string }> | undefined
      )?.[0]?.commitment;
      if (commitment === 'finalized') {
        return jsonResponse({
          result: {
            context: { slot: 481740360 },
            value: {
              blockhash: FINALIZED_BLOCKHASH,
              lastValidBlockHeight: 481740520,
            },
          },
        });
      }
      return jsonResponse({
        result: {
          context: { slot: 481740400 },
          value: {
            blockhash: sameConfirmedHash ? expectedHash : BLOCKHASH,
            lastValidBlockHeight: 481740550,
          },
        },
      });
    }
    function simulate(body: { params?: unknown[] }) {
      transactions.push(String(body.params?.[0]));
      simConfigs.push((body.params?.[1] as Record<string, unknown>) ?? {});
      if (hashFailures.includes(transactions.length))
        return jsonResponse({
          result: { value: { err: 'BlockhashNotFound', logs: [] } },
        });
      if (computeBudgetFailures.includes(transactions.length)) {
        return jsonResponse({
          result: {
            value: {
              err: { InstructionError: [2, 'ComputationalBudgetExceeded'] },
              logs: [],
              unitsConsumed: 266_219,
            },
          },
        });
      }
      if (transactions.length === failSim) {
        const value = {
          err: failError ?? { InstructionError: [0, { Custom: 6001 }] },
          logs:
            failError === undefined
              ? ['custom program error: 0x1771']
              : failLogs,
          unitsConsumed: failUnitsConsumed,
        };
        return jsonResponse(
          rpcErrorEnvelope
            ? {
                error: {
                  code: -32002,
                  message: 'Simulation failed',
                  data: value,
                },
              }
            : { result: { value } },
        );
      }
      return jsonResponse({
        result: {
          value: { err: null, unitsConsumed: 150_000, logs: [] },
        },
      });
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.jup.ag/swap/v2/build')) {
          const parsedUrl = new URL(url);
          return jsonResponse({
            inputMint: parsedUrl.searchParams.get('inputMint') ?? USDC_MINT,
            outputMint: parsedUrl.searchParams.get('outputMint') ?? NVDAX_MINT,
            inAmount: '100000000',
            outAmount: '550000000',
            otherAmountThreshold: '544000000',
            priceImpactPct: '0.0002',
            router: 'Metis',
            slot: 481739999,
            transactionVersion: 1,
            computeUnitPrice: '5000000', // above ceiling -> clamped to 1_000_000
            computeBudgetInstructions: [],
            setupInstructions: [],
            otherInstructions: [],
            swapInstruction: {
              programId: MEMO_PROGRAM_ID,
              accounts: [{ pubkey: TAKER, isSigner: true, isWritable: false }],
              data: Buffer.from('swap-ix').toString('base64'),
            },
            addressesByLookupTableAddress: {},
            blockhashWithMetadata: {
              blockhash: bytes,
              lastValidBlockHeight: 481740500,
            },
          });
        }
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            method?: string;
            params?: unknown[];
          };
          if (body.method === 'getLatestBlockhash') return refresh(body.params);
          if (body.method === 'isBlockhashValid') return probe(body.params);
          if (body.method === 'simulateTransaction') {
            return simulate(body);
          }
          if (body.method === 'getMinimumBalanceForRentExemption') {
            return jsonResponse({ result: 2_039_280 });
          }
          if (body.method === 'getMultipleAccounts') {
            return jsonResponse({
              result: { value: [{ lamports: 50_000_000 }, null] },
            });
          }
        }
        return jsonResponse({}, 404);
      }),
    );

    mockLiveSwapInputs({ customSimulation: true });
    const service = createSolanaGuardService({
      coingeckoMode: 'auto',
      ...(rpcUrl ? { solanaRpcUrl: rpcUrl } : {}),
      v1SimulationDiagnostics: diagnostics,
      maxComputeUnitPriceMicroLamports: 1_000_000n,
      now: () => Date.parse('2026-12-15T09:00:00Z'),
    });

    return {
      service,
      transactions,
      simConfigs,
      probes,
      bytes,
      expectedHash,
      refreshes,
    };
  }
  it('runs 2-pass v1 simulation, enforces policy gate, and blocks signing on forced simulation errors', async () => {
    const { service, transactions, simConfigs, probes, bytes, expectedHash } =
      mockBuild();
    // Non-stock token rejected with 422 UNSUPPORTED_INSTRUMENT before simulation
    await expect(
      service.buildSafeRouteSwap({
        mint: BERN_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER,
        transactionVersion: 1,
      }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_INSTRUMENT',
      statusCode: 422,
      reasonCode: 'UNSUPPORTED_INSTRUMENT',
    });
    await expect(
      service.buildSafeRouteSwap({
        mint: BERN_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER,
        transactionVersion: 1,
      }),
    ).rejects.toBeInstanceOf(UnsupportedInstrumentError);

    // Unacknowledged CAUTION on verified NVDAx returns 422 POLICY_GATE_BLOCKED (requiresCautionAck: true)
    await expect(
      service.buildSafeRouteSwap({
        mint: NVDAX_MINT,
        inputMint: USDC_MINT,
        amountAtomic: '100000000',
        takerPublicKey: TAKER,
        transactionVersion: 1,
        acknowledgeCaution: false,
      }),
    ).rejects.toMatchObject({
      code: 'POLICY_GATE_BLOCKED',
      statusCode: 422,
      verdict: 'CAUTION',
      requiresCautionAck: true,
    });

    const builtV1 = await service.buildSafeRouteSwap(request);
    expect(probes).toHaveLength(0);
    expect(transactions[1]).toBe(builtV1.unsignedTransactionBase64);
    for (const wire of transactions) {
      const tx = getTransactionDecoder().decode(
        Uint8Array.from(Buffer.from(wire, 'base64')),
      );
      expect(
        getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
          .lifetimeToken,
      ).toBe(expectedHash);
      // v1 starts with the version, three header bytes and a four-byte config mask.
      expect(Array.from(tx.messageBytes.slice(8, 40))).toEqual(bytes);
    }
    expect(builtV1.transactionVersion).toBe(1);
    expect(simConfigs).toHaveLength(2);
    expect(simConfigs[0]).toMatchObject({
      sigVerify: false,
      replaceRecentBlockhash: true,
    });
    expect(simConfigs[1]).toMatchObject({ sigVerify: false });
    expect(simConfigs[1]?.replaceRecentBlockhash).toBeUndefined();

    const inspected = inspectCompiledV1SwapTransaction({
      unsignedTransactionBase64: builtV1.unsignedTransactionBase64,
      takerPublicKey: TAKER,
      outputAtaAddress: null,
    });
    // 150_000 + 100_000 CU headroom; clamped price 1_000_000 => 250_000 lamports.
    expect(inspected.computeUnitLimit).toBe(250_000);
    expect(inspected.priorityFeeLamports).toBe(250_000n);
    expect(inspected.loadedAccountsDataSizeLimit).toBe(
      V1_LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
    );
  });
  it('retries replacement-specific failure with unchanged bytes despite an unavailable diagnostic probe', async () => {
    const { service, transactions, simConfigs, probes, expectedHash } =
      mockBuild({ hashFailures: [1], diagnostics: true });
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const recovered = await service.buildSafeRouteSwap(request);
      expect(transactions[0]).toBe(transactions[1]);
      expect(simConfigs[1]?.replaceRecentBlockhash).toBeUndefined();
      expect(transactions[2]).toBe(recovered.unsignedTransactionBase64);
      expect(probes).toEqual(
        Array(3).fill([expectedHash, { commitment: 'confirmed' }]),
      );
      expect(log).toHaveBeenCalledWith(
        'v1_simulation',
        expect.objectContaining({
          pass: 'initial',
          matches: true,
          valid: null,
        }),
      );
      expect(log).toHaveBeenCalledWith(
        'v1_simulation',
        expect.objectContaining({ pass: 'final', matches: true, valid: true }),
      );
    } finally {
      log.mockRestore();
    }
  });
  it('refreshes only the lifetime on final BlockhashNotFound and returns the validated retry', async () => {
    const { service, transactions, simConfigs, refreshes } = mockBuild({
      hashFailures: [2],
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(refreshes).toEqual([[{ commitment: 'confirmed' }]]);
    expect(transactions).toHaveLength(3);
    expect(result.unsignedTransactionBase64).toBe(transactions[2]);
    expect(result.lastValidBlockHeight).toBe(481740550);
    expect(result.validForSeconds).toBe(60);
    expect(simConfigs[2]).toEqual(simConfigs[1]);
    expect(simConfigs[2]?.replaceRecentBlockhash).toBeUndefined();
    const messages = transactions.map((wire) =>
      getCompiledTransactionMessageDecoder().decode(
        getTransactionDecoder().decode(
          Uint8Array.from(Buffer.from(wire, 'base64')),
        ).messageBytes,
      ),
    );
    expect(messages[2]).toEqual({ ...messages[1], lifetimeToken: BLOCKHASH });
    expect(messages[1]?.lifetimeToken).not.toBe(BLOCKHASH);
  });
  it('steps up the CU limit after compute exhaustion on a refreshed blockhash', async () => {
    const { service, transactions, simConfigs, refreshes } = mockBuild({
      hashFailures: [2],
      computeBudgetFailures: [3],
    });
    const result = await service.buildSafeRouteSwap(request);

    expect(refreshes).toEqual([[{ commitment: 'confirmed' }]]);
    expect(transactions).toHaveLength(4);
    expect(result.unsignedTransactionBase64).toBe(transactions[3]);
    expect(simConfigs[3]).toEqual(simConfigs[2]);

    const inspected = transactions.map((unsignedTransactionBase64) =>
      inspectCompiledV1SwapTransaction({
        unsignedTransactionBase64,
        takerPublicKey: TAKER,
        outputAtaAddress: null,
      }),
    );
    expect(inspected.map((tx) => tx.computeUnitLimit)).toEqual([
      V1_MAX_COMPUTE_UNIT_LIMIT,
      250_000,
      250_000,
      600_000,
    ]);
    expect(inspected[3]?.loadedAccountsDataSizeLimit).toBe(
      V1_LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
    );
    expect(inspected[3]?.priorityFeeLamports).toBe(600_000n);
  });
  it('retries ProgramFailedToComplete when Agave logs CU-meter exhaustion', async () => {
    const { service, transactions } = mockBuild({
      failSim: 2,
      failError: { InstructionError: [2, 'ProgramFailedToComplete'] },
      failLogs: [
        'Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: exceeded CUs meter at BPF instruction',
      ],
      failUnitsConsumed: 200_000,
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(result.unsignedTransactionBase64).toBe(transactions[2]);
    expect(transactions).toHaveLength(3);
    const inspected = transactions.map((unsignedTransactionBase64) =>
      inspectCompiledV1SwapTransaction({
        unsignedTransactionBase64,
        takerPublicKey: TAKER,
        outputAtaAddress: null,
      }),
    );
    expect(inspected.map((tx) => tx.computeUnitLimit)).toEqual([
      V1_MAX_COMPUTE_UNIT_LIMIT,
      250_000,
      600_000,
    ]);
    expect(inspected[2]?.priorityFeeLamports).toBe(600_000n);
  });
  it('retries ProgramFailedToComplete when unitsConsumed reaches the attempted CU limit', async () => {
    const { service, transactions } = mockBuild({
      failSim: 2,
      failError: { InstructionError: [2, 'ProgramFailedToComplete'] },
      failUnitsConsumed: 250_000,
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(result.unsignedTransactionBase64).toBe(transactions[2]);
    expect(transactions).toHaveLength(3);
    const inspected = transactions.map((unsignedTransactionBase64) =>
      inspectCompiledV1SwapTransaction({
        unsignedTransactionBase64,
        takerPublicKey: TAKER,
        outputAtaAddress: null,
      }),
    );
    expect(inspected.map((tx) => tx.computeUnitLimit)).toEqual([
      V1_MAX_COMPUTE_UNIT_LIMIT,
      250_000,
      600_000,
    ]);
    expect(inspected[2]?.priorityFeeLamports).toBe(600_000n);
  });
  it('uses error.data.unitsConsumed when the RPC reports a simulation error without logs', async () => {
    const { service, transactions } = mockBuild({
      failSim: 2,
      rpcErrorEnvelope: true,
      failError: { InstructionError: [2, 'ProgramFailedToComplete'] },
      failUnitsConsumed: 250_000,
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(transactions).toHaveLength(3);
    expect(result.unsignedTransactionBase64).toBe(transactions[2]);
    expect(result.preflight?.estimatedNetworkFeeLamports).toBe('605000');
  });
  it('does not grant a second CU retry after a blockhash refresh', async () => {
    const { service, transactions } = mockBuild({
      computeBudgetFailures: [2, 4],
      hashFailures: [3],
    });
    await expect(service.buildSafeRouteSwap(request)).rejects.toMatchObject({
      statusCode: 422,
      pass: 'final',
      blockhashRefreshAttempts: 1,
      computeBudgetExceeded: true,
    });
    expect(transactions).toHaveLength(4);
  });
  it('fails closed when final v1 simulation reports ProgramFailedToComplete', async () => {
    const { service, transactions, refreshes } = mockBuild({
      failSim: 2,
      failError: { InstructionError: [2, 'ProgramFailedToComplete'] },
    });

    await expect(service.buildSafeRouteSwap(request)).rejects.toMatchObject({
      pass: 'final',
      statusCode: 422,
      retryable: false,
      blockhashRefreshed: false,
      blockhashRefreshAttempts: 0,
    });
    expect(transactions).toHaveLength(2);
    expect(refreshes).toHaveLength(0);
  });
  it('preserves an escalated CU limit across a subsequent blockhash refresh', async () => {
    const { service, transactions, refreshes } = mockBuild({
      computeBudgetFailures: [2],
      hashFailures: [3],
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(refreshes).toEqual([[{ commitment: 'confirmed' }]]);
    expect(result.unsignedTransactionBase64).toBe(transactions[3]);
    expect(transactions).toHaveLength(4);
    const inspected = transactions.map((unsignedTransactionBase64) =>
      inspectCompiledV1SwapTransaction({
        unsignedTransactionBase64,
        takerPublicKey: TAKER,
        outputAtaAddress: null,
      }),
    );
    expect(inspected.map((tx) => tx.computeUnitLimit)).toEqual([
      V1_MAX_COMPUTE_UNIT_LIMIT,
      250_000,
      600_000,
      600_000,
    ]);
  });
  it('escalates v1 final BlockhashNotFound from confirmed to finalized and caps TTL to 45s', async () => {
    const { service, transactions, refreshes } = mockBuild({
      hashFailures: [2, 3],
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(refreshes).toEqual([
      [{ commitment: 'confirmed' }],
      [{ commitment: 'finalized' }],
    ]);
    expect(transactions).toHaveLength(4);
    expect(result.unsignedTransactionBase64).toBe(transactions[3]);
    expect(result.lastValidBlockHeight).toBe(481740520);
    expect(result.validForSeconds).toBe(45);
    const decoded = getCompiledTransactionMessageDecoder().decode(
      getTransactionDecoder().decode(
        Uint8Array.from(
          Buffer.from(result.unsignedTransactionBase64, 'base64'),
        ),
      ).messageBytes,
    );
    expect(decoded.lifetimeToken).toBe(FINALIZED_BLOCKHASH);
  });
  it('skips duplicate simulation when confirmed refresh returns the same v1 hash and escalates straight to finalized', async () => {
    const { service, transactions, refreshes } = mockBuild({
      hashFailures: [2],
      sameConfirmedHash: true,
    });
    const result = await service.buildSafeRouteSwap(request);
    expect(refreshes).toEqual([
      [{ commitment: 'confirmed' }],
      [{ commitment: 'finalized' }],
    ]);
    expect(transactions).toHaveLength(3);
    expect(result.lastValidBlockHeight).toBe(481740520);
    expect(result.validForSeconds).toBe(45);
  });
  it.each([
    {
      pass: 'initial',
      failures: [1, 2],
      attempts: 2,
      refreshCount: 0,
      refreshed: false,
    },
    {
      pass: 'final',
      failures: [2, 3, 4],
      attempts: 4,
      refreshCount: 2,
      refreshed: true,
    },
  ])(
    'returns retryable 503 on repeated $pass BlockhashNotFound and logs sanitized diagnostics',
    async ({ pass, failures, attempts, refreshCount, refreshed }) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { service, transactions, refreshes, expectedHash } = mockBuild({
          hashFailures: failures,
          rpcUrl: 'https://rpc.example.com/?api-key=super-secret-value',
        });
        await expect(service.buildSafeRouteSwap(request)).rejects.toMatchObject(
          {
            pass,
            statusCode: 503,
            retryable: true,
            retryAfterSeconds: 2,
            blockhashRefreshed: refreshed,
            blockhashRefreshAttempts: refreshCount,
            detail: 'BlockhashNotFound',
          },
        );
        expect(transactions).toHaveLength(attempts);
        expect(refreshes).toHaveLength(refreshCount);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const rawLog = String(warnSpy.mock.calls[0]?.[0] ?? '');
        expect(rawLog).not.toContain('super-secret-value');
        const logged = JSON.parse(rawLog) as Record<string, unknown>;
        expect(logged).toMatchObject({
          event: 'swap_pre_sign_simulation_failed',
          transactionVersion: 1,
          pass,
          statusCode: 503,
          rpcHost: 'rpc.example.com',
          blockhashNotFound: true,
          blockhashRefreshed: refreshed,
          blockhashRefreshAttempts: refreshCount,
          initialBlockhash: expectedHash,
          rawSimulationError: 'BlockhashNotFound',
        });
        if (refreshed) {
          expect(refreshes).toEqual([
            [{ commitment: 'confirmed' }],
            [{ commitment: 'finalized' }],
          ]);
          expect(logged.refreshedBlockhash).toBe(FINALIZED_BLOCKHASH);
          expect(logged.refreshedAttempts).toHaveLength(2);
        }
      } finally {
        warnSpy.mockRestore();
      }
    },
  );
  it('stops with 422 and refresh metadata when a refreshed v1 simulation fails with an instruction error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { service, transactions, refreshes } = mockBuild({
        hashFailures: [2],
        failSim: 3,
      });
      await expect(service.buildSafeRouteSwap(request)).rejects.toMatchObject({
        pass: 'final',
        statusCode: 422,
        retryable: false,
        blockhashRefreshed: true,
        blockhashRefreshAttempts: 1,
        reason: 'SLIPPAGE_TOLERANCE_EXCEEDED',
      });
      expect(transactions).toHaveLength(3);
      expect(refreshes).toEqual([[{ commitment: 'confirmed' }]]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
  it('rejects an unavailable blockhash refresh', async () => {
    const { service, transactions } = mockBuild({
      hashFailures: [2],
      unavailable: true,
    });
    await expect(service.buildSafeRouteSwap(request)).rejects.toThrow(
      'SOLANA_RPC_BLOCKHASH_UNAVAILABLE',
    );
    expect(transactions).toHaveLength(2);
  });
  it.each([1, 2])(
    'does not retry instruction failures on simulation %i',
    async (failSim) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { service, transactions, refreshes } = mockBuild({ failSim });
        await expect(service.buildSafeRouteSwap(request)).rejects.toMatchObject(
          {
            statusCode: 422,
            retryable: false,
            blockhashRefreshed: false,
            blockhashRefreshAttempts: 0,
          },
        );
        expect(transactions).toHaveLength(failSim);
        expect(refreshes).toHaveLength(0);
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    },
  );
  it('passes maxSupportedTransactionVersion: 1 in fetchSwapTransactionStatus', async () => {
    const seenParams: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
          params?: unknown[];
        };
        seenParams.push({ method: body.method, params: body.params });
        if (body.method === 'getSignatureStatuses') {
          return jsonResponse({
            result: {
              value: [{ slot: 99, err: null, confirmationStatus: 'finalized' }],
            },
          });
        }
        return jsonResponse({
          result: {
            slot: 99,
            blockTime: 1_760_000_000,
            version: 1,
            meta: { err: null, logMessages: [] },
          },
        });
      }),
    );

    const status = await fetchSwapTransactionStatus(SIG);
    expect(status.state).toBe('finalized');
    expect(status.transactionVersion).toBe(1);
    expect(seenParams[1]).toEqual({
      method: 'getTransaction',
      params: [
        SIG,
        {
          encoding: 'json',
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 1,
        },
      ],
    });
  });

  it('blocks unverified tampered-role NVDAx on v1 even with acknowledgeCaution: true', async () => {
    const base = mockBuild();
    const prevFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as {
            method?: string;
            params?: unknown[];
          };
          if (
            body.method === 'getAccountInfo' &&
            body.params?.[0] === NVDAX_MINT
          ) {
            return jsonResponse({
              result: {
                context: { slot: 500 },
                value: {
                  owner: TOKEN_2022_PROGRAM_ID,
                  data: {
                    program: 'spl-token-2022',
                    parsed: {
                      type: 'mint',
                      info: {
                        isInitialized: true,
                        decimals: 8,
                        supply: '100000000000',
                        mintAuthority: BACKED_XSTOCKS_MINT_AUTHORITY,
                        freezeAuthority: BACKED_XSTOCKS_FREEZE_PAUSE_AUTHORITY,
                        extensions: [
                          {
                            extension: 'permanentDelegate',
                            state: {
                              delegate:
                                'EvilDelegate1111111111111111111111111111111',
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            });
          }
        }
        return prevFetch(input, init);
      }),
    );

    const err = await base.service
      .buildSafeRouteSwap({ ...request, acknowledgeCaution: true })
      .catch((caught: unknown) => caught);
    expect(err).toBeInstanceOf(PolicyGateBlockedError);
    expect(err).toMatchObject({
      code: 'POLICY_GATE_BLOCKED',
      statusCode: 422,
      verdict: 'BLOCK_RISK',
      requiresCautionAck: false,
      reasonCodes: expect.arrayContaining(['ISSUER_AUTHORITY_MISMATCH']),
    });
    expect(BACKED_XSTOCKS_DELEGATE).not.toBe(
      'EvilDelegate1111111111111111111111111111111',
    );
    expect(base.transactions).toHaveLength(0);
  });
});
