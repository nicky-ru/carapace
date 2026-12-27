# Carapace — DESIGN.md v2.1 (`C4: Obsidian Gate & Swiss Spec — Deslopped Contract`)

> **Format Standard:** Plain-text UI contract written directly for AI coding agents (React + Vite + TypeScript in `apps/web`). **Supersedes:** `DESIGN.md` v2 (`C4: Obsidian Gate & Swiss Spec` pre-deslop), removing rainbow gradients, eyebrows, zero-padded numbering, all-caps UI labels, middot separators, colored left borders, redundant marketing strips, and fabricated meters. **Core Goal:** Keep the live deterministic Pre-Sign Guard workbench above the fold, scannable, verifiable, and minimal while preserving Carapace's stark monochrome identity and mandatory CoinGecko/GeckoTerminal attribution.

---

## 1. Aesthetic Direction & Deslop Contract

**Visual Identity:** *Swiss Architectural Technical Spec meets Matte Obsidian Hardware Firewall.* Carapace is non-custodial pre-trade security infrastructure. Surfaces stay strictly flat and monochrome (`#EFEFEF` paper and `#09090B` obsidian), with semantic color reserved exclusively for verdict and exception meaning.

### The Polarity (Two Monochrome Surfaces + Semantic Meaning Only)

1. **Light Pole — Architectural Paper (`#EFEFEF`):** Used for technical copy, inputs, tables, and the live Pre-Sign Guard audit sheet. Pitch-black ink (`#000000`), `1px` hairline dividers (`#C8C8CC`), zero boxed card grids, zero drop shadows.
2. **Dark Pole — Obsidian Vault (`#09090B`):** Used for high-impact visual zones (Hero firewall gate artwork frame and MCP/HTTP integration band). Stark `#FAFAFA` ink and `#141418` elevated surfaces.
3. **Color for Meaning Only:** Reserve green (`--v-execute-*`), amber (`--v-caution-*`), blue (`--v-stale-*`), crimson (`--v-block-*`), and zinc (`--v-nopool-*`) strictly for verdicts, warning/error notices, and exception badges (`Fail`, `Warn`, `Replay`, `Demo fallback`). Never use rainbow gradients, glows, or decorative tints.

### Hard Anti-Slop Bans (CI / Design Review Reject)

- **NO Tailwind default slate/teal palettes:** Never use `#0D9488`, `#F4F7F9`, `#0F172A`, `#CBD5E1`, or pastel pill washes.
- **NO Gradients, Shadows, Blur, or Glassmorphism:** `box-shadow: none` globally. No `backdrop-filter: blur()`, `linear-gradient()`, `repeating-linear-gradient()`, or `border-image`.
- **NO Rounded SaaS Card Grids:** Maximum border-radius is `2px` (prefer `0px` for panels, tables, buttons, inputs, and popovers). Separate content with `1px` horizontal rules and spacing, never nested boxes.
- **NO Colored Left Accent Borders:** Never use `border-left` / `border-inline-start` of `2px+` as an accent. Use a `2px` top border (`border-block-start`) on semantic verdict bands or flat tinted surfaces.
- **NO Eyebrows, Zero-Padded Numbering, or All Caps:** Never add kicker eyebrows, `01`/`02`/`03` labels, or CSS `text-transform: uppercase`. Write plain, literal sentence case. (`SCREAMING_SNAKE_CASE` protocol identifiers like `BLOCK_RISK` and `HIGH_SLIPPAGE` remain literal machine values.)
- **NO Separator Characters in UI Copy:** Never join words with `·` or `|` in UI text. Use flex/grid gaps, table columns, or natural punctuation.
- **NO Decorative Icons, Sparkles, Pulsing Dots, or Emojis:** Use brand logos (`GitHub`, `Carapace`, unmodified CoinGecko) and functional stroke icons (`Search`, `Wallet`, `Copy`, `Check`, `Close`) only.
- **NO Default-Case Badges:** Render pills only for exceptions (`Fail`, `Warn`, `Replay`, `Demo fallback`), never for `Pass`, `Live`, row counts, or plain metadata.
- **NO Fabricated Metrics or Repeated Facts:** Do not draw hardcoded meter bars, invent placeholder stats, or repeat facts across sections. Keep one filled primary button per view.

---

## 2. Design Tokens (`apps/web/src/styles/tokens.css`)

