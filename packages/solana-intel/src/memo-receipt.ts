import { createHash } from 'node:crypto';
import {
  type GuardVerdict,
  MEMO_PROGRAM_ID,
  WSOL_MINT,
  formatMemoReceipt,
} from '@carapace/schemas';
import {
  AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BASE_SIGNATURE_FEE_LAMPORTS,
  CREATE_ATA_IDEMPOTENT_DISCRIMINATOR,
  type TokenProgramLabel,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  classifySetupAtaInstruction,
  deriveAssociatedTokenAddress,
  resolveTokenProgramId,
} from './ata.js';
import type { JupiterBuildPayload, JupiterInstruction } from './jupiter-v2.js';
import { SPL_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './solana-rpc.js';

export const SOLANA_MAX_TRANSACTION_BYTES = 1232;
export const LIGHTHOUSE_BYTE_HEADROOM = 256;
export const LIGHTHOUSE_TARGET_MAX_TX_BYTES =
  SOLANA_MAX_TRANSACTION_BYTES - LIGHTHOUSE_BYTE_HEADROOM;
export const LIGHTHOUSE_CU_HEADROOM = 50_000n;
export const INJECTED_ATA_CU_HEADROOM = 30_000n;
export const MEMO_CU_HEADROOM = 20_000n;
export const LOADED_ACCOUNTS_DATA_SIZE_HEADROOM = 65_536;
export const COMPUTE_BUDGET_PROGRAM_ID =
  'ComputeBudget111111111111111111111111111111';
const SET_COMPUTE_UNIT_LIMIT_DISCRIMINATOR = 2;
const SET_COMPUTE_UNIT_PRICE_DISCRIMINATOR = 3;
const SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_DISCRIMINATOR = 4;
const MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES = 64 * 1024 * 1024;
const DEFAULT_CU_PER_INSTRUCTION = 200_000n;
const MAX_TX_COMPUTE_UNITS = 1_400_000n;
const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;
const TOKEN_CLOSE_ACCOUNT_DISCRIMINATOR = 9;

function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const sorted: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const [key, entryValue] of entries) {
    if (entryValue !== undefined) {
      sorted[key] = canonicalizeValue(entryValue);
    }
  }
  return sorted;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeAuditHash(payload: unknown): string {
  return createHash('sha256')
    .update(canonicalizeJson(payload), 'utf8')
    .digest('hex');
}

export function buildMemoInstruction(
  memoText: string,
  signerPubkey?: string,
): TransactionInstruction {
  const keys = signerPubkey
    ? [
        {
          pubkey: new PublicKey(signerPubkey),
          isSigner: true,
          isWritable: false,
        },
      ]
    : [];

  return new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys,
    data: Buffer.from(memoText, 'utf8'),
  });
}

export function normalizeJupiterBlockhash(
  raw: string | readonly number[],
): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error('Jupiter blockhash string is empty');
    }
    return new PublicKey(trimmed).toBase58();
  }
  if (raw.length !== 32) {
    throw new Error(
      `Jupiter blockhash byte array must have length 32 (got ${raw.length})`,
    );
  }
  return new PublicKey(Uint8Array.from(raw)).toBase58();
}

export function hydrateAddressLookupTables(
  addressesByLookupTableAddress: Readonly<Record<string, readonly string[]>>,
): AddressLookupTableAccount[] {
  const accounts: AddressLookupTableAccount[] = [];
  for (const [tableAddress, rawAddresses] of Object.entries(
    addressesByLookupTableAddress,
  )) {
    accounts.push(
      new AddressLookupTableAccount({
        key: new PublicKey(tableAddress),
        state: {
          deactivationSlot: BigInt('18446744073709551615'),
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          addresses: rawAddresses.map((addr) => new PublicKey(addr)),
        },
      }),
    );
  }
  return accounts;
}

function toTransactionInstruction(
  ix: JupiterInstruction,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((acc) => ({
      pubkey: new PublicKey(acc.pubkey),
      isSigner: acc.isSigner,
      isWritable: acc.isWritable,
    })),
    data: Buffer.from(ix.data, 'base64'),
  });
}

