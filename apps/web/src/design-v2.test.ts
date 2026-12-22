import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (
      /\.(ts|tsx|css)$/.test(entry.name) &&
      !entry.name.endsWith('.test.ts')
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

const BANNED_V1_TOKENS: readonly RegExp[] = [
  /rounded-md/i,
  /rounded-lg/i,
  /\bshadow-[a-z0-9]/i,
  /backdrop-filter/i,
  /#0d9488/i,
  /#f4f7f9/i,
  /#0f172a/i,
  /#cbd5e1/i,
];

const BANNED_UI_COPY: readonly RegExp[] = [
  /\bTidepool\b/i,
  /\bUnichain\b/i,
  /\bReactive Network\b/i,
  /\bMirroredB20Venue\b/i,
  /\bHermitTreasury\b/i,
  /\bdeposit\b/i,
  /\bvault\b/i,
  /\bwithdraw\b/i,
  /\byield\b/i,
  /\bstake\b/i,
  /\bdegen\b/i,
];

describe('DESIGN.md v2 (C4: Obsidian Gate & Swiss Spec) contract', () => {
  it('defines monochrome v2 tokens and 2px Solana spectrum hairlines in tokens.css', () => {
    const tokens = readFileSync(
      path.join(SRC_DIR, 'styles', 'tokens.css'),
      'utf8',
    ).toLowerCase();

    for (const required of [
      '--surface-paper: #efefef',
      '--surface-obsidian: #09090b',
      '--ink-black: #000000',
      '#9945ff',
      '#00c2ff',
      '#14f195',
      '--font-display:',
      '--font-sans:',
      '--font-mono:',
    ]) {
      expect(tokens).toContain(required);
    }
  });

  it('contains zero v1 slate/teal colors, rounded SaaS card classes, shadows, or blur', () => {
    const files = collectSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const pattern of BANNED_V1_TOKENS) {
        expect(
          pattern.test(content),
          `${path.relative(SRC_DIR, file)} matched banned v1 pattern ${pattern}`,
        ).toBe(false);
      }
    }
  });

  it('keeps TSX components free of hardcoded hex colors and banned copy', () => {
    const tsxFiles = collectSourceFiles(SRC_DIR).filter((file) =>
      file.endsWith('.tsx'),
    );
    expect(tsxFiles.length).toBeGreaterThan(0);

    for (const file of tsxFiles) {
      const content = readFileSync(file, 'utf8');
      expect(
        /#[0-9a-fA-F]{3,8}\b/.test(content),
        `${path.relative(SRC_DIR, file)} contains a hardcoded hex color`,
      ).toBe(false);
      for (const pattern of BANNED_UI_COPY) {
        expect(
          pattern.test(content),
          `${path.relative(SRC_DIR, file)} matched banned UI copy ${pattern}`,
        ).toBe(false);
      }
    }
  });
});
