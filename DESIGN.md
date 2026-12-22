# Carapace — DESIGN.md v2 (`C4: Obsidian Gate & Swiss Spec`)

> **Format Standard:** Plain-text UI contract written directly for AI coding agents (React + Vite + TypeScript in `apps/web`). **Replaces:** `DESIGN.md` v1 (`C3: Pelagic Chartroom`), which drifted toward generic Tailwind slate/teal SaaS styling. **Core Goal:** Convert **human agent operators and Solana bot developers** into trusting and integrating Carapace (MCP / HTTP API / Pilot) while keeping the live deterministic Pre-Sign Guard workbench fast, crisp, and verifiable.

---

## 1. Aesthetic Direction & Anti-Slop Mandate

**Visual Identity:** *Swiss Architectural Technical Spec meets Matte Obsidian Hardware Firewall.* Carapace is non-custodial pre-trade security infrastructure. It should look like a machined hardware spec sheet—stark, monochrome, high-contrast, and engineered—never like a pastel SaaS dashboard or a neon crypto degen app.

### The Polarity (Two Monochrome Surfaces + One Razor Accent)

1. **Light Pole — Architectural Paper (`#EFEFEF`):** Used for technical copy, tables, pricing, and the live Pre-Sign Guard audit sheet. Pure pitch-black ink (`#000000`), `1px` hairline horizontal dividers (`#C8C8CC`), **zero boxed cards, zero drop shadows**.
2. **Dark Pole — Obsidian Vault (`#09090B`):** Used for high-impact visual proof zones (Hero visual container, 3D Firewall Gate, MCP terminal snippet, and Pilot CTA band). Stark `#FFFFFF` ink and `#141418` machined surfaces.
3. **The Rationed Accent — Solana Spectrum Hairline (`2px`):** `linear-gradient(90deg, #9945FF 0%, #00C2FF 50%, #14F195 100%)`. Used **exclusively** as a razor-thin `2px` structural rule (table header underline, vertical edge next to calibration ticks, or active workbench indicator). **Never** use this gradient as a button fill, card background, or text glow.

### Hard Anti-Slop Bans (CI / Design Review Reject)

- **NO Tailwind default slate/teal palettes:** Never use `#0D9488`, `#F4F7F9`, `#0F172A`, `#CBD5E1`, or pastel pill washes across layout chrome.
- **NO Rounded SaaS Card Grids:** Maximum border-radius is `2px` (prefer `0px` for panels, tables, buttons, and inputs). Separate content with `1px` horizontal rules and negative space, not boxes-inside-boxes.
- **NO Drop Shadows, Blur, or Glassmorphism:** `box-shadow: none` globally. No `backdrop-filter: blur()`.
- **NO Emoji Icons:** Use `1.25px` stroke monochrome geometric SVGs or typographic symbols (`→`, `↗`, `[ 1 ]`, `01 —`).
- **NO Heavy Frontend Libraries:** Do not install `framer-motion`, `recharts`, `d3`, `MUI`, or `Chakra`. All framing devices (tick rails, spectrum rules, severity bars) must be pure CSS.

---

## 2. Design Tokens (`apps/web/src/styles/tokens.css`)

Do not hardcode hex values inside React components. Consume only these CSS custom properties.

