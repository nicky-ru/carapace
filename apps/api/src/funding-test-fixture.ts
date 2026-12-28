export function fundingMintRoles(isUsdc: boolean) {
  return isUsdc
    ? { mintAuthority: null, freezeAuthority: null }
    : {
        mintAuthority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj',
        freezeAuthority: '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c',
        extensions: [
          {
            extension: 'permanentDelegate',
            state: { delegate: 'FKyWvdEc677LgDJj7aZaPuq2GAe2RCcdqmk3R2NcoxPC' },
          },
        ],
      };
}
