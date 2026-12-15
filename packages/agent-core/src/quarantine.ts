export interface TokenMetadataInput {
  readonly symbol: string | null;
  readonly name: string | null;
  readonly gtVerified: boolean;
  readonly description?: string | null | undefined;
  readonly websites?: readonly string[] | undefined;
  readonly socials?: Readonly<Record<string, string | null>> | undefined;
  readonly handles?: readonly string[] | undefined;
}

export interface QuarantinedTokenMetadata {
  readonly symbol: string | null;
  readonly name: string | null;
  readonly gtVerified: boolean;
  readonly metadataQuarantined: boolean;
  readonly description: string | null;
  readonly websites: readonly string[];
  readonly socials: Readonly<Record<string, string | null>>;
  readonly handles: readonly string[];
}

function stripControlChars(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    out += code < 32 || code === 127 ? ' ' : ch;
  }
  return out;
}

function sanitizeLabel(
  raw: string | null | undefined,
  maxLength: number,
): string | null {
  if (!raw) return null;
  const cleaned = stripControlChars(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLength);
}

function sanitizeHttpsWebsites(
  websites: readonly string[] | undefined,
): string[] {
  if (!websites) return [];
  const clean: string[] = [];
  for (const item of websites) {
    try {
      const parsed = new URL(item);
      if (
        parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password
      ) {
        clean.push(parsed.toString());
      }
    } catch {
      // Ignore malformed website entries
    }
  }
  return clean;
}

export function quarantineMetadata(
  input: TokenMetadataInput,
): QuarantinedTokenMetadata {
  const symbol = sanitizeLabel(input.symbol, 24);
  const name = sanitizeLabel(input.name, 64);

  if (input.gtVerified !== true) {
    return {
      symbol,
      name,
      gtVerified: false,
      metadataQuarantined: true,
      description: null,
      websites: [],
      socials: {},
      handles: [],
    };
  }

  const sanitizedSocials: Record<string, string | null> = {};
  if (input.socials) {
    for (const [key, value] of Object.entries(input.socials)) {
      const cleanKey = sanitizeLabel(key, 32);
      if (cleanKey) {
        sanitizedSocials[cleanKey] = sanitizeLabel(value, 128);
      }
    }
  }

  return {
    symbol,
    name,
    gtVerified: true,
    metadataQuarantined: false,
    description: sanitizeLabel(input.description, 400),
    websites: sanitizeHttpsWebsites(input.websites),
    socials: sanitizedSocials,
    handles: (input.handles ?? [])
      .map((handle) => sanitizeLabel(handle, 64))
      .filter((handle): handle is string => handle !== null),
  };
}
