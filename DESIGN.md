# Carapace — DESIGN.md (`C3: Pelagic Chartroom`)

> **Format Standard:** `VoltAgent/awesome-design-md` (plain-text UI contract written directly for AI coding agents — zero Figma handoff).  
> **Locked Direction:** **C3 — Pelagic Chartroom** (Light-Mode Marine Audit Desk)  
> **Ecosystem Lineage:** Tidepool (*Nordic Fjord*) → Hermit (*Shell & Coral Desk*, `#F9F7F3` / `#D94E1F`) → **Carapace** (*Pelagic Chartroom*, `#F4F7F9` / `#0D9488`)  
> **Target Build Window:** Horizon 1 (`v0.1` Long Tail Hackathon — ~2-hour frontend build; submit Tue 15 Dec 2026, 19:30–20:30 UTC+7) scaling cleanly into Horizon 2 (`Mainnet v1+`, 16 Dec 2026 – 16 Jan 2027+).

---

## v0.1 landing and trade review

This section supersedes the original terminal layout and initial state below. Retain the six primitives, palette and detailed audit views. Use 38–60px IBM Plex Sans for the desktop headline and 27–40px on phones. Use the darker teal token for filled actions.

- Show the active Solana version and a read-only roadmap. Agent setup is the primary action. Keep wallet interaction inside live transaction review.
- Introduce the exit-risk question with a clearly recorded BERN flow. Start with an empty token search. Known names resolve to curated mints. Direct mint entry and checks are live requests. Examples always show recorded size and time.
- Lead with the verdict, source-linked findings and next action. Collapse security checks, market metrics, evidence and technical details. Keep attribution visible. Require live data to sign, acknowledgement for caution and a recheck for stale references.
- Finish with copyable agent instructions, MCP and REST examples. Respect reduced motion and keyboard navigation.

## 1. Visual Theme, Marine Lineage & Differentiation Contract

Carapace is a **non-custodial, cross-chain pre-sign security firewall, citation middleware, and safe-route swap builder** sitting between an AI agent's intent and a wallet signature.

### Atmosphere
Think **hydrographic nautical chartroom meets institutional pre-flight audit sheet** (`stripe/DESIGN.md` precision financial tables × `coinbase/DESIGN.md` clean hierarchy × marine instrumentation). Every surface is flat, crisp, and high-contrast so numbers, Token-2022 flags, clickable citations, and SHA-256 audit receipts remain sharp under:
- 720p/1080p YouTube, Loom, and X video compression (<3-minute Long Tail demo)
- GitHub README screenshots
- Bright room projectors at **Founder Thursdays (17 Dec)**, **Build Station Da Nang (19 Dec)**, and **Superteam Vietnam Winter Challenge Demo Day (16 Jan 2027)**

### Sibling Without Reskin (Carapace vs. Hermit)
Carapace must feel unmistakably like part of the marine family while **never** reading as a reskin of Hermit (`docs/DESIGN.md` — *H1: Shell & Coral Desk*):

| Dimension | Hermit (`H1: Shell & Coral Desk`) | Carapace (`C3: Pelagic Chartroom`) |
| :--- | :--- | :--- |
| **Color Temperature** | Warm limestone (`#F9F7F3`) + burnt coral (`#D94E1F`) | Cool pelagic mist (`#F4F7F9`) + trench ink (`#0F172A`) + deep pelagic teal (`#0D9488`) |
| **Typography** | Geist + Geist Mono | **IBM Plex Sans + IBM Plex Mono** |
| **Primary Layout** | Multi-section public proof & Buy-and-Watch research desk | **Single-screen pre-sign security terminal**: Preset Bar → Top Verdict Banner → 4-Cell KPI Strip → 7/5 Sniper & Execution Grid |
| **Visual Anchors** | Treasury allocation charts & graded PnL cards | **4px left-accented HTTP 200 Verdict Banner**, `$0.00 LLM Cost` deterministic pill, flat **5px tabular severity meters** (zero chart libraries) |
| **Custody Posture** | Testnet custodial `HermitTreasury` | **Zero custody** — unsigned Jupiter Swap V2 `/build` payload + Solana Memo v2 audit receipt |