export interface PreparedSwapRawInstructions {
  readonly computeBudgetInstructions: readonly JupiterInstruction[];
  readonly swapInstructions: readonly JupiterInstruction[];
  readonly outputAtaAddress: string | null;
  readonly outputAtaInjected: boolean;
}

function rawCreateAtaIdempotentInstruction(params: {
  readonly payer: string;
  readonly owner: string;
  readonly mint: string;
  readonly tokenProgramId: string;
  readonly associatedToken: string;
}): JupiterInstruction {
  const txIx = buildCreateAssociatedTokenAccountIdempotentInstruction(params);
  return {
    programId: txIx.programId.toBase58(),
    accounts: txIx.keys.map((key) => ({
      pubkey: key.pubkey.toBase58(),
      isSigner: key.isSigner,
      isWritable: key.isWritable,
    })),
    data: Buffer.from(txIx.data).toString('base64'),
  };
}

export function prepareSwapRawInstructions(params: {
  readonly takerPublicKey: string;
  readonly buildPayload: JupiterBuildPayload;
  readonly outputMint?: string | undefined;
  readonly outputTokenProgram?: TokenProgramLabel | undefined;
}): PreparedSwapRawInstructions {
  const { buildPayload, takerPublicKey } = params;
  const effectiveOutputMint =
    params.outputMint ?? buildPayload.outputMint ?? null;
  const outputTokenProgramId = resolveTokenProgramId(params.outputTokenProgram);
  const outputAtaAddress =
    effectiveOutputMint !== null && outputTokenProgramId !== null
      ? deriveAssociatedTokenAddress(
          takerPublicKey,
          effectiveOutputMint,
          outputTokenProgramId,
        ).toBase58()
      : null;

  let hasOutputAtaSetup = false;
  const setupInstructions: JupiterInstruction[] = [];
  for (const ix of buildPayload.setupInstructions) {
    if (
      outputAtaAddress !== null &&
      effectiveOutputMint !== null &&
      outputTokenProgramId !== null
    ) {
      const classification = classifySetupAtaInstruction(ix, {
        associatedToken: outputAtaAddress,
        owner: takerPublicKey,
        mint: effectiveOutputMint,
        tokenProgramId: outputTokenProgramId,
      });
      if (classification === 'idempotent') {
        hasOutputAtaSetup = true;
      } else if (classification === 'non_idempotent') {
        hasOutputAtaSetup = true;
        setupInstructions.push({
          programId: ix.programId,
          accounts: ix.accounts,
          data: Buffer.from([CREATE_ATA_IDEMPOTENT_DISCRIMINATOR]).toString(
            'base64',
          ),
        });
        continue;
      }
    }
    setupInstructions.push(ix);
  }

  let injectedAtaIx: JupiterInstruction | null = null;
  if (
    outputAtaAddress !== null &&
    effectiveOutputMint !== null &&
    outputTokenProgramId !== null &&
    !hasOutputAtaSetup
  ) {
    const shouldInject =
      effectiveOutputMint !== WSOL_MINT ||
      buildPayload.swapInstruction.accounts.some(
        (acc) => acc.pubkey === outputAtaAddress && acc.isWritable,
      );
    if (shouldInject) {
      injectedAtaIx = rawCreateAtaIdempotentInstruction({
        payer: takerPublicKey,
        owner: takerPublicKey,
        mint: effectiveOutputMint,
        tokenProgramId: outputTokenProgramId,
        associatedToken: outputAtaAddress,
      });
    }
  }

  const swapInstructions: JupiterInstruction[] = [
    ...setupInstructions,
    ...(injectedAtaIx ? [injectedAtaIx] : []),
    buildPayload.swapInstruction,
    ...(buildPayload.cleanupInstruction
      ? [buildPayload.cleanupInstruction]
      : []),
    ...buildPayload.otherInstructions,
    ...(buildPayload.tipInstruction ? [buildPayload.tipInstruction] : []),
  ];

  return {
    computeBudgetInstructions: buildPayload.computeBudgetInstructions,
    swapInstructions,
    outputAtaAddress,
    outputAtaInjected: injectedAtaIx !== null,
  };
}

