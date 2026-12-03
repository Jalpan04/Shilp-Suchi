# Shilp Suchi — Instant NBC 2026 Lookup & Code Assistant

Self-contained desktop tool (Windows & macOS) for architects to search **NBC 2026 (SP 7, 2,999 pages)** instantaneously without carrying the PDF file.

## What Is Inside
- **`dist/ShilpSuchi/ShilpSuchi.exe`** (Windows) / **`ShilpSuchi.app`** (macOS): Portable double-click desktop application (`< 1s` startup).
- **Pre-indexed `ruleze.db`**:
  - `8,351` clauses (`clauses_fts`)
  - `916` structured tables with headers & cell rows (`book_tables_fts`)
  - `1,226` deduplicated diagram PNGs (`figures_fts`)
  - `2,999` full pages (`pages_fts`) and `2,132` TOC sections

## Everyday Usage
1. Double-click **`ShilpSuchi.exe`** (Windows) or **`ShilpSuchi.app`** (macOS).
2. Type any clause (`4.4.2.4.1`), table (`Table 5`), dimension (`22.5`), or term (`travel distance hostel`, `water closet`) to view exact tables, highlighted matching rows, clauses, and diagrams immediately.
3. Click **Ask Shilp Sawal** (top right) and enter your **API Key** (`Groq`, `Google Gemini`, `OpenAI`, `Anthropic`, or `Local Ollama`) to ask natural-language code questions grounded in the retrieved tables and clauses with clickable page citations.
