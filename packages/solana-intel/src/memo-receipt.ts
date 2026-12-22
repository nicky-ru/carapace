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
  CREATE_ATA_IDEMPOTENT_DISCRIMINATOR,
  type TokenProgramLabel,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  classifySetupAtaInstruction,
  deriveAssociatedTokenAddress,
  resolveTokenProgramId,
} from './ata.js';
import type { JupiterBuildPayload, JupiterInstruction } from './jupiter-v2.js';

export const SOLANA_MAX_TRANSACTION_BYTES = 1232;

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

function prepareSwapInstructions(params: {
  readonly takerPublicKey: string;
  readonly buildPayload: JupiterBuildPayload;
  readonly outputMint?: string | undefined;
  readonly outputTokenProgram?: TokenProgramLabel | undefined;
}): {
  readonly instructions: TransactionInstruction[];
  readonly outputAtaAddress: string | null;
  readonly outputAtaInstructionAdded: boolean;
} {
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
  const setupInstructions: TransactionInstruction[] = [];
  for (const ix of buildPayload.setupInstructions) {
    const txIx = toTransactionInstruction(ix);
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
        setupInstructions.push(
          new TransactionInstruction({
            programId: txIx.programId,
            keys: txIx.keys,
            data: Buffer.from([CREATE_ATA_IDEMPOTENT_DISCRIMINATOR]),
          }),
        );
        continue;
      }
    }
    setupInstructions.push(txIx);
  }

  let injectedAtaIx: TransactionInstruction | null = null;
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
      injectedAtaIx = buildCreateAssociatedTokenAccountIdempotentInstruction({
        payer: takerPublicKey,
        owner: takerPublicKey,
        mint: effectiveOutputMint,
        tokenProgramId: outputTokenProgramId,
        associatedToken: outputAtaAddress,
      });
    }
  }

  const instructions: TransactionInstruction[] = [
    ...buildPayload.computeBudgetInstructions.map(toTransactionInstruction),
    ...setupInstructions,
    ...(injectedAtaIx ? [injectedAtaIx] : []),
    toTransactionInstruction(buildPayload.swapInstruction),
    ...(buildPayload.cleanupInstruction
      ? [toTransactionInstruction(buildPayload.cleanupInstruction)]
      : []),
    ...buildPayload.otherInstructions.map(toTransactionInstruction),
    ...(buildPayload.tipInstruction
      ? [toTransactionInstruction(buildPayload.tipInstruction)]
      : []),
  ];

  return {
    instructions,
    outputAtaAddress,
    outputAtaInstructionAdded: injectedAtaIx !== null,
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

  if (params.memoText !== null) {
    const memoIx = buildMemoInstruction(params.memoText, params.takerPublicKey);
    try {
      const withMemo = compileV0Base64(
        payerKey,
        recentBlockhash,
        [...prepared.instructions, memoIx],
        lookupTables,
      );
      if (withMemo.byteLength <= SOLANA_MAX_TRANSACTION_BYTES) {
        return {
          unsignedTransactionBase64: withMemo.base64,
          lastValidBlockHeight:
            params.buildPayload.blockhashWithMetadata.lastValidBlockHeight,
          memoAttached: true,
          memoText: params.memoText,
          serializedBytes: withMemo.byteLength,
          outputAtaAddress: prepared.outputAtaAddress,
          outputAtaInstructionAdded: prepared.outputAtaInstructionAdded,
        };
      }
    } catch {
      // Memo pushed VersionedTransaction over Solana's 1232-byte packet limit; fall back cleanly without memo
    }
  }

  const withoutMemo = compileV0Base64(
    payerKey,
    recentBlockhash,
    prepared.instructions,
    lookupTables,
  );
  if (withoutMemo.byteLength > SOLANA_MAX_TRANSACTION_BYTES) {
    throw new Error(`TX_SIZE_LIMIT_EXCEEDED:${withoutMemo.byteLength}_BYTES`);
  }

  return {
    unsignedTransactionBase64: withoutMemo.base64,
    lastValidBlockHeight:
      params.buildPayload.blockhashWithMetadata.lastValidBlockHeight,
    memoAttached: false,
    memoText: null,
    serializedBytes: withoutMemo.byteLength,
    outputAtaAddress: prepared.outputAtaAddress,
    outputAtaInstructionAdded: prepared.outputAtaInstructionAdded,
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
  };
}