function prepareSwapInstructions(params: {
  readonly takerPublicKey: string;
  readonly buildPayload: JupiterBuildPayload;
  readonly outputMint?: string | undefined;
  readonly outputTokenProgram?: TokenProgramLabel | undefined;
}): {
  readonly instructions: TransactionInstruction[];
  readonly outputAtaAddress: string | null;
  readonly outputAtaInjected: boolean;
} {
  const prepared = prepareSwapRawInstructions(params);
  return {
    instructions: [
      ...prepared.computeBudgetInstructions.map(toTransactionInstruction),
      ...prepared.swapInstructions.map(toTransactionInstruction),
    ],
    outputAtaAddress: prepared.outputAtaAddress,
    outputAtaInjected: prepared.outputAtaInjected,
  };
}

function applyComputeBudgetHeadroom(
  instructions: readonly TransactionInstruction[],
  options: {
    readonly extraComputeUnits: bigint;
    readonly extraLoadedAccountDataBytes: number;
  },
): TransactionInstruction[] {
  return instructions.map((ix) => {
    if (ix.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM_ID) {
      return ix;
    }
    const data = Buffer.from(ix.data);
    if (data.length !== 5) {
      return ix;
    }
    const discriminator = data[0];
    if (discriminator === SET_COMPUTE_UNIT_LIMIT_DISCRIMINATOR) {
      const currentUnits = BigInt(data.readUInt32LE(1));
      const bumped = currentUnits + options.extraComputeUnits;
      const clamped =
        bumped > MAX_TX_COMPUTE_UNITS ? MAX_TX_COMPUTE_UNITS : bumped;
      const nextData = Buffer.alloc(5);
      nextData.writeUInt8(SET_COMPUTE_UNIT_LIMIT_DISCRIMINATOR, 0);
      nextData.writeUInt32LE(Number(clamped), 1);
      return new TransactionInstruction({
        programId: ix.programId,
        keys: ix.keys,
        data: nextData,
      });
    }
    if (discriminator === SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_DISCRIMINATOR) {
      const currentBytes = data.readUInt32LE(1);
      const bumpedBytes = Math.min(
        currentBytes + options.extraLoadedAccountDataBytes,
        MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES,
      );
      const nextData = Buffer.alloc(5);
      nextData.writeUInt8(SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_DISCRIMINATOR, 0);
      nextData.writeUInt32LE(bumpedBytes, 1);
      return new TransactionInstruction({
        programId: ix.programId,
        keys: ix.keys,
        data: nextData,
      });
    }
    return ix;
  });
}

function resolveAccountAddresses(
  accountKeys: ReturnType<VersionedTransaction['message']['getAccountKeys']>,
  accountKeyIndexes: readonly number[],
): (string | undefined)[] {
  return accountKeyIndexes.map((idx) => accountKeys.get(idx)?.toBase58());
}

function parseComputeBudgetInstruction(
  data: Buffer,
):
  | { readonly kind: 'limit'; readonly units: bigint }
  | { readonly kind: 'price'; readonly microLamports: bigint }
  | null {
  if (data.length >= 5 && data[0] === SET_COMPUTE_UNIT_LIMIT_DISCRIMINATOR) {
    return { kind: 'limit', units: BigInt(data.readUInt32LE(1)) };
  }
  if (data.length >= 9 && data[0] === SET_COMPUTE_UNIT_PRICE_DISCRIMINATOR) {
    return { kind: 'price', microLamports: data.readBigUInt64LE(1) };
  }
  return null;
}

export function parseAtaCreationFromAccounts(
  programId: string,
  accountAddresses: readonly (string | undefined)[],
  data: ArrayLike<number>,
): CompiledTxAtaCreation | null {
  if (
    programId !== ASSOCIATED_TOKEN_PROGRAM_ID ||
    accountAddresses.length < 6
  ) {
    return null;
  }
  const isIdempotent =
    data.length === 1 && data[0] === CREATE_ATA_IDEMPOTENT_DISCRIMINATOR;
  const isNonIdempotent =
    data.length === 0 || (data.length === 1 && data[0] === 0);
  if (!isIdempotent && !isNonIdempotent) {
    return null;
  }

  const payer = accountAddresses[0] ?? null;
  const associatedToken = accountAddresses[1] ?? null;
  const owner = accountAddresses[2] ?? null;
  const mint = accountAddresses[3] ?? null;
  const tokenProgramId = accountAddresses[5] ?? null;
  if (
    payer === null ||
    associatedToken === null ||
    owner === null ||
    mint === null ||
    tokenProgramId === null
  ) {
    return null;
  }

  return {
    payer,
    associatedToken,
    owner,
    mint,
    tokenProgramId,
    idempotent: isIdempotent,
  };
}

