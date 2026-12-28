import { MEMO_PROGRAM_ID } from '@carapace/schemas';
import {
  AccountRole,
  type Instruction,
  V1_TRANSACTION_SIZE_LIMIT,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  decompileTransactionConfig,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { BASE_SIGNATURE_FEE_LAMPORTS, type TokenProgramLabel } from './ata.js';
import type { JupiterBuildPayload, JupiterInstruction } from './jupiter-v2.js';
import {
  type AssembledUnsignedTransaction,
  COMPUTE_BUDGET_PROGRAM_ID,
  type CompiledTxAtaCreation,
  type InspectedSwapTransaction,
  normalizeJupiterBlockhash,
  parseAtaCreationFromAccounts,
  parseCloseAccountFromAccounts,
  prepareSwapRawInstructions,
} from './memo-receipt.js';

export const V1_MAX_COMPUTE_UNIT_LIMIT = 1_400_000;
export const V1_LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 64 * 1024 * 1024;
export const DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS = 1_000_000n;
export const SOLANA_V1_MAX_TRANSACTION_BYTES = V1_TRANSACTION_SIZE_LIMIT;

const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;
const MAX_CU_LIMIT_BIGINT = BigInt(V1_MAX_COMPUTE_UNIT_LIMIT);
const textEncoder = new TextEncoder();

export interface V1TransactionConfigParams {
  readonly computeUnitLimit: number;
  readonly priorityFeeLamports: bigint;
}

export interface InspectedV1SwapTransaction extends InspectedSwapTransaction {
  readonly computeUnitLimit: number;
  readonly loadedAccountsDataSizeLimit: number;
  readonly priorityFeeLamports: bigint;
  readonly hasComputeBudgetInstruction: boolean;
}

/**
 * Read Jupiter's SetComputeUnitLimit instruction, if it supplied one.
 */
function readJupiterComputeUnitLimit(
  instructions: readonly JupiterInstruction[],
): bigint {
  let requestedLimit = 0n;
  for (const instruction of instructions) {
    if (instruction.programId !== COMPUTE_BUDGET_PROGRAM_ID) {
      continue;
    }
    const data = Buffer.from(instruction.data, 'base64');
    if (data.length < 5 || data[0] !== 2) {
      continue;
    }
    const candidateLimit = BigInt(data.readUInt32LE(1));
    if (candidateLimit > requestedLimit) {
      requestedLimit = candidateLimit;
    }
  }
  return requestedLimit;
}

/**
 * Exact BigInt v1 CU sizing:
 * max(ceil(unitsConsumed * 1.3), unitsConsumed + 100,000, Jupiter's requested CU limit),
 * capped at 1,400,000. The sizing simulation already includes the same memo
 * and injected output ATA instructions used by the final transaction, so their
 * execution costs are measured rather than added a second time.
 * Falls back to 1,400,000 when unitsConsumed is missing or non-positive.
 */
export function computeV1ComputeUnitLimit(
  unitsConsumed: bigint | null,
  computeBudgetInstructions: readonly JupiterInstruction[] = [],
): number {
  if (unitsConsumed === null || unitsConsumed <= 0n) {
    return V1_MAX_COMPUTE_UNIT_LIMIT;
  }
  const ratioBuffered = (unitsConsumed * 13n + 9n) / 10n;
  const absoluteBuffered = unitsConsumed + 100_000n;
  const requestedLimit = readJupiterComputeUnitLimit(computeBudgetInstructions);
  const buffered = [ratioBuffered, absoluteBuffered, requestedLimit].reduce(
    (maximum, value) => (value > maximum ? value : maximum),
    0n,
  );
  const capped =
    buffered > MAX_CU_LIMIT_BIGINT ? MAX_CU_LIMIT_BIGINT : buffered;
  return Number(capped);
}

/**
 * Clamps a raw micro-lamports-per-CU price to Carapace's configured ceiling.
 */
export function clampComputeUnitPrice(
  rawMicroLamports: bigint,
  ceilingMicroLamports: bigint = DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
): bigint {
  if (rawMicroLamports <= 0n || ceilingMicroLamports <= 0n) {
    return 0n;
  }
  return rawMicroLamports > ceilingMicroLamports
    ? ceilingMicroLamports
    : rawMicroLamports;
}

/**
 * Computes total v1 priorityFeeLamports using exact BigInt math:
 * ceil(clampedComputeUnitPrice * computeUnitLimit / 1_000_000).
 */
export function computeV1PriorityFeeLamports(
  rawMicroLamports: bigint,
  computeUnitLimit: number,
  ceilingMicroLamports: bigint = DEFAULT_MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
): bigint {
  const clampedPrice = clampComputeUnitPrice(
    rawMicroLamports,
    ceilingMicroLamports,
  );
  if (clampedPrice === 0n || computeUnitLimit <= 0) {
    return 0n;
  }
  const safeLimit = BigInt(Math.trunc(computeUnitLimit));
  return (
    (clampedPrice * safeLimit + (MICRO_LAMPORTS_PER_LAMPORT - 1n)) /
    MICRO_LAMPORTS_PER_LAMPORT
  );
}

function toAccountRole(isSigner: boolean, isWritable: boolean): AccountRole {
  if (isSigner && isWritable) return AccountRole.WRITABLE_SIGNER;
  if (isSigner) return AccountRole.READONLY_SIGNER;
  if (isWritable) return AccountRole.WRITABLE;
  return AccountRole.READONLY;
}

function toKitInstruction(ix: JupiterInstruction): Instruction {
  return {
    programAddress: address(ix.programId),
    accounts: ix.accounts.map((acc) => ({
      address: address(acc.pubkey),
      role: toAccountRole(acc.isSigner, acc.isWritable),
    })),
    data: Uint8Array.from(Buffer.from(ix.data, 'base64')),
  };
}

function buildKitMemoInstruction(
  memoText: string,
  signerPubkey: string,
): Instruction {
  return {
    programAddress: address(MEMO_PROGRAM_ID),
    accounts: [
      {
        address: address(signerPubkey),
        role: AccountRole.READONLY_SIGNER,
      },
    ],
    data: textEncoder.encode(memoText),
  };
}

function compileV1Base64(params: {
  readonly payer: string;
  readonly recentBlockhash: string;
  readonly lastValidBlockHeight: number;
  readonly instructions: readonly Instruction[];
  readonly computeUnitLimit: number;
  readonly priorityFeeLamports: bigint;
}): { readonly base64: string; readonly byteLength: number } {
  const safeCuLimit = Math.min(
    Math.max(1, Math.trunc(params.computeUnitLimit)),
    V1_MAX_COMPUTE_UNIT_LIMIT,
  );
  const compiled = pipe(
    createTransactionMessage({ version: 1 }),
    (tx) => setTransactionMessageFeePayer(address(params.payer), tx),
    (tx) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(params.recentBlockhash),
          lastValidBlockHeight: BigInt(params.lastValidBlockHeight),
        },
        tx,
      ),
    (tx) => appendTransactionMessageInstructions(params.instructions, tx),
    (tx) =>
      setTransactionMessageConfig(
        {
          computeUnitLimit: safeCuLimit,
          loadedAccountsDataSizeLimit: V1_LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
          priorityFeeLamports: params.priorityFeeLamports,
        },
        tx,
      ),
    compileTransaction,
  );
  const encodedBytes = getTransactionEncoder().encode(compiled);
  return {
    base64: getBase64EncodedWireTransaction(compiled),
    byteLength: encodedBytes.byteLength,
  };
}

