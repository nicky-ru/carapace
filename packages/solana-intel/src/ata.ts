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
const DEFAULT_LAMPORTS_PER_BYTE_EXEMPT = 2_575n;
const ACCOUNT_METADATA_OVERHEAD_BYTES = 128n;
const SPL_TOKEN_ACCOUNT_BYTES = 165n;
const TOKEN_2022_BASE_ATA_BYTES = 170n;
const MULTISIG_ACCOUNT_BYTES = 355n;
export const SPL_ATA_RENT_EXEMPT_LAMPORTS =
  (ACCOUNT_METADATA_OVERHEAD_BYTES + SPL_TOKEN_ACCOUNT_BYTES) *
  DEFAULT_LAMPORTS_PER_BYTE_EXEMPT;
export const TOKEN_2022_BASE_ATA_RENT_EXEMPT_LAMPORTS =
  (ACCOUNT_METADATA_OVERHEAD_BYTES + TOKEN_2022_BASE_ATA_BYTES) *
  DEFAULT_LAMPORTS_PER_BYTE_EXEMPT;
export const SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS =
  ACCOUNT_METADATA_OVERHEAD_BYTES * DEFAULT_LAMPORTS_PER_BYTE_EXEMPT;
export const BASE_SIGNATURE_FEE_LAMPORTS = 5_000n;

// Required account extensions from spl-token-2022 ExtensionType::get_required_init_account_extensions.
// ImmutableOwner (4 bytes) is already included in TOKEN_2022_BASE_ATA_BYTES (170n).
// confidentialTransferMint is opt-in via ConfigureAccount and is NOT allocated at ATA creation.
const TOKEN_2022_EXTENSION_ACCOUNT_BYTES: Readonly<Record<string, bigint>> = {
  transferFeeConfig: 12n,
  transferHook: 5n,
  nonTransferable: 4n,
  pausable: 4n,
};

function canonicalizeAccountExtensionType(rawType: string): string {
  if (rawType === 'pausableConfig') {
    return 'pausable';
  }
  return rawType;
}

export type TokenProgramLabel = 'spl-token' | 'token-2022' | 'unknown';

export interface PreflightAtaRequirement {
  readonly takerOwned: boolean;
  readonly associatedToken: string;
  readonly mint: string;
  readonly tokenProgram: TokenProgramLabel;
  readonly dataLengthBytes: number;
  readonly rentExemptLamports: bigint;
  readonly exists: boolean | null;
  readonly closedInTx: boolean;
}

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

export function calculateAtaDataLengthBytes(
  tokenProgram: TokenProgramLabel,
  token2022Extensions: readonly Token2022ExtensionSummary[] = [],
): number {
  if (tokenProgram !== 'token-2022') {
    return Number(SPL_TOKEN_ACCOUNT_BYTES);
  }
  let accountBytes = TOKEN_2022_BASE_ATA_BYTES;
  const seen = new Set<string>();
  for (const ext of token2022Extensions) {
    const canonicalType = canonicalizeAccountExtensionType(ext.type);
    if (seen.has(canonicalType)) {
      continue;
    }
    seen.add(canonicalType);
    accountBytes += TOKEN_2022_EXTENSION_ACCOUNT_BYTES[canonicalType] ?? 0n;
  }
  if (accountBytes === MULTISIG_ACCOUNT_BYTES) {
    accountBytes += 2n;
  }
  return Number(accountBytes);
}

export function estimateRentExemptLamportsFallback(
  dataLengthBytes: number,
): bigint {
  const safeBytes = BigInt(Math.max(0, Math.trunc(dataLengthBytes)));
  return (
    (ACCOUNT_METADATA_OVERHEAD_BYTES + safeBytes) *
    DEFAULT_LAMPORTS_PER_BYTE_EXEMPT
  );
}

export function estimateAtaRentExemptLamports(
  tokenProgram: TokenProgramLabel,
  token2022Extensions: readonly Token2022ExtensionSummary[] = [],
): bigint {
  return estimateRentExemptLamportsFallback(
    calculateAtaDataLengthBytes(tokenProgram, token2022Extensions),
  );
}

