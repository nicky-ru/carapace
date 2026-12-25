import {
  AccountRole,
  type SignatureBytes,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { VersionedTransaction } from '@solana/web3.js';
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { describe, expect, it, vi } from 'vitest';
import {
  SOLANA_MAINNET_CHAIN,
  encodeBase64Bytes,
  extractTransactionSignature,
  resolveWalletTransactionCapability,
  signCompiledTransactionBytes,
  subscribeWalletFeatureChanges,
} from './wallet-standard.js';

const PAYER = '11111111111111111111111111111111';
const BLOCKHASH_A = '11111111111111111111111111111111';
const BLOCKHASH_B = '4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw';

function compileTestTx(version: 0 | 1, recentBlockhash: string) {
  const payer = address(PAYER);
  const ix = {
    programAddress: address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    accounts: [{ address: payer, role: AccountRole.READONLY_SIGNER }],
    data: new TextEncoder().encode('carapace-test'),
  };
  if (version === 1) {
    return pipe(
      createTransactionMessage({ version: 1 }),
      (tx) => setTransactionMessageFeePayer(payer, tx),
      (tx) =>
        setTransactionMessageLifetimeUsingBlockhash(
          {
            blockhash: blockhash(recentBlockhash),
            lastValidBlockHeight: 100n,
          },
          tx,
        ),
      (tx) => appendTransactionMessageInstructions([ix], tx),
      (tx) =>
        setTransactionMessageConfig(
          {
            computeUnitLimit: 180_000,
            loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
            priorityFeeLamports: 1_000n,
          },
          tx,
        ),
      compileTransaction,
    );
  }
  return pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(payer, tx),
    (tx) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(recentBlockhash),
          lastValidBlockHeight: 100n,
        },
        tx,
      ),
    (tx) => appendTransactionMessageInstructions([ix], tx),
    compileTransaction,
  );
}

function buildUnsignedTx(params: {
  readonly version: 0 | 1;
  readonly recentBlockhash: string;
}): { readonly base64: string; readonly bytes: Uint8Array } {
  const compiled = compileTestTx(params.version, params.recentBlockhash);
  const bytes = new Uint8Array(getTransactionEncoder().encode(compiled));
  return { base64: getBase64EncodedWireTransaction(compiled), bytes };
}

function buildSignedTxBytes(params: {
  readonly version: 0 | 1;
  readonly recentBlockhash: string;
  readonly fillByte: number;
}): Uint8Array {
  const payer = address(PAYER);
  const compiled = compileTestTx(params.version, params.recentBlockhash);
  const signed = {
    ...compiled,
    signatures: {
      [payer]: new Uint8Array(64).fill(params.fillByte) as SignatureBytes,
    },
  };
  return new Uint8Array(getTransactionEncoder().encode(signed));
}

function makeWalletAccount(
  overrides: Partial<WalletAccount> = {},
): WalletAccount {
  return {
    address: PAYER,
    publicKey: new Uint8Array(32).fill(1),
    chains: [SOLANA_MAINNET_CHAIN],
    features: ['solana:signTransaction'],
    ...overrides,
  };
}

function makeStandardWallet(params: {
  readonly versions: readonly ('legacy' | 0 | 1)[];
  readonly account?: WalletAccount;
  readonly signTransaction?: (...args: unknown[]) => Promise<unknown>;
  readonly onChange?: (listener: () => void) => () => void;
}): Wallet {
  return {
    version: '1.0.0',
    name: 'Phantom',
    icon: 'data:image/png;base64,',
    chains: [SOLANA_MAINNET_CHAIN],
    accounts: [params.account ?? makeWalletAccount()],
    features: {
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: params.versions,
        signTransaction:
          params.signTransaction ??
          (async () => [{ signedTransaction: new Uint8Array() }]),
      },
      'standard:events': {
        version: '1.0.0',
        on: (_event: string, listener: () => void) =>
          params.onChange ? params.onChange(listener) : () => undefined,
      },
    },
  } as unknown as Wallet;
}