### Two-Horizon Design Discipline
- **Horizon 1 (`TODAY v0.1` — ~2 Hours):** Single-screen desk for **Module 1 (Solana Guard)**. Strict **6-primitive UI cap**, zero custom chart libraries, zero complex animations, fixture-first instant rendering, Live vs. Recorded Replay Mode toggle, Solana Wallet Adapter bar, `0 bps` fee display (Hackathon Mode).
- **Horizon 2 (`MAINNET v1+` — Zero UI Rewrite):** Header module tabs unlock `Base B20` (Module 2) and `8004 Registry` (Module 3), reusing the exact same tokens, `StatusPill`, `TabularMeter`, and `SurfacePanel` primitives.

---

## 2. Color System (Strict 60-30-10) & Drop-In `tokens.css`

All visual contrast pairings meet **WCAG AAA** on light surfaces. **Do not hardcode hex values inside React components** — consume only the CSS custom properties below.

### 60-30-10 Allocation
- **60% Canvas & Structural Strips:** Pelagic Mist (`#F4F7F9`) and Chart Strip (`#E9EFF4`).
- **30% Audit Panels, Table Headers & Hairlines:** Pure Chart White (`#FFFFFF`), Subtle Hover (`#F8FAFC`), and 1px Hydrographic Rules (`#CBD5E1` / `#94A3B8`).
- **10% Primary Interactive Accent & Semantic Verdicts:** Deep Pelagic Teal (`#0D9488`) reserved strictly for the primary CTA, active preset/tab highlights, clickable link hovers, and the `$0.00 LLM Cost` deterministic indicator. Chain indicator dots (`#6D28D9` Solana, `#0052FF` Base v1) are restricted strictly to **6px status dots** — never full-button fills, borders, or gradients.

### Drop-In `apps/web/src/styles/tokens.css`

```css
/* ============================================================================
   CARAPACE DESIGN TOKENS — C3: PELAGIC CHARTROOM (LIGHT-MODE MARINE AUDIT DESK)
   Rules: Zero drop shadows · 1px hairline borders · Max 6px radius · Tabular nums
   ============================================================================ */

:root {
  /* 60% — Canvas & Structural Strips */
  --bg-canvas: #F4F7F9;         /* Pelagic Mist: main viewport background */
  --bg-strip: #E9EFF4;          /* Chart Strip: top header, panel headers, meter tracks */

  /* 30% — Surfaces & Hairline Borders */
  --bg-panel: #FFFFFF;          /* Chart Surface: primary panels, KPI cells, inputs */
  --bg-elevated: #F8FAFC;       /* Table headers, subtle row hover */
  --border-hairline: #CBD5E1;   /* 1px default hydrographic rule */
  --border-strong: #94A3B8;     /* 1px hover/interactive emphasis rule */

  /* Typography Ink Hierarchy (WCAG AAA on #FFFFFF and #F4F7F9) */
  --ink-primary: #0F172A;       /* Trench Ink: primary values, headings, reason codes */
  --ink-secondary: #334155;     /* Body prose, observed metrics, active pill text */
  --ink-muted: #526277;         /* Labels, timestamps, citations, secondary metadata */

  /* 10% — Brand Accent & Chain Indicator Dots */
  --accent-carapace: #0D9488;       /* Deep Pelagic Teal: primary CTA, active borders */
  --accent-carapace-hover: #0F766E; /* Hover state on filled primary CTAs */
  --accent-carapace-ink: #FFFFFF;   /* Text on filled primary teal CTAs */
  --accent-carapace-soft: #F0FDFA;  /* Active preset wash, $0.00 LLM badge wash */

  /* Chain Identity Dots ONLY (strictly 6px circles; never fills or gradients) */
  --accent-solana-dot: #6D28D9;     /* Module 1: Solana Guard dot */
  --accent-base-v1: #0052FF;        /* Module 2: Base B20 (Mainnet v1 slot) dot */

  /* Semantic Verdict States — All 5 HTTP 200 GuardVerdict Enums */
  --v-execute-ink: #047857;
  --v-execute-bg: #ECFDF5;
  --v-execute-border: #A7F3D0;

  --v-caution-ink: #B45309;
  --v-caution-bg: #FFFBEB;
  --v-caution-border: #FDE68A;

  --v-stale-ink: #0369A1;
  --v-stale-bg: #F0F9FF;
  --v-stale-border: #BAE6FD;

  --v-block-ink: #BE123C;
  --v-block-bg: #FFF1F2;
  --v-block-border: #FECDD3;

  --v-nopool-ink: #475569;
  --v-nopool-bg: #F1F5F9;
  --v-nopool-border: #CBD5E1;

  /* Typography Stack */
  --font-sans: 'IBM Plex Sans', system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;

  /* Geometry & Flat Elevation Contract */
  --radius-sm: 4px;
  --radius-md: 6px;
  --shadow-none: none;

  /* Spacing & Layout Caps */
  --container-max: 1220px;
  --header-height: 48px;
  --space-panel: 16px;
  --space-gap: 16px;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  background-color: var(--bg-canvas);
  color: var(--ink-primary);
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

.mono-tabular {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
```