Do not hardcode hex values inside React components. Consume only these CSS custom properties.

```css
/* ============================================================================
   CARAPACE DESIGN TOKENS — v2.1: OBSIDIAN GATE & SWISS SPEC (DESLOPPED)
   Rules: 0px-2px radius, zero shadows, zero gradients, monochrome + meaning
   ============================================================================ */

:root {
  /* Light Pole — Architectural Spec Sheet */
  --surface-paper: #efefef;
  --surface-paper-alt: #e6e6e8;
  --surface-white: #ffffff;
  --rule-light: #c8c8cc;
  --rule-strong: #111113;

  /* Dark Pole — Obsidian Hardware Vault */
  --surface-obsidian: #09090b;
  --surface-obsidian-alt: #141418;
  --rule-dark: #27272a;

  /* Scrollbar Tokens (>= 3:1 contrast against track) */
  --scrollbar-thumb-light: #71717a;
  --scrollbar-track-light: #e6e6e8;
  --scrollbar-thumb-dark: #a1a1aa;
  --scrollbar-track-dark: #141418;

  /* Ink Hierarchy */
  --ink-black: #000000;
  --ink-body: #18181b;
  --ink-muted: #52525b;
  --ink-on-dark: #fafafa;
  --ink-on-dark-muted: #a1a1aa;

  /* Primary Interactive CTA (Stark Monochrome Inversion) */
  --cta-bg: #000000;
  --cta-ink: #ffffff;
  --cta-hover-bg: #27272a;

  /* Semantic Verdict Ink & Surfaces (Color for meaning only) */
  --v-execute-ink: #047857;
  --v-execute-bg: #e6f4ee;
  --v-caution-ink: #a16207;
  --v-caution-bg: #f6f0df;
  --v-stale-ink: #0369a1;
  --v-stale-bg: #e5f0f7;
  --v-block-ink: #b91c1c;
  --v-block-bg: #f7e6e8;
  --v-nopool-ink: #3f3f46;
  --v-nopool-bg: #e4e4e7;

  /* Typography */
  --font-display: "Archivo Black", "Plus Jakarta Sans", system-ui, sans-serif;
  --font-sans: "Inter", system-ui, -apple-system, sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

  /* Geometry */
  --radius-none: 0px;
  --radius-sharp: 2px;
  --container-max: 1240px;
}
```

---

## 3. Typography Rules (Sentence-Case Hierarchy + Strict Monospace)

Loaded locally via `@fontsource`:

- **Display (`--font-display`):** `Archivo Black` (`400`), **sentence case** (never forced uppercase).
- **UI & Prose (`--font-sans`):** `Inter` (`400, 500, 600`) for all prose, section titles, buttons, tabs, menus, form labels, table headers, and error text. Keep font weight constant on tab selection to prevent layout shift.
- **Literal Machine Text (`--font-mono`):** `IBM Plex Mono` (`400, 500, 600`) strictly for mints, hashes, code snippets, tool names, endpoints, `SCREAMING_SNAKE_CASE` reason codes, and `.mono-tabular` numeric figures (`font-variant-numeric: tabular-nums`).

| Role | Font | Size (Desktop -> Mobile) | Weight | Case |
| --- | --- | --- | --- | --- |
| **Hero Title** | `--font-display` | `42px` -> `28px` | `400` | Sentence case |
| **Section Title** | `--font-display` | `30px` -> `22px` | `400` | Sentence case |
| **Verdict / Score** | `--font-display` / `--font-mono` | `32px` -> `24px` / `38px` -> `26px` | `400` / `600` | Literal verdict / Tabular |
| **UI Labels / Tabs / Headers** | `--font-sans` | `12px–14px` | `500` | Sentence case |
| **Body Copy** | `--font-sans` | `14px–15px` | `400` | Sentence case |
| **Code / Mints / Flags** | `--font-mono` | `11px–13px` | `500` | Literal |

---

## 4. Core UI Primitives & Chart Standard