describe('wallet-standard capability detection and direct signing', () => {
  it('selects v1 only when Wallet Standard account, mainnet chain, and feature all support v1', () => {
    const v1Adapter = {
      standard: true as const,
      wallet: makeStandardWallet({ versions: ['legacy', 0, 1] }),
    };
    expect(resolveWalletTransactionCapability(v1Adapter, PAYER)).toEqual({
      transactionVersion: 1,
      source: 'wallet-standard',
      canSign: true,
    });

    const v0OnlyAdapter = {
      standard: true as const,
      wallet: makeStandardWallet({ versions: ['legacy', 0] }),
    };
    expect(resolveWalletTransactionCapability(v0OnlyAdapter, PAYER)).toEqual({
      transactionVersion: 0,
      source: 'wallet-standard',
      canSign: true,
    });

    const wrongChainAdapter = {
      standard: true as const,
      wallet: makeStandardWallet({
        versions: ['legacy', 0, 1],
        account: makeWalletAccount({ chains: ['solana:devnet'] }),
      }),
    };
    expect(
      resolveWalletTransactionCapability(wrongChainAdapter, PAYER),
    ).toEqual({
      transactionVersion: 0,
      source: 'wallet-standard',
      canSign: true,
    });

    const legacyAdapter = {
      signTransaction: async (tx: VersionedTransaction) => tx,
    };
    expect(resolveWalletTransactionCapability(legacyAdapter, PAYER)).toEqual({
      transactionVersion: 0,
      source: 'legacy-adapter',
      canSign: true,
    });
  });

  it('subscribes to standard:events change notifications', () => {
    const listeners: Array<() => void> = [];
    const unsubscribe = vi.fn();
    const adapter = {
      standard: true as const,
      wallet: makeStandardWallet({
        versions: [0, 1],
        onChange: (cb) => {
          listeners.push(cb);
          return unsubscribe;
        },
      }),
    };
    const onChange = vi.fn();
    const off = subscribeWalletFeatureChanges(adapter, onChange);
    listeners[0]?.();
    expect(onChange).toHaveBeenCalledTimes(1);
    off();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('calls Wallet Standard directly for v1 and preserves wallet-refreshed bytes unchanged', async () => {
    const unsignedV1 = buildUnsignedTx({
      version: 1,
      recentBlockhash: BLOCKHASH_A,
    });
    const refreshedSignedV1 = buildSignedTxBytes({
      version: 1,
      recentBlockhash: BLOCKHASH_B,
      fillByte: 9,
    });
    const expectedSig = extractTransactionSignature(refreshedSignedV1);
    const signMock = vi.fn(
      async (input: { chain: string; transaction: Uint8Array }) => {
        expect(input.chain).toBe(SOLANA_MAINNET_CHAIN);
        expect(input.transaction).toEqual(unsignedV1.bytes);
        return [{ signedTransaction: refreshedSignedV1 }];
      },
    );
    const adapter = {
      standard: true as const,
      wallet: makeStandardWallet({
        versions: ['legacy', 0, 1],
        signTransaction: signMock as unknown as (
          ...args: unknown[]
        ) => Promise<unknown>,
      }),
    };

    const result = await signCompiledTransactionBytes({
      adapter,
      publicKeyBase58: PAYER,
      transactionVersion: 1,
      unsignedTransactionBase64: unsignedV1.base64,
    });

    expect(signMock).toHaveBeenCalledTimes(1);
    expect(result.signedBytes).toEqual(refreshedSignedV1);
    expect(result.signedBase64).toBe(encodeBase64Bytes(refreshedSignedV1));
    expect(result.signature).toBe(expectedSig);
  });

  it('extracts signatures from signed v0 bytes via legacy adapter fallback', async () => {
    const unsignedV0 = buildUnsignedTx({
      version: 0,
      recentBlockhash: BLOCKHASH_A,
    });
    const fakeSigned = buildSignedTxBytes({
      version: 0,
      recentBlockhash: BLOCKHASH_A,
      fillByte: 5,
    });
    const legacySignTransaction = vi.fn(async () =>
      VersionedTransaction.deserialize(fakeSigned),
    );
    const result = await signCompiledTransactionBytes({
      adapter: { signTransaction: legacySignTransaction },
      publicKeyBase58: PAYER,
      transactionVersion: 0,
      unsignedTransactionBase64: unsignedV0.base64,
      legacySignTransaction,
    });

    expect(legacySignTransaction).toHaveBeenCalledTimes(1);
    expect(result.signature).toBe(extractTransactionSignature(fakeSigned));
  });
});
