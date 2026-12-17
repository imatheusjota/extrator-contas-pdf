# Design System — Bancada Mestre-Detalhe Diurna

## World & Intent

A calm, daylight-first municipal accounting workbench (*Bancada Mestre-Detalhe Diurna*) designed for daily audit and monthly closing (`FMAS`, `FMS`, `FME`, `Prefeituras`). Replaces decorative dark-glowing surfaces with crisp paper-and-stone separation, restrained municipal seal green, and high-density master-detail navigation.

## Color Palette

- **Paper Ground (`--bg-paper`)**: `#f7f7f5`
- **Working Surface (`--bg-surface`)**: `#ffffff`
- **Subtle Surface (`--bg-subtle`)**: `#f1f0ec`
- **Stone Borders (`--border-stone` / `--border-strong`)**: `#e5e4df` / `#cfcdc5`
- **Primary Ink (`--ink-primary`)**: `#141b24`
- **Secondary / Muted Ink**: `#475569` / `#64748b`
- **Municipal Seal Green (`--seal-green`)**: `#0f6b4a` (primary action, active month/account selection, verified extraction; tint `#edf7f2`, border `#b7e1ce`)
- **Ochre Warning (`--ochre`)**: `#b45309` (missing e-TCM document / pending; tint `#fef6e7`, border `#f3d49b`)
- **Crimson Error (`--crimson`)**: `#b91c1c` (PDF loaded without target account or destructive remove hover; tint `#fef2f2`, border `#fecaca`)

## Typography

- **UI Sans (`--font-sans`)**: `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif` (14px base body, `1rem` topbar brand heading, `1.375rem` active month detail title).
- **Tabular Monospace (`--font-mono`)**: `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace` with `font-variant-numeric: tabular-nums` — used strictly for bank account codes (`35829-0`), month indices (`01`–`12`), and page/document counts (`12/12`, `7 págs`).

## Layout & Components

- **Top Bar (`.topbar`)**: Sticky white bar (`1px` bottom stone border) with municipal seal mark, inline parameters (`Município`, `Unidade`, `Ano`, `Conta`), primary `Baixar 12 Meses` button, `Exportar ZIP`, `Downloads`, `PDFs`, and `Limpar`.
- **Master Rail (`.master-rail`, `320px`)**:
  - **12-Month Competence List (`.month-nav-list`)**: Clickable rows `01`–`12` with `X/4` count and 4-dot status strip (`Extrato CC`, `Aplicação APL`, `Orçamentária`, `Extraorçamentária`).
  - **Account Catalog (`.catalog-list`)**: Live search + selectable account items.
  - **Extraction Rules & Compact Dropzone**: Conciliation/trailing-blank toggles and drag-and-drop PDF upload.
- **Detail Pane (`.detail-pane`)**:
  - **4-Document Summary Strip (`.summary-strip`)**: Annual progress counters (`X/12`) for each document class.
  - **2×2 Document Grid (`.docs-grid-2x2`)**: Dedicated cards for `1. Extrato Conta Corrente (CC)`, `2. Aplicação Financeira (APL)`, `3. Relação Orçamentária (PCMGE056)`, and `4. Relação Extraorçamentária (PCMGE055)`, with inline page thumbnails (`PageThumbnailCard`) and high-res zoom modal (`PageZoomModal`).