export function readV1LifetimeToken(base64: string) {
  const tx = getTransactionDecoder().decode(
    Uint8Array.from(Buffer.from(base64, 'base64')),
  );
  return getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
    .lifetimeToken;
}

export function inspectCompiledV1SwapTransaction(params: {
  readonly unsignedTransactionBase64: string;
  readonly takerPublicKey: string;
  readonly outputAtaAddress: string | null;
}): InspectedV1SwapTransaction {
  const txBytes = Uint8Array.from(
    Buffer.from(params.unsignedTransactionBase64, 'base64'),
  );
  const decodedTx = getTransactionDecoder().decode(txBytes);
  const compiledMessage = getCompiledTransactionMessageDecoder().decode(
    decodedTx.messageBytes,
  );
  if (compiledMessage.version !== 1) {
    throw new Error(
      `EXPECTED_V1_TRANSACTION_MESSAGE: got ${String(compiledMessage.version)}`,
    );
  }

  const config = decompileTransactionConfig(
    compiledMessage.configMask,
    compiledMessage.configValues,
  );
  const createdAtaMap = new Map<string, CompiledTxAtaCreation>();
  const closedAccountSet = new Set<string>();
  let hasComputeBudgetInstruction = false;

  for (let i = 0; i < compiledMessage.instructionHeaders.length; i += 1) {
    const header = compiledMessage.instructionHeaders[i];
    const payload = compiledMessage.instructionPayloads[i];
    if (!header || !payload) {
      continue;
    }
    const programId =
      compiledMessage.staticAccounts[header.programAccountIndex];
    if (!programId) {
      continue;
    }
    if (programId === COMPUTE_BUDGET_PROGRAM_ID) {
      hasComputeBudgetInstruction = true;
      continue;
    }
    const accountAddresses = payload.instructionAccountIndices.map(
      (idx) => compiledMessage.staticAccounts[idx],
    );
    const ataCreation = parseAtaCreationFromAccounts(
      programId,
      accountAddresses,
      payload.instructionData,
    );
    if (ataCreation !== null) {
      const existing = createdAtaMap.get(ataCreation.associatedToken);
      if (!existing || (!existing.idempotent && ataCreation.idempotent)) {
        createdAtaMap.set(ataCreation.associatedToken, ataCreation);
      }
      continue;
    }
    const closedTarget = parseCloseAccountFromAccounts(
      programId,
      accountAddresses,
      payload.instructionData,
      params.takerPublicKey,
    );
    if (closedTarget !== null) {
      closedAccountSet.add(closedTarget);
    }
  }

  const priorityFeeLamports = config.priorityFeeLamports ?? 0n;
  const baseFee =
    BASE_SIGNATURE_FEE_LAMPORTS *
    BigInt(compiledMessage.header.numSignerAccounts);
  const createdAtas = [...createdAtaMap.values()];
  const outputAtaInstructionAdded =
    params.outputAtaAddress !== null &&
    createdAtas.some((ata) => ata.associatedToken === params.outputAtaAddress);

  return {
    outputAtaInstructionAdded,
    createdAtas,
    closedAccountAddresses: [...closedAccountSet],
    estimatedNetworkFeeLamports: baseFee + priorityFeeLamports,
    computeUnitLimit: config.computeUnitLimit ?? 0,
    loadedAccountsDataSizeLimit: config.loadedAccountsDataSizeLimit ?? 0,
    priorityFeeLamports,
    hasComputeBudgetInstruction,
  };
}