function evaluateCreatedAtasPreflight(params: {
  readonly createdAtas: readonly PreflightAtaRequirement[];
  readonly inputSolLamports: bigint;
  readonly networkFeeLamports: bigint;
  readonly systemReserveUnit: bigint;
  readonly outputAtaAddress: string | null;
  readonly outputAtaExists: boolean | null;
  readonly walletSolLamports: bigint | null;
}): {
  readonly estimatedAtaRentLamports: bigint;
  readonly minimumRequiredLamports: bigint;
  readonly hasSufficientSol: boolean | null;
} {
  let permanentAtaRentLamports = 0n;
  let temporaryAtaRentLamports = 0n;
  let confirmedAtaRentLamports = 0n;
  let hasUnknownAta =
    params.outputAtaAddress !== null && params.outputAtaExists === null;

  for (const ata of params.createdAtas) {
    if (ata.exists === true) {
      continue;
    }
    if (ata.closedInTx) {
      temporaryAtaRentLamports += ata.rentExemptLamports;
    } else {
      permanentAtaRentLamports += ata.rentExemptLamports;
    }
    if (ata.exists === false) {
      confirmedAtaRentLamports += ata.rentExemptLamports;
    } else {
      hasUnknownAta = true;
    }
  }

  const totalAtaRent = permanentAtaRentLamports + temporaryAtaRentLamports;
  const systemReserve =
    totalAtaRent > 0n || params.inputSolLamports > 0n
      ? params.systemReserveUnit
      : 0n;
  const minimumRequiredLamports =
    totalAtaRent +
    params.inputSolLamports +
    params.networkFeeLamports +
    systemReserve;

  if (params.walletSolLamports === null) {
    return {
      estimatedAtaRentLamports: permanentAtaRentLamports,
      minimumRequiredLamports,
      hasSufficientSol: null,
    };
  }

  if (!hasUnknownAta) {
    return {
      estimatedAtaRentLamports: permanentAtaRentLamports,
      minimumRequiredLamports,
      hasSufficientSol: params.walletSolLamports >= minimumRequiredLamports,
    };
  }

  const confirmedReserve =
    confirmedAtaRentLamports > 0n || params.inputSolLamports > 0n
      ? params.systemReserveUnit
      : 0n;
  const guaranteedRequired =
    confirmedAtaRentLamports +
    params.inputSolLamports +
    params.networkFeeLamports +
    confirmedReserve;

  return {
    estimatedAtaRentLamports: permanentAtaRentLamports,
    minimumRequiredLamports,
    hasSufficientSol:
      params.walletSolLamports < guaranteedRequired ? false : null,
  };
}