export function parseCloseAccountFromAccounts(
  programId: string,
  accountAddresses: readonly (string | undefined)[],
  data: ArrayLike<number>,
  takerPublicKey: string,
): string | null {
  if (
    (programId !== SPL_TOKEN_PROGRAM_ID &&
      programId !== TOKEN_2022_PROGRAM_ID) ||
    accountAddresses.length < 2 ||
    data.length !== 1 ||
    data[0] !== TOKEN_CLOSE_ACCOUNT_DISCRIMINATOR
  ) {
    return null;
  }
  const accountToClose = accountAddresses[0] ?? null;
  const destination = accountAddresses[1] ?? null;
  if (accountToClose === null || destination !== takerPublicKey) {
    return null;
  }
  return accountToClose;
}

function parseAtaCreationInstruction(
  programId: string,
  accountKeys: ReturnType<VersionedTransaction['message']['getAccountKeys']>,
  accountKeyIndexes: readonly number[],
  data: Buffer,
): CompiledTxAtaCreation | null {
  return parseAtaCreationFromAccounts(
    programId,
    resolveAccountAddresses(accountKeys, accountKeyIndexes),
    data,
  );
}

function parseCloseAccountTarget(
  programId: string,
  accountKeys: ReturnType<VersionedTransaction['message']['getAccountKeys']>,
  accountKeyIndexes: readonly number[],
  data: Buffer,
  takerPublicKey: string,
): string | null {
  return parseCloseAccountFromAccounts(
    programId,
    resolveAccountAddresses(accountKeys, accountKeyIndexes),
    data,
    takerPublicKey,
  );
}

export interface CompiledTxAtaCreation {
  readonly payer: string;
  readonly associatedToken: string;
  readonly owner: string;
  readonly mint: string;
  readonly tokenProgramId: string;
  readonly idempotent: boolean;
}

export interface InspectedSwapTransaction {
  readonly outputAtaInstructionAdded: boolean;
  readonly createdAtas: readonly CompiledTxAtaCreation[];
  readonly closedAccountAddresses: readonly string[];
  readonly estimatedNetworkFeeLamports: bigint;
}