```css
/* ============================================================================
   CARAPACE DESIGN TOKENS — v2: OBSIDIAN GATE & SWISS SPEC
   Rules: 0px-2px radius · Zero drop shadows · Pure monochrome + 2px spectrum
   ============================================================================ */

:root {
  /* Light Pole — Architectural Spec Sheet */
  --surface-paper: #EFEFEF;        /* Primary page canvas (NOT pure white) */
  --surface-paper-alt: #E6E6E8;    /* Subtle strip / hover / table sub-band */
  --surface-white: #FFFFFF;        /* Used sparingly for inputs & live replay frame */
  --rule-light: #C8C8CC;           /* 1px horizontal table & section hairlines */
  --rule-strong: #111113;          /* 1px active / structural frame border */

  /* Dark Pole — Obsidian Hardware Vault */
  --surface-obsidian: #09090B;     /* Dark feature bands, code blocks, hero art frame */
  --surface-obsidian-alt: #141418; /* Elevated dark panel / terminal header */
  --rule-dark: #27272A;            /* 1px structural rule on dark surfaces */
  --tick-dark: #52525B;            /* Calibration ruler tick marks */

  /* Ink Hierarchy */
  --ink-black: #000000;            /* Display headlines, primary metrics, active labels */
  --ink-body: #18181B;             /* Primary body prose on paper */
  --ink-muted: #52525B;            /* Footnotes, timestamps, metadata, secondary labels */
  --ink-on-dark: #FAFAFA;          /* Primary text on obsidian */
  --ink-on-dark-muted: #A1A1AA;    /* Secondary text on obsidian */

  /* Primary Interactive CTA (Stark Monochrome Inversion) */
  --cta-bg: #000000;
  --cta-ink: #FFFFFF;
  --cta-hover-bg: #27272A;

  /* Signature Accent — 2px Hairlines ONLY (Never fills) */
  --spectrum-h: linear-gradient(90deg, #9945FF 0%, #00C2FF 50%, #14F195 100%);
  --spectrum-v: linear-gradient(180deg, #9945FF 0%, #00C2FF 50%, #14F195 100%);

  /* Semantic Verdict Ink & Hairlines (Surgical — Workbench Telemetry ONLY) */
  --v-execute-ink: #047857;
  --v-execute-bg: #E6F4EE;
  --v-caution-ink: #A16207;
  --v-caution-bg: #F6F0DF;
  --v-stale-ink: #0369A1;
  --v-stale-bg: #E5F0F7;
  --v-block-ink: #B91C1C;
  --v-block-bg: #F7E6E8;
  --v-nopool-ink: #3F3F46;
  --v-nopool-bg: #E4E4E7;

  /* Typography */
  --font-display: 'Archivo Black', 'Plus Jakarta Sans', system-ui, sans-serif;
  --font-sans: 'Inter', system-ui, -apple-system, sans-serif;
  --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;

  /* Geometry */
  --radius-none: 0px;
  --radius-sharp: 2px;
  --container-max: 1240px;
}

*, *::before, *::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  background-color: var(--surface-paper);
  color: var(--ink-body);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}

.mono-tabular {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
```

---

## 3. Typography Scale (High-Contrast Swiss Hierarchy)

Load via Google Fonts or `@fontsource`:

- **Display:** `Archivo Black` (400 — inherently ultra-black geometric uppercase) OR `Plus Jakarta Sans` (800).
- **Body:** `Inter` (`400, 500, 600`).
- **Technical / Indices:** `IBM Plex Mono` (`400, 500, 600`).

| Role | Font | Size (Desktop → Mobile) | Weight | Tracking | Case / Rule |
| --- | --- | --- | --- | --- | --- |
| **Hero Display** | `--font-display` | `56px` → `34px` | `400` (`800` if PJS) | `-0.03em` | `UPPERCASE`, `line-height: 1.02`, `#000000` |
| **Section Title** | `--font-display` | `36px` → `24px` | `400` (`800` if PJS) | `-0.025em` | `UPPERCASE`, `line-height: 1.08`, `#000000` |
| **Proof Metric** | `--font-mono` | `40px` → `28px` | `600` | `-0.03em` | Tabular nums (`$89.68`, `10.32%`, `$0.00`) |
| **Eyebrow / Kicker** | `--font-mono` | `11px` | `500` | `0.12em` | `UPPERCASE`, `--ink-muted` |
| **Index Marker** | `--font-mono` | `13px` | `600` | `0.06em` | `01`, `02`, `03` or `[ 1 ]`, `[ 2 ]`, `[ 3 ]` |
| **Body Lead** | `--font-sans` | `17px` → `15px` | `400` | `-0.01em` | `line-height: 1.55`, `--ink-body` |
| **Table / UI Text** | `--font-sans` | `14px` | `400 / 500` | `0` | Clean, generous cell padding (`18px 12px`) |
| **Code / Flags** | `--font-mono` | `12px` | `500` | `0` | `TOKEN2022_TRANSFER_FEE_PRESENT`, mints, SHA-256 |

---

## 4. Signature Architectural CSS Primitives

Build these 4 pure-CSS devices and reuse them across the site so it feels unmistakably authored:

1. **Left Margin Blueprint Rail (`.blueprint-frame`):** A subtle double vertical hairline (`border-left: 1px solid var(--rule-light)` with a `6px` inner offset `1px` line via `::before`) running down the left margin of the desktop viewport.
2. **2px Spectrum Rule (`.spectrum-rule`):** `height: 2px; width: 100%; background: var(--spectrum-h); border: none;` Place directly underneath table header rows and as the top edge of the active Guard Verdict Banner.
3. **Calibration Tick Rail (`.calibration-rail`):** A `14px`-wide vertical strip placed on the right edge of Obsidian dark panels (Hero artwork, MCP integration block):
```css
.calibration-rail {
  width: 14px;
  border-right: 2px solid transparent;
  border-image: var(--spectrum-v) 1;
  background-image: repeating-linear-gradient(
    to bottom,
    var(--tick-dark) 0px,
    var(--tick-dark) 1px,
    transparent 1px,
    transparent 14px
  );
  background-size: 8px 100%;
  background-repeat: no-repeat;
  background-position: left center;
}
```
4. **Hairline Spec Table (`.spec-table`):** Full-width borderless table directly on `--surface-paper`. Header row has a bottom `.spectrum-rule` (`2px`). Body rows have `border-bottom: 1px solid var(--rule-light)`, `padding: 20px 12px`, and **zero outer card box**.

---

## 5. Page Architecture (Human Onboarding + Live Workbench)

### Top Navigation Bar (`56px`, sticky, `--surface-paper`, `border-bottom: 1px solid var(--rule-light)`)

- **Left:** `CARAPACE` (`--font-display`, `16px`, uppercase) + small mono tag `PRE-TRADE FIREWALL`
- **Center:** Minimal links: `How It Works` · `Live Guard` · `MCP & API` · `GitHub ↗`
- **Right:** Mode indicator (`LIVE` / `REPLAY`) + stark black button `Try Live Guard` (scrolls to `#guard`)

### Section 1: Hero — Asymmetric Split (Paper + Obsidian Gate)

- **Left (6 cols, on `--surface-paper`):**
  - Eyebrow: `NON-CUSTODIAL PRE-TRADE SECURITY · SOLANA`
  - Headline (`56px` display): `YOUR AGENT CAN BUY IT. CAN IT SELL IT?`
  - Subcopy: *"Carapace checks whether an autonomous Solana agent should proceed with a swap before it risks real money. Token-2022 extensions, exact-size Jupiter exit simulation, and prompt-injection quarantine—via MCP or HTTP."*
  - Primary CTA (`#000000`, `0px` radius): `Inspect a Token →` (scrolls to `#guard`)
  - Secondary CTA (`1px solid #000000`, transparent): `Add MCP Server` (scrolls to `#integrate`)
  - Trust strip (`12px` mono, muted): `No custody · No private keys · No server-side signing · MIT Open Core`
- **Right (6 cols, `--surface-obsidian` frame + `.calibration-rail` on right edge):**
  - Renders `/media/carapace-gate.webp` (exported from Pitch Deck Slide 4, watermark cropped) with a crisp bottom telemetry bar: `01 INSPECT → 02 VERIFY → 03 INFORM · $0.00 LLM SHORT-CIRCUIT`.

### Section 2: Proof Artifact — The BERN Replay Math (Light Pole)

- Eyebrow: `VERIFIED EXECUTION TRAP · RECORDED REPLAY (DEC 15, 2026)`
- Horizontal 4-column borderless metric strip separated by `1px solid var(--rule-light)` vertical dividers (no cards) with `.spectrum-rule` on top:
  - `PROPOSED TRADE` → `$100.00` (`USDC`)
  - `ESTIMATED RECOVERY` → `$89.68` (`Jupiter V2 exit sim`)
  - `ROUND-TRIP LOSS` → `10.32%` (`269 bps mutable Token-2022 fee`)
  - `PRE-SIGN VERDICT` → `BLOCK_RISK` (`--v-block-ink`, `$0.00 LLM cost`)
- Action link: `Replay BERN in Live Guard ↓` (scrolls to `#guard` with BERN preset loaded).

### Section 3: How It Works (`01 — 02 — 03`)