---

## 3. Typography & Tabular Numeric Rules

Load **IBM Plex Sans** (`400, 500, 600`) and **IBM Plex Mono** (`400, 500, 600`) via Google Fonts (or self-hosted `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono` for offline reliability).

| Role | Font Family | Size | Weight | Line Height | Tracking | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Wordmark** | IBM Plex Sans | `15px` | `600` | `1.2` | `-0.02em` | `CARAPACE` top-left brand text |
| **Risk Score** | IBM Plex Mono | `24px` | `600` | `1.0` | `-0.02em` | `0–100` score readout in Verdict Banner |
| **KPI Value** | IBM Plex Mono | `18px` | `600` | `1.2` | `-0.01em` | Spot price, pool depth, bps spread, holder % |
| **Section Title** | IBM Plex Sans | `13px` | `600` | `1.3` | `-0.01em` | Panel headers (`Deterministic Pre-Sign Sniper Checks`) |
| **Verdict Code** | IBM Plex Mono | `13px` | `600` | `1.2` | `0.02em` | `EXECUTE`, `WAIT_STALE_NAV`, `BLOCK_RISK`, `NO_POOL`, `CAUTION` |
| **Body & Prose** | IBM Plex Sans | `13px` | `400` | `1.55` | `0` | Verdict headline, quarantined synthesis text |
| **Code / Flags** | IBM Plex Mono | `12px` | `500` | `1.4` | `0` | Reason codes (`TOKEN_2022_PERMANENT_DELEGATE`), mint addresses, SHA-256 |
| **Table / KPI Label** | IBM Plex Sans | `11px` | `500` | `1.2` | `0.06em` | Uppercase metadata labels (`SPOT PRICE (USD)`, `CHECK & REASON CODE`) |
| **Citations & Pills** | IBM Plex Mono | `11px` | `500` | `1.2` | `0.02em` | Source links (`CoinGecko ↗`), status badges (`PASS`, `FAIL`), Live/Replay |

### Mandatory Numeric Discipline
1. **Tabular Figures Everywhere:** Apply `.mono-tabular` (`font-variant-numeric: tabular-nums`) to **every** price, basis-point spread (`+118 bps`), risk score (`94/100`), percentage (`86.4%`), USD order size (`$500`), lamport count, mint address, and SHA-256 receipt hash.
2. **Exact Truncation Pattern:** Solana mints and wallet addresses truncate as `4–4` (`JUPy...DvCN`); SHA-256 audit hashes truncate as `10–6` (`0x9f4a81d2...d04a8c`) with an explicit `[Copy]` action.
3. **Zero Uncited Digits in LLM Prose:** Any number rendered in the `Bounded Citation Synthesis` panel must originate from a validated `SignalCard` and display its corresponding clickable `[1]`, `[2]`, `[3]` citation anchor.

---

## 4. Strict 6-Primitive UI Cap & Anti-Slop Surface Contract

To keep the `v0.1` frontend build inside **~2 hours** with zero bloat, construct the entire UI from **exactly 6 local primitives** under `apps/web/src/components/ui/`. **Do not install** charting libraries (`recharts`, `chart.js`, `d3`), animation libraries (`framer-motion`), or heavy component kits (`MUI`, `Chakra`, `AntD`).

