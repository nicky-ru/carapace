import {
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';
import {
  SolanaSignTransaction,
  type SolanaSignTransactionFeature,
} from '@solana/wallet-standard-features';
import { VersionedTransaction } from '@solana/web3.js';
import type {
  IdentifierString,
  Wallet,
  WalletAccount,
} from '@wallet-standard/base';

export const SOLANA_MAINNET_CHAIN = 'solana:mainnet' as const;
const STANDARD_EVENTS_FEATURE = 'standard:events';

export interface StandardWalletAdapterLike {
  readonly standard?: boolean | undefined;
  readonly wallet?: Wallet | undefined;
  readonly signTransaction?:
    | ((tx: VersionedTransaction) => Promise<VersionedTransaction>)
    | undefined;
}

export interface WalletTransactionCapability {
  readonly transactionVersion: 0 | 1;
  readonly source: 'wallet-standard' | 'legacy-adapter' | 'none';
  readonly canSign: boolean;
}

interface SignedTransactionBytesResult {
  readonly signedBytes: Uint8Array;
  readonly signedBase64: string;
  readonly signature: string;
}

interface StandardEventsLike {
  readonly on?: (
    event: string,
    listener: () => void,
  ) => (() => void) | undefined;
}

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function isStandardWalletAdapter(
  adapter: StandardWalletAdapterLike | null | undefined,
): adapter is StandardWalletAdapterLike & {
  readonly standard: true;
  readonly wallet: Wallet;
} {
  return (
    adapter !== null &&
    adapter !== undefined &&
    adapter.standard === true &&
    typeof adapter.wallet === 'object' &&
    adapter.wallet !== null
  );
}

function getSignTransactionFeature(wallet: Wallet) {
  const features = wallet.features as Partial<SolanaSignTransactionFeature>;
  return features[SolanaSignTransaction];
}

function findMatchingAccount(
  accounts: readonly WalletAccount[],
  publicKeyBase58: string | null | undefined,
): WalletAccount | null {
  if (publicKeyBase58) {
    return accounts.find((acc) => acc.address === publicKeyBase58) ?? null;
  }
  return accounts[0] ?? null;
}

export function resolveWalletTransactionCapability(
  adapter: StandardWalletAdapterLike | null | undefined,
  publicKeyBase58?: string | null | undefined,
): WalletTransactionCapability {
  if (!adapter) {
    return {
      transactionVersion: 0,
      source: 'none',
      canSign: false,
    };
  }

  if (isStandardWalletAdapter(adapter)) {
    const signFeature = getSignTransactionFeature(adapter.wallet);
    const account = findMatchingAccount(
      adapter.wallet.accounts,
      publicKeyBase58,
    );
    const canSign = Boolean(
      signFeature?.signTransaction &&
        account &&
        account.features.includes(SolanaSignTransaction),
    );
    const supportsMainnet = Boolean(
      account?.chains.includes(SOLANA_MAINNET_CHAIN),
    );
    const supportsV1 =
      canSign &&
      supportsMainnet &&
      Boolean(signFeature?.supportedTransactionVersions.includes(1));

    return {
      transactionVersion: supportsV1 ? 1 : 0,
      source: 'wallet-standard',
      canSign,
    };
  }

  return {
    transactionVersion: 0,
    source: 'legacy-adapter',
    canSign: typeof adapter.signTransaction === 'function',
  };
}

export function subscribeWalletFeatureChanges(
  adapter: StandardWalletAdapterLike | null | undefined,
  onChange: () => void,
): () => void {
  if (!isStandardWalletAdapter(adapter)) {
    return () => undefined;
  }
  const features = adapter.wallet.features as Record<string, unknown>;
  const eventsFeature = features[STANDARD_EVENTS_FEATURE] as
    | StandardEventsLike
    | undefined;
  if (!eventsFeature || typeof eventsFeature.on !== 'function') {
    return () => undefined;
  }
  const unsubscribe = eventsFeature.on('change', onChange);
  return typeof unsubscribe === 'function' ? unsubscribe : () => undefined;
}

export function extractTransactionSignature(signedBytes: Uint8Array): string {
  const decoded = getTransactionDecoder().decode(signedBytes);
  return getSignatureFromTransaction(decoded);
}

export async function signCompiledTransactionBytes(params: {
  readonly adapter: StandardWalletAdapterLike | null | undefined;
  readonly publicKeyBase58: string;
  readonly transactionVersion: 0 | 1;
  readonly unsignedTransactionBase64: string;
  readonly legacySignTransaction?:
    | ((tx: VersionedTransaction) => Promise<VersionedTransaction>)
    | undefined;
}): Promise<SignedTransactionBytesResult> {
  const txBytes = decodeBase64Bytes(params.unsignedTransactionBase64);

  if (isStandardWalletAdapter(params.adapter)) {
    const signFeature = getSignTransactionFeature(params.adapter.wallet);
    const account = findMatchingAccount(
      params.adapter.wallet.accounts,
      params.publicKeyBase58,
    );
    if (
      !signFeature?.signTransaction ||
      !account ||
      !account.features.includes(SolanaSignTransaction)
    ) {
      throw new Error(
        'Connected wallet does not support Wallet Standard solana:signTransaction for this account.',
      );
    }

    // Call Wallet Standard directly so v1 bytes never pass through @solana/web3.js VersionedTransaction.deserialize
    const outputs = await signFeature.signTransaction({
      account,
      chain: SOLANA_MAINNET_CHAIN as IdentifierString,
      transaction: txBytes,
    });
    const first = outputs[0];
    if (!first || first.signedTransaction.byteLength === 0) {
      throw new Error('Wallet did not return a signed transaction.');
    }
    const signedBytes = new Uint8Array(first.signedTransaction);
    return {
      signedBytes,
      signedBase64: encodeBase64Bytes(signedBytes),
      signature: extractTransactionSignature(signedBytes),
    };
  }

  if (params.transactionVersion === 1) {
    throw new Error(
      'Connected wallet adapter does not support Solana v1 transactions.',
    );
  }
  const legacySign =
    params.legacySignTransaction ?? params.adapter?.signTransaction;
  if (!legacySign) {
    throw new Error(
      'This wallet cannot sign in the browser. Connect Phantom or Solflare and try again.',
    );
  }

  const transaction = VersionedTransaction.deserialize(txBytes);
  const signed = await legacySign(transaction);
  const signedBytes = new Uint8Array(signed.serialize());
  return {
    signedBytes,
    signedBase64: encodeBase64Bytes(signedBytes),
    signature: extractTransactionSignature(signedBytes),
  };
}
