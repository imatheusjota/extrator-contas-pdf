# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Municipal accountants and public-accounts analysts (prestação de contas municipal — FMAS, FMS, FME, Prefeituras) working on desktop browsers during monthly or annual accounting close and audit preparation.

## Product Purpose

Automate the collection, filtering, and packaging of 12 monthly municipal banking and payment PDFs from e-TCM Bahia (`Extrato CC`, `Aplicação APL`, `Relação Orçamentária PCMGE056`, and `Relação Extraorçamentária PCMGE055`), separating multi-account bank statements down to the exact pages of a target account (`X de Y`) so analysts can spot missing months, verify pages, and export clean monthly/ZIP deliverables.

## Positioning

Purpose-built for e-TCM Bahia municipal accounting workflows: combines automated 12-month e-TCM crawling and document classification matching with multi-page account-boundary extraction and visual page verification in one local-first tool.

## Operating Context

- Primary workflow: select municipality, management unit (e.g., FMAS, FMS, FME), fiscal year, and target bank account; run the 12-month e-TCM download/extraction; inspect the 12-month grid for missing or failed months; and export organized ZIP packages.
- Secondary workflows: manual multi-PDF upload/drag-and-drop, local Downloads folder sync, account catalog lookup/reuse, page-level thumbnail inspection with zoom modal, and extraction rule adjustments (such as companion pages).
- Users expect reliable, high-clarity operational software suited to daily accounting work.

## Capabilities and Constraints

- Must preserve all four document types (`Extrato CC`, `Aplicação APL`, `Relação Orçamentária PCMGE056`, `Relação Extraorçamentária PCMGE055`) and the 12-month view.
- Must preserve e-TCM Bahia crawl integration (`/api/tcm/*`), local Downloads sync, account catalog, page thumbnail selection/zoom modal, and ZIP export.
- Frontend stack: existing React + TypeScript + Vite application (`src/App.tsx`, `src/styles.css`, `index.html`).

## Brand Commitments

- User-requested redesign constraint: drastic visual overhaul away from generic "AI-generated" aesthetics toward a clean, practical, usual accounting software design.

## Product Principles

- **Immediate legibility of gaps**: missing months, failed downloads, and unfound accounts across the 12-month × 4-document matrix must stand out at a glance.
- **High-trust operational clarity**: prioritize scannable structure, tabular/grid precision, and predictable controls over decorative effects.
- **Low-friction repetition**: switching accounts, re-running failed months, and exporting ZIPs should take minimal clicks.