| # | Primitive Component | CSS Class / Spec | Strict Responsibility |
| :--- | :--- | :--- | :--- |
| **1** | `SurfacePanel` | `.c-panel` (`#FFFFFF`, `1px solid #CBD5E1`, `6px` radius) + optional `.c-strip` (`#E9EFF4` header bar) | Wraps every major zone (Query bar, Sniper table, Synthesis panel, Safe-Route panel, Footer). |
| **2** | `VerdictBanner` | `.c-panel` + `4px` solid left semantic border + semantic wash (`--v-*-bg`) | Top-level unmistakable HTTP 200 verdict (`EXECUTE` / `CAUTION` / `WAIT_STALE_NAV` / `BLOCK_RISK` / `NO_POOL`), `$0.00 LLM Cost` badge, named reason-code chips, and `0–100` risk score. |
| **3** | `KpiCell` | `.c-kpi` (`#FFFFFF`, `1px solid #CBD5E1`, `12px 14px` padding) | Single metric tile: uppercase label, top-right clickable citation link (`Source ↗`), `18px` tabular value, and 1-line monospace subtext. |
| **4** | `StatusPill` | `.c-pill` (`4px` radius, `1px` border, `2px 8px` padding, `11px` mono) | `PASS`/`WARN`/`FAIL` cells, `LIVE` vs. `REPLAY` indicator, `ZERO CUSTODY` tag, chain-dot module tabs, and `$0.00 LLM Cost — Deterministic Block` pill. |
| **5** | `TabularMeter` | `.meter-track` (`5px` height, `#E9EFF4`, `1px solid #CBD5E1`, `2px` radius) + `.meter-fill` | Flat, deterministic horizontal risk/severity indicator inside Sniper Flag rows. Replaces complex charting libraries. |
| **6** | `ActionButton` | `.c-btn` (`6px` radius, `1px` border) · `.c-btn-primary` (`#0D9488` fill, `#FFFFFF` ink) · `.c-btn-active` (`#F0FDFA` wash, `#0D9488` border) | Preset triggers, `Run Pre-Sign Guard`, Wallet Connect, `Sign Safe-Route Swap` (disabled when blocked/unacknowledged), and `Anchor Memo v2 Audit Receipt`. |

### Anti-Slop Surface Rules (Non-Negotiable)
- **Zero Drop Shadows:** `box-shadow: none` globally. Hierarchy comes exclusively from surface contrast (`#F4F7F9` → `#FFFFFF` → `#E9EFF4`) and `1px` hairline rules (`#CBD5E1`).
- **Zero Gradients or Glassmorphism:** No `linear-gradient`, no `backdrop-filter: blur()`, no glowing neon borders, no dark-purple crypto clichés.
- **Zero Emoji Icons:** Use crisp `1.5px` stroke monochrome SVGs (inline geometric Carapace shell emblem, shield, search, document, layers, wallet). Never render `🛡️`, `🚀`, `🔥`, or `🚨` in UI chrome.
- **Zero Native Browser Dialogs:** Never call `window.alert()`, `window.confirm()`, or `window.prompt()`. Use an inline non-blocking status toast anchored bottom-right (`1px solid #0D9488` on `#FFFFFF`).

---

## 5. Single-Screen Layout Wireframe (`TODAY v0.1` Desk)

Container max-width: `1220px`, centered, `16px` (`gap-4`) vertical rhythm, `12px–24px` horizontal padding. The entire user journey—**Preset Click → Verdict → Sniper Evidence → Wallet Sign**—fits cleanly on one viewport without modal walls or nested tabs.