export function assembleV1SwapWithMemoTransaction(params: {
  readonly takerPublicKey: string;
  readonly buildPayload: JupiterBuildPayload;
  readonly memoText: string | null;
  readonly outputMint?: string | undefined;
  readonly outputTokenProgram?: TokenProgramLabel | undefined;
  readonly config?: V1TransactionConfigParams | undefined;
}): AssembledUnsignedTransaction {
  const recentBlockhash = normalizeJupiterBlockhash(
    params.buildPayload.blockhashWithMetadata.blockhash,
  );
  const lastValidBlockHeight =
    params.buildPayload.blockhashWithMetadata.lastValidBlockHeight;
  const prepared = prepareSwapRawInstructions({
    takerPublicKey: params.takerPublicKey,
    buildPayload: params.buildPayload,
    outputMint: params.outputMint,
    outputTokenProgram: params.outputTokenProgram,
  });

  // Never include ComputeBudget instructions or ALTs in v1 messages
  const baseInstructions = prepared.swapInstructions
    .filter((ix) => ix.programId !== COMPUTE_BUDGET_PROGRAM_ID)
    .map(toKitInstruction);
  const computeUnitLimit =
    params.config?.computeUnitLimit ?? V1_MAX_COMPUTE_UNIT_LIMIT;
  const priorityFeeLamports = params.config?.priorityFeeLamports ?? 0n;

  if (params.memoText !== null) {
    const memoIx = buildKitMemoInstruction(
      params.memoText,
      params.takerPublicKey,
    );
    const withMemo = compileV1Base64({
      payer: params.takerPublicKey,
      recentBlockhash,
      lastValidBlockHeight,
      instructions: [...baseInstructions, memoIx],
      computeUnitLimit,
      priorityFeeLamports,
    });
    if (withMemo.byteLength <= SOLANA_V1_MAX_TRANSACTION_BYTES) {
      const inspected = inspectCompiledV1SwapTransaction({
        unsignedTransactionBase64: withMemo.base64,
        takerPublicKey: params.takerPublicKey,
        outputAtaAddress: prepared.outputAtaAddress,
      });
      return {
        unsignedTransactionBase64: withMemo.base64,
        lastValidBlockHeight,
        memoAttached: true,
        memoText: params.memoText,
        serializedBytes: withMemo.byteLength,
        outputAtaAddress: prepared.outputAtaAddress,
        outputAtaInstructionAdded: inspected.outputAtaInstructionAdded,
        createdAtas: inspected.createdAtas,
        closedAccountAddresses: inspected.closedAccountAddresses,
        estimatedNetworkFeeLamports: inspected.estimatedNetworkFeeLamports,
      };
    }
  }

  const withoutMemo = compileV1Base64({
    payer: params.takerPublicKey,
    recentBlockhash,
    lastValidBlockHeight,
    instructions: baseInstructions,
    computeUnitLimit,
    priorityFeeLamports,
  });
  if (withoutMemo.byteLength > SOLANA_V1_MAX_TRANSACTION_BYTES) {
    throw new Error(`TX_SIZE_LIMIT_EXCEEDED:${withoutMemo.byteLength}_BYTES`);
  }
  const inspected = inspectCompiledV1SwapTransaction({
    unsignedTransactionBase64: withoutMemo.base64,
    takerPublicKey: params.takerPublicKey,
    outputAtaAddress: prepared.outputAtaAddress,
  });

  return {
    unsignedTransactionBase64: withoutMemo.base64,
    lastValidBlockHeight,
    memoAttached: false,
    memoText: null,
    serializedBytes: withoutMemo.byteLength,
    outputAtaAddress: prepared.outputAtaAddress,
    outputAtaInstructionAdded: inspected.outputAtaInstructionAdded,
    createdAtas: inspected.createdAtas,
    closedAccountAddresses: inspected.closedAccountAddresses,
    estimatedNetworkFeeLamports: inspected.estimatedNetworkFeeLamports,
  };
}