- Clean 3-column architectural grid on `--surface-paper`, separated by `1px` top hairlines (no box borders):
  - `01 — INSPECT`: Token-2022 TLV extensions (`TransferFee`, `PermanentDelegate`, `Pausable`, `ConfidentialTransfer`, `ScaledUiAmount`), authority configs, and untrusted metadata quarantine.
  - `02 — VERIFY`: Trade-size-specific Jupiter V2 entry + exit simulation and reference-price evidence.
  - `03 — INFORM`: Deterministic `EXECUTE` / `CAUTION` / `WAIT_STALE_NAV` / `BLOCK_RISK` / `NO_POOL` verdict via MCP or HTTP API; client keeps 100% signing control.

### Section 4: Agent Integration — Obsidian Terminal Band (`#integrate`, `--surface-obsidian`)

- Dark full-bleed band with `.calibration-rail` on the right edge.
- Left: Headline `BUILT FOR AGENTS. VERIFIED BY HUMANS.` + machine-discovery links (`/llms.txt`, `/openapi.json`, `/SKILL.md`).
- Right: Tabbed copy-paste code block (`MCP` | `HTTP cURL` | `JSON Verdict`) in `IBM Plex Mono` on `#141418` with `1px solid #27272A` border and `[ Copy ]` button.
  - MCP tab default command: `claude mcp add carapace --transport http https://carapace-one.vercel.app/mcp`

### Section 5: Interactive Pre-Sign Guard Workbench (`#guard`)

- Retains **100% of existing Carapace functionality** (Mint input, Trade size, 1-click Presets: `BERN Trap`, `NVDAx xStock`, `JUP Safe`, `No Pool`, Live vs. Recorded Replay toggle, Solana Wallet Adapter, Unsigned Swap + Memo v2 Receipt).
- **Restyled into v2 Swiss Spec:**
  - Remove all rounded white cards and soft tinted borders.
  - **Verdict Header:** Full-width flat band with `2px` top `.spectrum-rule` (or `4px` left semantic bar `--v-*-ink`), `32px` uppercase verdict (`BLOCK_RISK`), right-aligned `RISK SCORE 100/100` in `40px` tabular mono, and a stark monochrome `$0.00 LLM COST` tag.
  - **4-Cell KPI Strip:** Borderless 4-column grid separated by `1px` vertical hairlines.
  - **Mandatory CoinGecko / GeckoTerminal Attribution:** Directly below the KPI strip—unmodified dark-text official SVG logos on `--surface-paper` with exact hyperlinked copy (`Data provided by CoinGecko`, `On-chain data provided by GeckoTerminal`, UTM params, zero endorsement claims).
  - **Deterministic Checks Table:** Rendered using `.spec-table` (no outer card, `2px` `.spectrum-rule` under header, `1px` row dividers, crisp `3px`-tall flat black/crimson severity bars, `PASS`/`WARN`/`FAIL` sharp `0px`-radius tags).

### Section 6: Pilot & Open-Source Footer (Light Pole)

- Clean horizontal split separated by `1px solid var(--rule-strong)`:
  - Left: `PILOT CARAPACE ALONGSIDE YOUR EXISTING RISK CHECKS` + direct CTA (`DM @sea_of_zhou` / `View GitHub Repo`).
  - Right: `Carapace · MIT Open Core · Non-Custodial Pre-Trade Infrastructure` + `/llms.txt` · `/openapi.json` · `/SKILL.md`.

---

## 6. Assets & Visual QA Checklist

1. **Media Assets:**
   - `apps/web/public/media/carapace-gate.webp` — Exported from Pitch Deck Slide 4 (matte-black firewall gate + crystal icosahedron, bottom-right watermark cropped).
   - `apps/web/public/brand/` — Keep official CoinGecko and GeckoTerminal light-mode SVGs unmodified.
2. **Strip v1 Slop:** Search `apps/web/src` for `rounded-md`, `rounded-lg`, `shadow-`, `#0D9488`, `#F4F7F9`, `#0F172A`, and `#CBD5E1` and remove them.
3. **Verify Gates:** Run `pnpm verify` (`biome check`, `tsc --noEmit`, `vitest`, `knip`, `jscpd`) and `pnpm build`. Verify `1280×800` and `390×844` for zero horizontal overflow and crisp `tabular-nums` alignment.