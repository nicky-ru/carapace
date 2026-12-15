export const REDACTED_UNTRUSTED_LABEL = '[REDACTED_UNTRUSTED_LABEL]';

const SYMBOL_ALLOWLIST_RE = /^[A-Za-z0-9._\-$]{1,16}$/;
const NAME_ALLOWLIST_RE = /^[A-Za-z0-9 ._\-/$()]{1,40}$/;
const INJECTION_DELIMITER_RE =
  /```|<\/?(?:system|assistant|user|instructions|tool_call|untrusted_metadata)\b[^>]*>|ignore\s+(?:all\s+)?previous|override\s+verdict|set\s+verdict\s+to\s+execute|verdict\s*:\s*execute/i;
const INJECTION_DELIMITER_GLOBAL_RE = new RegExp(
  INJECTION_DELIMITER_RE.source,
  'gi',
);

export interface TokenMetadataInput {
  readonly symbol: string | null;
  readonly name: string | null;
  readonly gtVerified: boolean;
  readonly poolName?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly websites?: readonly string[] | undefined;
  readonly socials?: Readonly<Record<string, string | null>> | undefined;
  readonly handles?: readonly string[] | undefined;
}

export interface QuarantinedTokenMetadata {
  readonly symbol: string | null;
  readonly name: string | null;
  readonly poolName: string | null;
  readonly gtVerified: boolean;
  readonly metadataQuarantined: boolean;
  readonly description: string | null;
  readonly websites: readonly string[];
  readonly socials: Readonly<Record<string, string | null>>;
  readonly handles: readonly string[];
}

function isUnsafeControlOrBidiCode(code: number): boolean {
  return (
    code < 32 ||
    code === 127 ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2060 ||
    code === 0xfeff ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function hasUnsafeControlOrBidi(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    if (isUnsafeControlOrBidiCode(raw.charCodeAt(i))) {
      return true;
    }
  }
  return false;
}

function findAnsiCsiEnd(raw: string, startEscIndex: number): number | null {
  if (raw[startEscIndex + 1] !== '[') {
    return null;
  }
  let idx = startEscIndex + 2;
  while (idx < raw.length) {
    const ch = raw[idx] ?? '';
    if ((ch >= '0' && ch <= '9') || ch === ';') {
      idx++;
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      return idx;
    }
    return null;
  }
  return null;
}

function stripAnsiAndControls(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x1b) {
      const csiEnd = findAnsiCsiEnd(raw, i);
      if (csiEnd !== null) {
        out += ' ';
        i = csiEnd;
        continue;
      }
    }
    if (isUnsafeControlOrBidiCode(code)) {
      out += code < 32 || code === 127 ? ' ' : '';
    } else {
      out += raw[i] ?? '';
    }
  }
  return out;
}

function sanitizeStrictLabel(
  raw: string | null | undefined,
  allowlistRe: RegExp,
): string | null {
  if (!raw || raw.trim().length === 0) return null;
  if (hasUnsafeControlOrBidi(raw) || INJECTION_DELIMITER_RE.test(raw)) {
    return REDACTED_UNTRUSTED_LABEL;
  }
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!allowlistRe.test(normalized)) {
    return REDACTED_UNTRUSTED_LABEL;
  }
  return normalized;
}

function sanitizeFreeText(
  raw: string | null | undefined,
  maxLength: number,
): string | null {
  if (!raw) return null;
  const cleaned = stripAnsiAndControls(raw)
    .replace(INJECTION_DELIMITER_GLOBAL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
        !parsed.password &&
        parsed.port === ''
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
  const symbol = sanitizeStrictLabel(input.symbol, SYMBOL_ALLOWLIST_RE);
  const name = sanitizeStrictLabel(input.name, NAME_ALLOWLIST_RE);

  if (input.gtVerified !== true) {
    return {
      symbol,
      name,
      poolName: null,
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
      const cleanKey = sanitizeFreeText(key, 32);
      if (cleanKey) {
        sanitizedSocials[cleanKey] = sanitizeFreeText(value, 128);
      }
    }
  }

  return {
    symbol,
    name,
    poolName: sanitizeFreeText(input.poolName, 64),
    gtVerified: true,
    metadataQuarantined: false,
    description: sanitizeFreeText(input.description, 240),
    websites: sanitizeHttpsWebsites(input.websites),
    socials: sanitizedSocials,
    handles: (input.handles ?? [])
      .map((handle) => sanitizeFreeText(handle, 64))
      .filter((handle): handle is string => handle !== null),
  };
}