1. **Hairline Spec Table (`.spec-table`):** Borderless table directly on `--surface-paper` with a `2px solid var(--rule-strong)` header rule and `1px solid var(--rule-light)` row dividers. Every row is full-row clickable via a stretched evidence link (`↗` cue visible before hover), renders plain `Pass` text for passing checks and `StatusPill` only for `Warn`/`Fail`, and caps long lists with `Show more`.
2. **Verdict Band (`.c-verdict`):** Flat semantic background with a `2px` top semantic border (`border-block-start`), literal verdict code, single mint address, headline, reason code chips, and tabular risk score. Supports layout-matched loading skeletons to prevent shift.
3. **Native Popover Toggletip (`.c-toggletip`):** Small `?` button triggering `popover="hint"` (`interestfor` + `popovertarget` + `popovertargetaction="show"` with a `beforetoggle` Safari fallback) to move secondary explanations out of inline walls of text.
4. **Styled Inner Scrollbars:** All scrollable inner containers (`#suggestions`, `.table-wrapper`, `.terminal-pre`) use `scrollbar-width: thin`, `scrollbar-color` with `>= 3:1` thumb/track contrast, and a legacy `@supports not (scrollbar-color: auto)` `::-webkit-scrollbar` fallback.
5. **Chart Standard (for future telemetry plots):** Draw charts with straight line segments, square point marks, and always display isolated single points.

---

## 5. Page Architecture & URL State

Order is optimized so the Hero and live Pre-Sign Guard workbench appear above the fold on a `1280×800` laptop:

1. **Sticky Header (`52px`):** Carapace logo mark + wordmark; compact links (`Guard`, `MCP & API`, `GitHub` with monochrome logo) visible on all viewports. No live mode badge or duplicate CTA.
2. **Compact Hero (`#top`):** Sentence-case title, concise value proposition, outline links (`Add MCP server`, `Jump to guard`), single plain custody line, and framed `/media/carapace-gate.webp` artwork on `--surface-obsidian` (no telemetry bar or rail).
3. **Pre-Sign Guard Workbench (`#guard`):**
   - Tight control bar (`Buy`/`Sell`, `Live`/`Replay`, equal-width toggles, `Connect wallet`) directly above the form inputs.
   - Token combobox, amount input with single unit label, and the sole filled primary button (`Check swap`).
   - Quick USDC presets with a funding `?` toggletip, wallet USDC balance only when connected, inline error alerts only on invalid/insufficient/catalog-failure states, and compact example presets.
   - Audit result: `VerdictBanner` (with unified loading skeleton), 4-cell borderless `KpiStrip` (wrapping metadata, zero `·`), mandatory unmodified CoinGecko API logo + CoinGecko/GeckoTerminal UTM attribution bar, `SniperChecksTable` (clickable rows, `Show more`), `Summary` (`SynthesisPanel` with plain LLM cost text and capped sources), and `Swap & audit receipt` (`SafeRoutePanel` with concise Replay empty state, `?` toggletips, and Live unsigned tx controls).
4. **Agent Integration Band (`#integrate`, `--surface-obsidian`):** Plain heading (`Integrate via MCP or HTTP`), discovery links (`/llms.txt`, `/openapi.json`, `/SKILL.md`, `agent-registration.json`), tabbed code viewer (`MCP`, `HTTP cURL`, `JSON verdict`) with constant-weight tabs, fixed-width copy feedback, and flex-gap footer listing tools and endpoint.
5. **Compact Single-Row Footer:** `Carapace`, `MIT Open Core`, outline `GitHub` and `Pilot inquiry: @sea_of_zhou` links. No duplicate discovery links.

**URL State Sync:** Tabs and workbench filters (`mint`, `mode`, `side`, `amount`, `tab`) sync cleanly with the URL query string via `window.history.replaceState` (omitting defaults so `/` stays clean) so views are shareable and survive refresh.

---

## 6. Assets & Visual QA Checklist

1. **Media Assets:** Keep `apps/web/public/media/carapace-gate.webp` and official unmodified CoinGecko logo (`apps/web/public/brand/coingecko-api-logo.png`).
2. **Mechanical Regression Checks (`apps/web/src/design-v2.test.ts`):** Enforces monochrome/scrollbar tokens, zero v1 colors/shadows/blur/rounded SaaS cards, zero `linear-gradient`, zero `text-transform: uppercase`, zero `2px+` left accent borders, zero hardcoded hex colors in `.tsx`, zero banned copy, and zero `·` separators in `.tsx`.
3. **Verify Gates:** Run `pnpm verify` (`biome check .`, `pnpm -r typecheck`, `vitest run`, `knip`, `jscpd .`) and `pnpm build`. Inspect `1280×800` and `390×844` for zero horizontal overflow, above-the-fold workbench visibility, one filled primary button per view, and clean console output.