function evaluateLegacyOutputAtaPreflight(params: {
  readonly inputMint: string;
  readonly inputAmountAtomic: string;
  readonly outputMint: string;
  readonly outputTokenProgram: TokenProgramLabel;
  readonly outputAtaExists: boolean | null;
  readonly walletSolLamports: bigint | null;
  readonly networkFeeLamports: bigint;
  readonly systemReserveUnit: bigint;
  readonly token2022Extensions?:
    | readonly Token2022ExtensionSummary[]
    | undefined;
}): {
  readonly estimatedAtaRentLamports: bigint;
  readonly minimumRequiredLamports: bigint;
  readonly hasSufficientSol: boolean | null;
} {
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

  if (params.outputAtaExists === false) {
    const reserve =
      estimatedAtaRentLamports > 0n || inputSolLamports > 0n
        ? params.systemReserveUnit
        : 0n;
    const minimumRequiredLamports =
      estimatedAtaRentLamports +
      params.networkFeeLamports +
      inputSolLamports +
      reserve;
    return {
      estimatedAtaRentLamports,
      minimumRequiredLamports,
      hasSufficientSol:
        params.walletSolLamports === null
          ? null
          : params.walletSolLamports >= minimumRequiredLamports,
    };
  }

  if (params.outputAtaExists === true) {
    const reserve = inputSolLamports > 0n ? params.systemReserveUnit : 0n;
    const minimumRequiredLamports =
      params.networkFeeLamports + inputSolLamports + reserve;
    return {
      estimatedAtaRentLamports,
      minimumRequiredLamports,
      hasSufficientSol:
        params.walletSolLamports === null
          ? null
          : params.walletSolLamports >= minimumRequiredLamports,
    };
  }

  const baseFeeRequired = params.networkFeeLamports + inputSolLamports;
  const minimumRequiredLamports = estimatedAtaRentLamports + baseFeeRequired;
  return {
    estimatedAtaRentLamports,
    minimumRequiredLamports,
    hasSufficientSol:
      params.walletSolLamports === null
        ? null
        : params.walletSolLamports < baseFeeRequired
          ? false
          : null,
  };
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
  readonly inputAtaAddress?: string | null | undefined;
  readonly walletInputTokenBalanceAtomic?: bigint | null | undefined;
  readonly inputAtaFrozen?: boolean | undefined;
  readonly token2022Extensions?:
    | readonly Token2022ExtensionSummary[]
    | undefined;
  readonly createdAtas?: readonly PreflightAtaRequirement[] | undefined;
  readonly estimatedNetworkFeeLamports?: bigint | undefined;
  readonly systemAccountRentExemptLamports?: bigint | undefined;
}): SafeRoutePreflight {
  const networkFeeLamports =
    params.estimatedNetworkFeeLamports ?? BASE_SIGNATURE_FEE_LAMPORTS;
  const systemReserveUnit =
    params.systemAccountRentExemptLamports ??
    SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS;

  const computed =
    params.createdAtas !== undefined
      ? evaluateCreatedAtasPreflight({
          createdAtas: params.createdAtas,
          inputSolLamports:
            params.inputMint === WSOL_MINT
              ? BigInt(params.inputAmountAtomic)
              : 0n,
          networkFeeLamports,
          systemReserveUnit,
          outputAtaAddress: params.outputAtaAddress,
          outputAtaExists: params.outputAtaExists,
          walletSolLamports: params.walletSolLamports,
        })
      : evaluateLegacyOutputAtaPreflight({
          inputMint: params.inputMint,
          inputAmountAtomic: params.inputAmountAtomic,
          outputMint: params.outputMint,
          outputTokenProgram: params.outputTokenProgram,
          outputAtaExists: params.outputAtaExists,
          walletSolLamports: params.walletSolLamports,
          networkFeeLamports,
          systemReserveUnit,
          token2022Extensions: params.token2022Extensions,
        });

  const requiredInputAmountBigInt = BigInt(params.inputAmountAtomic);
  const effectiveInputBalance: bigint | null =
    params.inputMint === WSOL_MINT
      ? params.walletSolLamports
      : (params.walletInputTokenBalanceAtomic ?? null);
  const hasSufficientInputBalance: boolean | null =
    effectiveInputBalance === null
      ? null
      : params.inputAtaFrozen === true
        ? false
        : effectiveInputBalance >= requiredInputAmountBigInt;

  return {
    outputAtaAddress: params.outputAtaAddress,
    outputAtaExists: params.outputAtaExists,
    outputAtaInstructionAdded: params.outputAtaInstructionAdded,
    outputTokenProgram: params.outputTokenProgram,
    walletSolLamports:
      params.walletSolLamports === null
        ? null
        : params.walletSolLamports.toString(),
    ...intermediateRent(
      params.createdAtas ?? [],
      params.inputMint,
      params.outputMint,
    ),
    estimatedAtaRentLamports: computed.estimatedAtaRentLamports.toString(),
    estimatedNetworkFeeLamports: networkFeeLamports.toString(),
    minimumRequiredLamports: computed.minimumRequiredLamports.toString(),
    hasSufficientSol: computed.hasSufficientSol,
    inputAtaAddress:
      params.inputMint === WSOL_MINT ? null : (params.inputAtaAddress ?? null),
    walletInputBalanceAtomic:
      effectiveInputBalance === null ? null : effectiveInputBalance.toString(),
    requiredInputAmountAtomic: params.inputAmountAtomic,
    hasSufficientInputBalance,
  };
}

function intermediateRent(
  accounts: readonly PreflightAtaRequirement[],
  input: string,
  output: string,
) {
  // Both transaction inspectors deduplicate setup instructions by address.
  const intermediateAtasCreated = accounts
    .filter(
      (ata) =>
        ata.takerOwned &&
        ata.exists === false &&
        !ata.closedInTx &&
        ata.mint !== input &&
        ata.mint !== output,
    )
    .map((ata) => ({
      address: ata.associatedToken,
      mint: ata.mint,
      rentLamports: ata.rentExemptLamports.toString(),
    }));
  return {
    intermediateAtasCreated,
    estimatedIntermediateAtaRentLamports: intermediateAtasCreated
      .reduce((sum, ata) => sum + BigInt(ata.rentLamports), 0n)
      .toString(),
  };
}