export function assembleV1MemoOnlyTransaction(params: {
  readonly takerPublicKey: string;
  readonly blockhash: string | readonly number[];
  readonly lastValidBlockHeight: number;
  readonly memoText: string;
  readonly computeUnitLimit?: number | undefined;
}): AssembledUnsignedTransaction {
  const recentBlockhash = normalizeJupiterBlockhash(params.blockhash);
  const memoIx = buildKitMemoInstruction(
    params.memoText,
    params.takerPublicKey,
  );
  const compiled = compileV1Base64({
    payer: params.takerPublicKey,
    recentBlockhash,
    lastValidBlockHeight: params.lastValidBlockHeight,
    instructions: [memoIx],
    computeUnitLimit: params.computeUnitLimit ?? V1_MAX_COMPUTE_UNIT_LIMIT,
    priorityFeeLamports: 0n,
  });

  if (compiled.byteLength > SOLANA_V1_MAX_TRANSACTION_BYTES) {
    throw new Error(`MEMO_TRANSACTION_OVERSIZED:${compiled.byteLength}_BYTES`);
  }

  return {
    unsignedTransactionBase64: compiled.base64,
    lastValidBlockHeight: params.lastValidBlockHeight,
    memoAttached: true,
    memoText: params.memoText,
    serializedBytes: compiled.byteLength,
    outputAtaAddress: null,
    outputAtaInstructionAdded: false,
    createdAtas: [],
    closedAccountAddresses: [],
    estimatedNetworkFeeLamports: BASE_SIGNATURE_FEE_LAMPORTS,
  };
}