```text
+======================================================================================+
| [Shell] CARAPACE [v0.1] | (•Solana Guard)  (•Base B20 · v1)  (8004 Registry · v1)    |
|                         | [• LIVE · Coingecko Analyst]   [Connect Solana Wallet]     |
+======================================================================================+
| ZONE 1: QUERY & 1-CLICK PRESET BAR                                                   |
| [🔍 Paste Solana mint address or symbol...      ] [Size: $500 USDC ▾] [Run Pre-Sign] |
| ------------------------------------------------------------------------------------ |
| PRESETS: [• Trap / Token-2022] [• Solana xStock (NVDAx)] [• Safe Blue-Chip (JUP)]    |
|          [• No Pool]                               [REPLAY FIXTURE · <ISO-8601>] (*) |
+======================================================================================+
| ZONE 2: TOP-LEVEL VERDICT BANNER (4px left semantic border + semantic light wash)    |
| || [BLOCK_RISK]  RUGX · Solana Yield Trap Token  8pTq...4vLm                         |
| || [$0.00 LLM Cost — Deterministic Block]                              RISK SCORE    |
| || Hard-blocked before signing. Active Token-2022 PermanentDelegate...   94 / 100    |
| || [TOKEN_2022_PERMANENT_DELEGATE] [TRANSFER_FEE_1800_BPS] [NO_EXIT]   Size: $500    |
+======================================================================================+
| ZONE 3: 4-CELL KPI STRIP (grid-cols-1 sm:grid-cols-2 lg:grid-cols-4)                 |
| +------------------+ +------------------+ +------------------+ +------------------+  |
| | SPOT PRICE  GT ↗ | | POOL DEPTH  CG ↗ | | EXIT IMPACT Jup↗ | | TOP-10     RPC ↗ |  |
| | $0.00418         | | $14,210          | | UNROUTABLE       | | 86.4%            |  |
| | 24h: +412% thin  | | FDV $41.8M 0.03% | | Sell quote fail  | | LargestAccounts  |  |
| +------------------+ +------------------+ +------------------+ +------------------+  |
| [Coingecko SVG] Data provided by Coingecko · [GT SVG] On-chain data provided by      |
| GeckoTerminal                            Every numeric metric links to its raw source|
+======================================================================================+
| ZONE 4: ASYMMETRIC 7 / 5 EXECUTION GRID (lg:grid-cols-12, gap-4)                     |
|                                                                                      |
| LEFT (7 COLS): DETERMINISTIC SNIPER CHECKS      | RIGHT (5 COLS): SYNTHESIS & ACTION |
| +---------------------------------------------+ | +--------------------------------+ |
| | Deterministic Pre-Sign Sniper Checks        | | | Bounded Citation Synthesis     | |
| | 5 checks · Pure TS Gate                     | | | [SHORT-CIRCUITED · $0.00]      | |
| +---------------------------------------------+ | +--------------------------------+ |
| | CHECK / CODE    | METRIC + METER | ST | SRC | | | Zero-LLM Short-Circuit Active  | |
| | Token-2022 RPC  | 5kLm...9pQr    |FAIL|RPC↗ | | | Deterministic gate returned    | |
| | PERMANENT_DELEG | [##########]   |    |     | | | BLOCK_RISK ($0.00 inference).  | |
| | ----------------|----------------|----|---- | | | [ANTI-INJECTION QUARANTINE]    | |
| | Execution Sim   | 0 sell routes  |FAIL|Jup↗ | | | Unvetted description stripped. | |
| | NO_EXIT_ROUTE   | [##########]   |    |     | | | [Request Optional Explain]     | |
| | ----------------|----------------|----|---- | | +--------------------------------+ |
| | Wash-Pool Check | 34.2x Vol/Liq  |FAIL|GT ↗ | |                                    |
| | WASH_VOL_RATIO  | [########--]   |    |     | | +--------------------------------+ |
| | ----------------|----------------|----|---- | | | Non-Custodial Safe-Route       | |
| | Mint Security   | Freeze active  |WARN|CG ↗ | | | [ZERO CUSTODY]                 | |
| | FREEZE_ACTIVE   | [#######---]   |    |     | | +--------------------------------+ |
| +---------------------------------------------+ | | Audit SHA-256: 0x9f4a... [Copy]| |
|                                                 | | Safe-Route Fee: 0 bps (Demo)   | |
|                                                 | | [ ] Ack off-hours spread (**)  | |
|                                                 | | [ Swap Blocked / Sign Swap   ] | |
|                                                 | | [ Anchor Memo v2 Audit Receipt]| |
|                                                 | +--------------------------------+ |
+======================================================================================+
| ZONE 5: MACHINE DISCOVERY FOOTER                                                     |
| Discovery: /llms.txt · /openapi.json · /SKILL.md · MCP: carapace_guard_solana        |
| Carapace Open Core (MIT) · Reuses @hermit/agent-core (7 Dec 2026+)                   |
+======================================================================================+
(*) Replay timestamp badge appears ONLY when Recorded Replay Mode is active.
(**) Off-hours spread acknowledgment checkbox renders ONLY on WAIT_STALE_NAV / CAUTION.
```