export function inspectCompiledSwapTransaction(params: {
  readonly unsignedTransactionBase64: string;
  readonly addressesByLookupTableAddress?:
    | Readonly<Record<string, readonly string[]>>
    | undefined;
  readonly lookupTables?: AddressLookupTableAccount[] | undefined;
  readonly takerPublicKey: string;
  readonly outputAtaAddress: string | null;
}): InspectedSwapTransaction {
  const tx = VersionedTransaction.deserialize(
    Buffer.from(params.unsignedTransactionBase64, 'base64'),
  );
  const addressLookupTableAccounts =
    params.lookupTables ??
    hydrateAddressLookupTables(params.addressesByLookupTableAddress ?? {});
  const accountKeys = tx.message.getAccountKeys({ addressLookupTableAccounts });

  const createdAtaMap = new Map<string, CompiledTxAtaCreation>();
  const closedAccountSet = new Set<string>();
  let explicitCuLimit: bigint | null = null;
  let cuPriceMicroLamports = 0n;
  let nonComputeBudgetIxCount = 0n;

  for (const ix of tx.message.compiledInstructions) {
    const programId = accountKeys.get(ix.programIdIndex)?.toBase58();
    if (!programId) {
      continue;
    }
    const data = Buffer.from(ix.data);
    if (programId === COMPUTE_BUDGET_PROGRAM_ID) {
      const budget = parseComputeBudgetInstruction(data);
      if (budget?.kind === 'limit') {
        explicitCuLimit = budget.units;
      } else if (budget?.kind === 'price') {
        cuPriceMicroLamports = budget.microLamports;
      }
      continue;
    }

    nonComputeBudgetIxCount += 1n;
    const ataCreation = parseAtaCreationInstruction(
      programId,
      accountKeys,
      ix.accountKeyIndexes,
      data,
    );
    if (ataCreation !== null) {
      const existing = createdAtaMap.get(ataCreation.associatedToken);
      if (!existing || (!existing.idempotent && ataCreation.idempotent)) {
        createdAtaMap.set(ataCreation.associatedToken, ataCreation);
      }
      continue;
    }

    const closedTarget = parseCloseAccountTarget(
      programId,
      accountKeys,
      ix.accountKeyIndexes,
      data,
      params.takerPublicKey,
    );
    if (closedTarget !== null) {
      closedAccountSet.add(closedTarget);
    }
  }

  const baseFee =
    BASE_SIGNATURE_FEE_LAMPORTS *
    BigInt(tx.message.header.numRequiredSignatures);
  let priorityFee = 0n;
  if (cuPriceMicroLamports > 0n) {
    const defaultCuLimit = nonComputeBudgetIxCount * DEFAULT_CU_PER_INSTRUCTION;
    const cappedDefault =
      defaultCuLimit > MAX_TX_COMPUTE_UNITS
        ? MAX_TX_COMPUTE_UNITS
        : defaultCuLimit;
    const effectiveCuLimit = explicitCuLimit ?? cappedDefault;
    priorityFee =
      (effectiveCuLimit * cuPriceMicroLamports +
        (MICRO_LAMPORTS_PER_LAMPORT - 1n)) /
      MICRO_LAMPORTS_PER_LAMPORT;
  }

  const createdAtas = [...createdAtaMap.values()];
  const outputAtaInstructionAdded =
    params.outputAtaAddress !== null &&
    createdAtas.some((ata) => ata.associatedToken === params.outputAtaAddress);

  return {
    outputAtaInstructionAdded,
    createdAtas,
    closedAccountAddresses: [...closedAccountSet],
    estimatedNetworkFeeLamports: baseFee + priorityFee,
  };
}

function compileV0Base64(
  payerKey: PublicKey,
  recentBlockhash: string,
  instructions: readonly TransactionInstruction[],
  lookupTables: AddressLookupTableAccount[],
): { readonly base64: string; readonly byteLength: number } {
  const messageV0 = new TransactionMessage({
    payerKey,
    recentBlockhash,
    instructions: [...instructions],
  }).compileToV0Message(lookupTables);
  const tx = new VersionedTransaction(messageV0);
  let bytes: Uint8Array;
  try {
    bytes = tx.serialize();
  } catch (error) {
    if (error instanceof RangeError) {
      throw new Error(
        `TX_SIZE_LIMIT_EXCEEDED:OVER_${SOLANA_MAX_TRANSACTION_BYTES}_BYTES`,
      );
    }
    throw error;
  }
  return {
    base64: Buffer.from(bytes).toString('base64'),
    byteLength: bytes.length,
  };
}

export interface AssembledUnsignedTransaction {
  readonly unsignedTransactionBase64: string;
  readonly lastValidBlockHeight: number;
  readonly memoAttached: boolean;
  readonly memoText: string | null;
  readonly serializedBytes: number;
  readonly outputAtaAddress: string | null;
  readonly outputAtaInstructionAdded: boolean;
  readonly createdAtas: readonly CompiledTxAtaCreation[];
  readonly closedAccountAddresses: readonly string[];
  readonly estimatedNetworkFeeLamports: bigint;
}

