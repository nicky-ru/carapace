import {
  type SafeRoutePreflight,
  type Token2022ExtensionSummary,
  WSOL_MINT,
} from '@carapace/schemas';
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import type { JupiterInstruction } from './jupiter-v2.js';
import { SPL_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './solana-rpc.js';

export const ASSOCIATED_TOKEN_PROGRAM_ID =
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const CREATE_ATA_IDEMPOTENT_DISCRIMINATOR = 1;
const LAMPORTS_PER_BYTE_EXEMPT = 6_960n;
const ACCOUNT_METADATA_OVERHEAD_BYTES = 128n;
const SPL_TOKEN_ACCOUNT_BYTES = 165n;
const TOKEN_2022_BASE_ATA_BYTES = 170n;
export const SPL_ATA_RENT_EXEMPT_LAMPORTS =
  (ACCOUNT_METADATA_OVERHEAD_BYTES + SPL_TOKEN_ACCOUNT_BYTES) *
  LAMPORTS_PER_BYTE_EXEMPT;
export const TOKEN_2022_BASE_ATA_RENT_EXEMPT_LAMPORTS =
  (ACCOUNT_METADATA_OVERHEAD_BYTES + TOKEN_2022_BASE_ATA_BYTES) *
  LAMPORTS_PER_BYTE_EXEMPT;
export const SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS =
  ACCOUNT_METADATA_OVERHEAD_BYTES * LAMPORTS_PER_BYTE_EXEMPT;
const BASE_TX_FEE_LAMPORTS = 5_000n;
const DEFAULT_PRIORITY_FEE_BUFFER_LAMPORTS = 50_000n;

const TOKEN_2022_EXTENSION_ACCOUNT_BYTES: Readonly<Record<string, bigint>> = {
  transferFeeConfig: 12n,
  transferHook: 5n,
  confidentialTransferMint: 290n,
  nonTransferable: 4n,
};

export type TokenProgramLabel = 'spl-token' | 'token-2022' | 'unknown';

export function resolveTokenProgramId(
  tokenProgram: TokenProgramLabel | undefined,
): string | null {
  if (tokenProgram === 'spl-token') {
    return SPL_TOKEN_PROGRAM_ID;
  }
  if (tokenProgram === 'token-2022') {
    return TOKEN_2022_PROGRAM_ID;
  }
  return null;
}

export function deriveAssociatedTokenAddress(
  owner: string,
  mint: string,
  tokenProgramId: string,
): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [
      new PublicKey(owner).toBuffer(),
      new PublicKey(tokenProgramId).toBuffer(),
      new PublicKey(mint).toBuffer(),
    ],
    new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
  );
  return ata;
}