### Responsive Breakpoints
- **Desktop (`>= 1024px`):** Full 4-column KPI strip + 7/5 asymmetric grid (`lg:col-span-7` / `lg:col-span-5`). Header module tabs visible inline.
- **Tablet (`640px – 1023px`):** 2×2 KPI strip; Sniper table stacks above Synthesis and Action panels (`grid-cols-1`).
- **Mobile (`< 640px`):** Single-column stack; Sniper table wrapped in `overflow-x-auto` so reason codes never wrap mid-word; preset buttons wrap cleanly onto 2 rows.

---

## 6. Mandatory CoinGecko & GeckoTerminal Brand Attribution Rules

Strict compliance with the official [CoinGecko Brand Attribution Guide](https://brand.coingecko.com/resources/attribution-guide) is required to avoid Long Tail hackathon disqualification.

### Placement & Exact Copy
1. **Directly Adjacent to Displayed Data:** Place the attribution strip immediately below Zone 3's **4-Cell KPI Strip** (and inside any future dedicated pool/market table). Do **not** bury attribution solely in the page footer, and do **not** spam duplicate logos on every single table row.
2. **Official Light-Mode Logos (Unmodified):**
   - Download official SVG/PNG light-background assets directly from the CoinGecko Brand Kit into `apps/web/public/brand/` (`coingecko-logo.svg`, `geckoterminal-logo.svg`).
   - **Never** alter proportions, recolor, crop, or draw makeshift geometric replacements in production.
   - Because `C3: Pelagic Chartroom` uses `#FFFFFF` and `#F4F7F9` surfaces, use CoinGecko's **standard dark-text / light-background** logo variants.
3. **Hyperlinked Exact Strings (With UTM):**
   - Market Data: `"Data provided by Coingecko"` (or `"Price data provided by"` + hyperlinked official logo) linking to `https://www.coingecko.com?utm_source=carapace&utm_medium=referral` (or `https://www.coingecko.com/en/api?utm_source=carapace&utm_medium=referral`).
   - On-Chain Pool/Token Data: `"On-chain data provided by GeckoTerminal"` linking to `https://www.geckoterminal.com?utm_source=carapace&utm_medium=referral`.
4. **Strict Source-Accuracy Separation (Do Not Misattribute):**
   - **Attribute to CoinGecko / GeckoTerminal:** Spot USD price, 24h change, FDV, primary DEX pool liquidity, 24h volume, unique trader counts, GT Score, and `gt_verified` status.
   - **Attribute to Solana RPC (`Solscan ↗`):** Mint existence, mint/freeze authority, Token-2022 extensions (`PermanentDelegate`, `TransferFee`, `TransferHook`, `NonTransferable`, `DefaultAccountState`), and `getTokenLargestAccounts` top-10 concentration.
   - **Attribute to Jupiter (`Jupiter V2 ↗`):** Read-only exit liquidity simulation (`/swap/v2/order`) and unsigned swap payload (`/swap/v2/build`).
   - **Attribute to Pyth + CoinGecko (xStocks Only):** Every xStock peg premium/discount MUST display the explicit label `"Computed: Coingecko DEX price vs. Pyth reference"` with clickable citations to **both** sources.
5. **Prohibited Endorsement Claims (Hard Ban):**
   - Never write: `"We partner with Coingecko"`, `"In collaboration with Coingecko"`, `"Official data partner"`, `"Endorsed by Coingecko"`, `"Coingecko recommends"`, or `"Together with Coingecko"`.

---

## 7. State Completeness & Behavioral Contracts

Every interactive state must render deterministically with zero blank screens, zero silent failures, and zero raw HTTP 500/503 crashes (`NEW-DISC-01` invariant).

| # | UI State | Visual Surface & Component Behavior |
| :--- | :--- | :--- |
| **1** | **Initial Load (Fixture-First)** | Immediately loads the default preset (e.g., `Trap / Token-2022` or `Safe Blue-Chip`) or triggers a single cached guard request so the screen is populated in `< 300ms`. Never show an empty hero marketing page. |
| **2** | **Inspecting / Loading** | Keep layout geometry locked (`min-height` preserved to avoid CLS). Show flat `#E9EFF4` rectangular skeleton bars inside KPI values and table rows; disable `Run Pre-Sign Guard` with label `Inspecting RPC + API...`. |
| **3** | **`EXECUTE`** | Banner uses `--v-execute-*` (`#047857` ink on `#ECFDF5` wash, `4px` `#047857` left border). `Sign Safe-Route Swap` renders as primary filled teal (`.c-btn-primary`) and is enabled. `Anchor Memo v2` enabled. |
| **4** | **`WAIT_STALE_NAV` & `CAUTION`** | `WAIT_STALE_NAV` uses `--v-stale-*` (`#0369A1` on `#F0F9FF`); `CAUTION` uses `--v-caution-*` (`#B45309` on `#FFFBEB`). On `WAIT_STALE_NAV`, LLM short-circuits (`$0.00 LLM Cost`). **`Sign Safe-Route Swap` starts disabled** until the user explicitly ticks the in-panel acknowledgment checkbox (`"I acknowledge off-hours stale NAV / spread risk..."`). |
| **5** | **`BLOCK_RISK`** | Banner uses `--v-block-*` (`#BE123C` on `#FFF1F2`, `4px` `#BE123C` left border). Shows prominent `$0.00 LLM Cost — Deterministic Block` pill. **`Sign Safe-Route Swap` is permanently disabled** (`Swap Blocked by Policy (BLOCK_RISK)`). `Anchor Memo v2 Audit Receipt` stays **enabled** so operators/agents can record immutable proof of the blocked mint on Solana. If `gt_verified !== true`, display the amber `Anti-Injection Metadata Quarantine` callout inside the Synthesis panel. |
| **6** | **`NO_POOL`** | Banner uses `--v-nopool-*` (`#475569` on `#F1F5F9`). Clean HTTP 200 structured verdict explaining that the mint exists on Solana RPC with 0 active DEX pools / Jupiter routes. `$0.00 LLM Cost` badge shown; swap CTA disabled. |
| **7** | **Live Mode vs. Recorded Replay Mode** | Header pill switches cleanly between **`LIVE · Coingecko Analyst`** (green dot `#047857`), **`LIVE · Coingecko Demo Fallback`** (sky dot `#0369A1`, shown automatically after 31 Dec Analyst key expiry or 429 fallback), and **`REPLAY · <Capture Date>`** (amber dot `#B45309` + visible amber fixture timestamp pill in Zone 1). **Never display replay fixtures as live data.** |
| **8** | **Wallet & Degraded Network States** | Disconnected wallet clicking `Sign Safe-Route Swap` or `Anchor Memo v2` opens Solana Wallet Adapter modal cleanly. Rejected signature or RPC timeout surfaces a concise inline toast/banner with the exact named reason (`WALLET_SIGNATURE_REJECTED`, `JUPITER_QUOTE_TIMEOUT`) — never swallows errors. |

---

## 8. Microcopy Bans & Voice Rules

Carapace speaks like a **deterministic security auditor and hydrographic chart**: factual, falsifiable, concise, and transparent about custody and fees.

### Banned Copy (Hard CI / Review Reject)
- **Opaque Numeric Error Codes:** Never render `reason: 12`, `code: 403`, or `status: 2`. Every flag and verdict must render a human-readable `SCREAMING_SNAKE_CASE` reason code (e.g., `TOKEN_2022_PERMANENT_DELEGATE`, `NYSE_OFF_HOURS_STALE_NAV`, `NO_EXIT_ROUTE`) paired with its observed value.
- **Crypto-Slop & Hype Vocabulary:** Ban `"AI-powered alpha"`, `"100% safe"`, `"rug-proof"`, `"guaranteed"`, `"to the moon"`, `"ape in"`, `"degen"`, `"next-gen autonomous revolution"`, and `"financial advice"`.
- **Custodial Implication Words:** Ban `"deposit"`, `"vault"`, `"treasury custody"`, `"withdraw"`, `"yield"`, and `"stake"`. Always state `"Zero Custody"` and `"Unsigned transaction — you sign in your wallet"`.
- **Excluded Legacy References (`v0.1`):** Zero mentions of `Tidepool`, `Unichain`, `Reactive Network`, or `MirroredB20Venue` anywhere in the `v0.1` UI.
- **CoinGecko Endorsement Claims:** Strictly follow Section 6 prohibited phrases.

### Approved Microcopy Patterns
- **Fee Transparency:** `Safe-Route Fee: 0 bps (Hackathon) · Mainnet target: 10 bps blue-chip/xStocks, 15 bps long-tail via Jupiter Swap V2 /build.`
- **Zero-LLM Short-Circuit:** `$0.00 LLM Cost — Deterministic Block`
- **Quarantine Callout:** `Unvetted token metadata (gt_verified: false) stripped prior to narrative synthesis.`
- **xStock Dislocation Label:** `Computed: Coingecko DEX price vs. Pyth reference (+118 bps · NYSE Closed)`

---

## 9. Mainnet v1+ Scaling Slots & Implementation Checklist

### Reserved Mainnet v1+ UI Extension Slots (Zero Redesign Required)
1. **Module 2 (`Base B20 · v1` Header Tab):** Uses `--accent-base-v1` (`#0052FF`) 6px dot. Swaps Zone 4 left table checks to Base B20 pause/freeze flags, Aerodrome V3 / Uniswap V4 depth, and Chainlink 24/7 weekend reference; swaps right action panel to KyberSwap unsigned payload + `ERC-8021` builder attribution tag.
2. **Module 3 (`8004 Registry · v1` Header Tab):** Displays agent directory rows using `SurfacePanel`, `TabularMeter` (Sybil reviewer ratio `%`), and `StatusPill` (`VERIFIED_CLEAN` → `--v-execute-*`, `SYBIL_RING` / `HONEYPOT_402` → `--v-block-*`, `ENDPOINT_503` → `--v-nopool-*`).
3. **Module 4 (Collateral & Weekend-Gap Alerts):** Reuses `KpiCell` and `TabularMeter` for Kamino (Solana) and Aave V4 / Morpho (Base) LTV health factors and prepaid USDC credit balances.

### 2-Hour Coding-Agent Build Sequence (`apps/web`)
1. **Min 0–15:** Create `apps/web/src/styles/tokens.css` (exact copy from Section 2), import IBM Plex Sans + IBM Plex Mono, and drop official CoinGecko & GeckoTerminal light-mode SVGs into `apps/web/public/brand/`.
2. **Min 15–45:** Build the 6 primitives (`SurfacePanel`, `VerdictBanner`, `KpiCell`, `StatusPill`, `TabularMeter`, `ActionButton`) consuming only `tokens.css` variables.
3. **Min 45–85:** Wire the single-screen desk (`PresetBar` + `VerdictBanner` + `KpiStrip` + `CoinGeckoAttribution` + `SniperTable` + `SynthesisPanel` + `SafeRoutePanel`) against `fixtures/replay/*.json` first (fixture-first rendering), then connect `GET/POST /api/v1/guard/solana` and `POST /api/v1/swap/build`.
4. **Min 85–105:** Connect `@solana/wallet-adapter-react` (Phantom + Solflare) for signing the unsigned Jupiter V2 `/build` swap and Solana Memo v2 audit receipt.
5. **Min 105–120 (Visual QA Gate):** Verify on desktop (`1280×800`) and mobile (`390×844`):
   - Zero horizontal overflow on body
   - All 4 presets (`Trap`, `xStock`, `Safe`, `No Pool`) switch cleanly with accurate verdicts & colors
   - `$0.00 LLM Cost` badge visible on `BLOCK_RISK`, `NO_POOL`, and `WAIT_STALE_NAV`
   - CoinGecko & GeckoTerminal logos unmodified, hyperlinked with `?utm_source=carapace&utm_medium=referral`, and placed directly below the KPI strip
   - Live vs. Recorded Replay toggle clearly updates provenance badge
   - `pnpm verify` (`biome check`, `tsc --noEmit`, offline `vitest`) passes with zero warnings