export function assembleSwapWithMemoTransaction(params: {
  readonly takerPublicKey: string;
  readonly buildPayload: JupiterBuildPayload;
  readonly memoText: string | null;
  readonly outputMint?: string | undefined;
  readonly outputTokenProgram?: TokenProgramLabel | undefined;
}): AssembledUnsignedTransaction {
  const payerKey = new PublicKey(params.takerPublicKey);
  const recentBlockhash = normalizeJupiterBlockhash(
    params.buildPayload.blockhashWithMetadata.blockhash,
  );
  const lookupTables = hydrateAddressLookupTables(
    params.buildPayload.addressesByLookupTableAddress,
  );
  const prepared = prepareSwapInstructions({
    takerPublicKey: params.takerPublicKey,
    buildPayload: params.buildPayload,
    outputMint: params.outputMint,
    outputTokenProgram: params.outputTokenProgram,
  });

  const ataCuHeadroom = prepared.outputAtaInjected
    ? INJECTED_ATA_CU_HEADROOM
    : 0n;

  if (params.memoText !== null) {
    const memoIx = buildMemoInstruction(params.memoText, params.takerPublicKey);
    const withMemoInstructions = applyComputeBudgetHeadroom(
      prepared.instructions,
      {
        extraComputeUnits:
          LIGHTHOUSE_CU_HEADROOM + ataCuHeadroom + MEMO_CU_HEADROOM,
        extraLoadedAccountDataBytes: LOADED_ACCOUNTS_DATA_SIZE_HEADROOM,
      },
    );
    try {
      const withMemo = compileV0Base64(
        payerKey,
        recentBlockhash,
        [...withMemoInstructions, memoIx],
        lookupTables,
      );
      if (withMemo.byteLength <= SOLANA_MAX_TRANSACTION_BYTES) {
        const inspected = inspectCompiledSwapTransaction({
          unsignedTransactionBase64: withMemo.base64,
          lookupTables,
          takerPublicKey: params.takerPublicKey,
          outputAtaAddress: prepared.outputAtaAddress,
        });
        return {
          unsignedTransactionBase64: withMemo.base64,
          lastValidBlockHeight:
            params.buildPayload.blockhashWithMetadata.lastValidBlockHeight,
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
    } catch {
      // Memo pushed VersionedTransaction over Solana's 1232-byte packet limit; fall back cleanly without memo
    }
  }

  const withoutMemoInstructions = applyComputeBudgetHeadroom(
    prepared.instructions,
    {
      extraComputeUnits: LIGHTHOUSE_CU_HEADROOM + ataCuHeadroom,
      extraLoadedAccountDataBytes: LOADED_ACCOUNTS_DATA_SIZE_HEADROOM,
    },
  );
  const withoutMemo = compileV0Base64(
    payerKey,
    recentBlockhash,
    withoutMemoInstructions,
    lookupTables,
  );
  if (withoutMemo.byteLength > SOLANA_MAX_TRANSACTION_BYTES) {
    throw new Error(`TX_SIZE_LIMIT_EXCEEDED:${withoutMemo.byteLength}_BYTES`);
  }
  const inspected = inspectCompiledSwapTransaction({
    unsignedTransactionBase64: withoutMemo.base64,
    lookupTables,
    takerPublicKey: params.takerPublicKey,
    outputAtaAddress: prepared.outputAtaAddress,
  });

  return {
    unsignedTransactionBase64: withoutMemo.base64,
    lastValidBlockHeight:
      params.buildPayload.blockhashWithMetadata.lastValidBlockHeight,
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

export function assembleMemoOnlyTransaction(params: {
  readonly takerPublicKey: string;
  readonly blockhash: string | readonly number[];
  readonly lastValidBlockHeight: number;
  readonly verdict: GuardVerdict;
  readonly auditHash: string;
  readonly slot: number | bigint;
}): AssembledUnsignedTransaction {
  const payerKey = new PublicKey(params.takerPublicKey);
  const recentBlockhash = normalizeJupiterBlockhash(params.blockhash);
  const memoText = formatMemoReceipt(
    params.verdict,
    params.auditHash,
    params.slot,
  );
  const memoIx = buildMemoInstruction(memoText, params.takerPublicKey);
  const compiled = compileV0Base64(payerKey, recentBlockhash, [memoIx], []);

  if (compiled.byteLength > SOLANA_MAX_TRANSACTION_BYTES) {
    throw new Error(`MEMO_TRANSACTION_OVERSIZED:${compiled.byteLength}_BYTES`);
  }

  return {
    unsignedTransactionBase64: compiled.base64,
    lastValidBlockHeight: params.lastValidBlockHeight,
    memoAttached: true,
    memoText,
    serializedBytes: compiled.byteLength,
    outputAtaAddress: null,
    outputAtaInstructionAdded: false,
    createdAtas: [],
    closedAccountAddresses: [],
    estimatedNetworkFeeLamports: BASE_SIGNATURE_FEE_LAMPORTS,
  };
}