export function buildCreateAssociatedTokenAccountIdempotentInstruction(params: {
  readonly payer: string;
  readonly owner: string;
  readonly mint: string;
  readonly tokenProgramId: string;
  readonly associatedToken?: string | undefined;
}): TransactionInstruction {
  const associatedToken = params.associatedToken
    ? new PublicKey(params.associatedToken)
    : deriveAssociatedTokenAddress(
        params.owner,
        params.mint,
        params.tokenProgramId,
      );

  return new TransactionInstruction({
    programId: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
    keys: [
      { pubkey: new PublicKey(params.payer), isSigner: true, isWritable: true },
      { pubkey: associatedToken, isSigner: false, isWritable: true },
      {
        pubkey: new PublicKey(params.owner),
        isSigner: false,
        isWritable: false,
      },
      {
        pubkey: new PublicKey(params.mint),
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      {
        pubkey: new PublicKey(params.tokenProgramId),
        isSigner: false,
        isWritable: false,
      },
    ],
    data: Buffer.from([CREATE_ATA_IDEMPOTENT_DISCRIMINATOR]),
  });
}

export function classifySetupAtaInstruction(
  ix: JupiterInstruction,
  target: {
    readonly associatedToken: string;
    readonly owner: string;
    readonly mint: string;
    readonly tokenProgramId: string;
  },
): 'idempotent' | 'non_idempotent' | 'unrelated' {
  if (ix.programId !== ASSOCIATED_TOKEN_PROGRAM_ID || ix.accounts.length < 6) {
    return 'unrelated';
  }
  const ataAccount = ix.accounts[1];
  const ownerAccount = ix.accounts[2];
  const mintAccount = ix.accounts[3];
  const tokenProgramAccount = ix.accounts[5];
  if (
    ataAccount?.pubkey !== target.associatedToken ||
    ataAccount.isWritable !== true ||
    ownerAccount?.pubkey !== target.owner ||
    mintAccount?.pubkey !== target.mint ||
    tokenProgramAccount?.pubkey !== target.tokenProgramId
  ) {
    return 'unrelated';
  }
  const data = Buffer.from(ix.data, 'base64');
  if (data.length === 1 && data[0] === CREATE_ATA_IDEMPOTENT_DISCRIMINATOR) {
    return 'idempotent';
  }
  if (data.length === 0 || (data.length === 1 && data[0] === 0)) {
    return 'non_idempotent';
  }
  return 'unrelated';
}

export function estimateAtaRentExemptLamports(
  tokenProgram: TokenProgramLabel,
  token2022Extensions: readonly Token2022ExtensionSummary[] = [],
): bigint {
  if (tokenProgram !== 'token-2022') {
    return SPL_ATA_RENT_EXEMPT_LAMPORTS;
  }
  let accountBytes = TOKEN_2022_BASE_ATA_BYTES;
  const seen = new Set<string>();
  for (const ext of token2022Extensions) {
    if (seen.has(ext.type)) {
      continue;
    }
    seen.add(ext.type);
    accountBytes += TOKEN_2022_EXTENSION_ACCOUNT_BYTES[ext.type] ?? 0n;
  }
  return (
    (ACCOUNT_METADATA_OVERHEAD_BYTES + accountBytes) * LAMPORTS_PER_BYTE_EXEMPT
  );
}

export function evaluateWalletSolPreflight(params: {
  readonly inputMint: string;
  readonly inputAmountAtomic: string;
  readonly outputMint: string;
  readonly outputTokenProgram: TokenProgramLabel;
  readonly outputAtaAddress: string | null;
  readonly outputAtaExists: boolean | null;
  readonly outputAtaInstructionAdded: boolean;
  readonly walletSolLamports: bigint | null;
  readonly token2022Extensions?:
    | readonly Token2022ExtensionSummary[]
    | undefined;
}): SafeRoutePreflight {
  const estimatedNetworkFeeLamports =
    BASE_TX_FEE_LAMPORTS + DEFAULT_PRIORITY_FEE_BUFFER_LAMPORTS;
  const inputSolLamports =
    params.inputMint === WSOL_MINT
      ? BigInt(params.inputAmountAtomic) + SPL_ATA_RENT_EXEMPT_LAMPORTS
      : 0n;
  const estimatedAtaRentLamports =
    params.outputAtaExists === true || params.outputMint === WSOL_MINT
      ? 0n
      : estimateAtaRentExemptLamports(
          params.outputTokenProgram,
          params.token2022Extensions,
        );

  let minimumRequiredLamports: bigint;
  let hasSufficientSol: boolean | null;

  if (params.outputAtaExists === false) {
    const reserve =
      estimatedAtaRentLamports > 0n || inputSolLamports > 0n
        ? SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS
        : 0n;
    minimumRequiredLamports =
      estimatedAtaRentLamports +
      estimatedNetworkFeeLamports +
      inputSolLamports +
      reserve;
    hasSufficientSol =
      params.walletSolLamports === null
        ? null
        : params.walletSolLamports >= minimumRequiredLamports;
  } else if (params.outputAtaExists === true) {
    const reserve =
      inputSolLamports > 0n ? SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS : 0n;
    minimumRequiredLamports =
      estimatedNetworkFeeLamports + inputSolLamports + reserve;
    hasSufficientSol =
      params.walletSolLamports === null
        ? null
        : params.walletSolLamports >= minimumRequiredLamports;
  } else {
    const baseFeeRequired = estimatedNetworkFeeLamports + inputSolLamports;
    minimumRequiredLamports = estimatedAtaRentLamports + baseFeeRequired;
    hasSufficientSol =
      params.walletSolLamports === null
        ? null
        : params.walletSolLamports < baseFeeRequired
          ? false
          : null;
  }

  return {
    outputAtaAddress: params.outputAtaAddress,
    outputAtaExists: params.outputAtaExists,
    outputAtaInstructionAdded: params.outputAtaInstructionAdded,
    outputTokenProgram: params.outputTokenProgram,
    walletSolLamports:
      params.walletSolLamports === null
        ? null
        : params.walletSolLamports.toString(),
    estimatedAtaRentLamports: estimatedAtaRentLamports.toString(),
    estimatedNetworkFeeLamports: estimatedNetworkFeeLamports.toString(),
    minimumRequiredLamports: minimumRequiredLamports.toString(),
    hasSufficientSol,
  };
}
