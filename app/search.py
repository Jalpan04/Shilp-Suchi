"""Sub-50ms unified FTS5 + exact number/clause/table search engine for Ruleze."""

from __future__ import annotations

import json
import re
import sqlite3
import time
from typing import Any

_CLAUSE_EXACT_RE = re.compile(r"^\s*(?:cl\.?|clause)?\s*(\d+(?:\.\d+){1,6}|[A-Z]-\d+(?:\.\d+){0,4})\s*$", re.I)
_TABLE_EXACT_RE = re.compile(r"^\s*(table\s+\d+[A-Z]?(?:\.\d+)?)\s*$", re.I)
_PAGE_JUMP_RE = re.compile(r"^\s*(?:p\.?|page)\s*(\d{1,4})\s*$", re.I)
_NOISE_CLAUSE_RE = re.compile(r"^0\.\d+$")
_STOPWORDS = {
    "what", "is", "are", "the", "for", "of", "in", "to", "a", "an", "and", "or",
    "how", "much", "many", "minimum", "maximum", "min", "max", "required", "per",
    "nbc", "2026", "sp7", "sp", "show", "me", "find", "clause", "rule", "with", "on",
    "define", "meaning", "tell", "about", "does", "say",
}


def build_fts_query(raw: str, relax: bool = False) -> str:
    """Convert user search text cleanly into a safe SQLite FTS5 query."""
    cleaned = re.sub(r"[^\w\s.\-]", " ", (raw or "").strip())
    tokens = [t for t in cleaned.split() if t]
    if not tokens:
        return ""
    sig = [t for t in tokens if t.lower() not in _STOPWORDS and (len(t) > 1 or t.isdigit())] or tokens
    if relax:
        return " OR ".join(f'"{t}"*' if len(t) >= 3 and not re.match(r"^\d+(\.\d+)?$", t) else f'"{t}"' for t in sig[:8])
    return " AND ".join(f'"{t}"*' if len(t) >= 3 and not re.match(r"^\d+(\.\d+)?$", t) else f'"{t}"' for t in sig[:10])


def _highlight_text(text: str, terms: list[str], max_len: int = 220) -> str:
    clean = re.sub(r"\s+", " ", (text or "")).strip()
    if not clean:
        return ""
    low = clean.lower()
    pos = -1
    for t in terms:
        idx = low.find(t.lower())
        if idx != -1:
            pos = idx
            break
    if pos > 70 and len(clean) > max_len:
        start = max(0, pos - 60)
        snippet = "..." + clean[start : start + max_len].rsplit(" ", 1)[0]
    elif len(clean) > max_len:
        snippet = clean[:max_len].rsplit(" ", 1)[0] + "..."
    else:
        snippet = clean
    return snippet


def search_book(
    conn: sqlite3.Connection,
    query: str,
    kind: str = "all",
    part: str = "",
    limit: int = 40,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    q_raw = (query or "").strip()
    if not q_raw:
        return {"results": [], "elapsed_ms": 0.0, "total": 0}

    raw_terms = [t for t in re.split(r"[^\w.]+", q_raw) if len(t) >= 2]
    terms = [t for t in raw_terms if t.lower() not in _STOPWORDS] or raw_terms
    results: list[dict[str, Any]] = []
    part_filter = (part or "").strip().lower()

    # 1. Direct page jump ("p. 2772" or "page 2772")
    m_pg = _PAGE_JUMP_RE.match(q_raw)
    if m_pg:
        pno = int(m_pg.group(1))
        if kind in ("all", "table"):
            for r in conn.execute("SELECT id, table_no, caption, part_name, page_number, row_count, col_count FROM book_tables WHERE page_number = ?", (pno,)):
                if part_filter and part_filter not in (r["part_name"] or "").lower():
                    continue
                results.append({
                    "kind": "table", "id": r["id"], "code": r["table_no"], "title": r["caption"],
                    "part_name": r["part_name"], "page_number": r["page_number"],
                    "snippet": f"{r['row_count']} rows x {r['col_count']} cols", "score": 1000.0,
                })
        if kind in ("all", "figure"):
            fig_rows = _dedup_figures(
                conn.execute("SELECT id, fig_no, caption, part_name, page_number, bbox_json, length(image_blob) AS blob_len FROM figures WHERE page_number = ?", (pno,)).fetchall()
            )
            for r in fig_rows:
                if part_filter and part_filter not in (r["part_name"] or "").lower():
                    continue
                results.append({
                    "kind": "figure", "id": r["id"], "code": r["fig_no"], "title": r["caption"],
                    "part_name": r["part_name"], "page_number": r["page_number"],
                    "snippet": "Diagram / Figure image", "score": 950.0,
                })
        if kind in ("all", "clause"):
            for r in conn.execute("SELECT id, clause_no, heading, part_name, page_number, text FROM clauses WHERE page_number = ?", (pno,)):
                if part_filter and part_filter not in (r["part_name"] or "").lower():
                    continue
                results.append({
                    "kind": "clause", "id": r["id"], "code": r["clause_no"], "title": r["heading"] or f"Clause {r['clause_no']}",
                    "part_name": r["part_name"], "page_number": r["page_number"],
                    "snippet": _highlight_text(r["text"], []), "score": 900.0,
                })
        return {"results": results[:limit], "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2), "total": len(results), "terms": []}

    # 2. Exact Clause number match first
    m_cl = _CLAUSE_EXACT_RE.match(q_raw)
    if m_cl and kind in ("all", "clause"):
        cno = m_cl.group(1)
        exact_rows = conn.execute(
            "SELECT id, clause_no, heading, part_name, page_number, text, has_table, has_figure FROM clauses WHERE clause_no = ? OR clause_no LIKE ? ORDER BY length(clause_no), page_number LIMIT 20",
            (cno, f"{cno}.%"),
        ).fetchall()
        for r in exact_rows:
            if part_filter and part_filter not in (r["part_name"] or "").lower():
                continue
            results.append({
                "kind": "clause",
                "id": r["id"],
                "code": r["clause_no"],
                "title": r["heading"] or f"Clause {r['clause_no']}",
                "part_name": r["part_name"],
                "page_number": r["page_number"],
                "has_table": bool(r["has_table"]),
                "has_figure": bool(r["has_figure"]),
                "snippet": _highlight_text(r["text"], [cno]),
                "score": 500.0 if r["clause_no"] == cno else 350.0,
            })

    # 2b. Exact Table number match ("Table 5", "Table 7B")
    m_tb = _TABLE_EXACT_RE.match(q_raw)
    if m_tb and kind in ("all", "table"):
        tno = re.sub(r"\s+", " ", m_tb.group(1)).strip().lower()
        t_exact = conn.execute(
            "SELECT id, table_no, caption, part_name, page_number, row_count, col_count, search_text FROM book_tables WHERE lower(table_no) = ? ORDER BY page_number",
            (tno,),
        ).fetchall()
        seen_exact_tbl: set[tuple[int, str]] = set()
        for r in t_exact:
            if part_filter and part_filter not in (r["part_name"] or "").lower():
                continue
            dedup_key = (int(r["page_number"]), (r["caption"] or "").strip().lower())
            if dedup_key in seen_exact_tbl:
                continue
            seen_exact_tbl.add(dedup_key)
            part_bonus = 15.0 if ("fire" in (r["part_name"] or "").lower() or "development" in (r["part_name"] or "").lower()) else 0.0
            results.append({
                "kind": "table",
                "id": r["id"],
                "code": r["table_no"],
                "title": r["caption"],
                "part_name": r["part_name"],
                "page_number": r["page_number"],
                "row_count": r["row_count"],
                "col_count": r["col_count"],
                "snippet": _highlight_text(r["search_text"], [tno], 220),
                "score": 480.0 + part_bonus,
            })

    fts_strict = build_fts_query(q_raw, relax=False)
    fts_relax = build_fts_query(q_raw, relax=True)

    is_def_intent = bool(re.search(r"\b(what\s+is|what\s+are|define|definition|meaning)\b", q_raw, re.I))
    low_terms = [t.lower() for t in terms if len(t) >= 2]

    # 3. Tables FTS5 search (exact numbers + table headers/cells!)
    if kind in ("all", "table") and fts_strict:
        for fq, bonus in ((fts_strict, 110.0), (fts_relax, 8.0)):
            if not fq:
                continue
            sql = """
                SELECT t.id, t.table_no, t.caption, t.part_name, t.page_number,
                       t.row_count, t.col_count, t.search_text,
                       bm25(book_tables_fts, 8.0, 10.0, 1.0, 1.0) AS rank
                FROM book_tables_fts
                JOIN book_tables t ON t.id = book_tables_fts.rowid
                WHERE book_tables_fts MATCH ?
                ORDER BY rank LIMIT ?
            """
            try:
                t_rows = conn.execute(sql, (fq, limit)).fetchall()
            except sqlite3.OperationalError:
                t_rows = []
            seen_ids = {x["id"] for x in results if x["kind"] == "table"}
            for r in t_rows:
                if r["id"] in seen_ids:
                    continue
                if part_filter and part_filter not in (r["part_name"] or "").lower():
                    continue
                seen_ids.add(r["id"])
                t_no_low = (r["table_no"] or "").strip().lower()
                cap_low = (r["caption"] or "").lower()
                title_boost = 35.0 if t_no_low == q_raw.lower() else (12.0 if low_terms and all(t in cap_low for t in low_terms) else 0.0)
                if t_no_low == q_raw.lower() and "fire" in (r["part_name"] or "").lower():
                    title_boost += 8.0
                results.append({
                    "kind": "table",
                    "id": r["id"],
                    "code": r["table_no"],
                    "title": r["caption"],
                    "part_name": r["part_name"],
                    "page_number": r["page_number"],
                    "row_count": r["row_count"],
                    "col_count": r["col_count"],
                    "snippet": _highlight_text(r["search_text"], terms, 220),
                    "score": bonus + title_boost - float(r["rank"] or 0.0),
                })
            if len([x for x in results if x["kind"] == "table"]) >= 10:
                break

    # 4. Clauses FTS5 search
    if kind in ("all", "clause") and fts_strict:
        seen_cids = {x["id"] for x in results if x["kind"] == "clause"}
        for fq, bonus in ((fts_strict, 110.0), (fts_relax, 8.0)):
            if not fq:
                continue
            sql = """
                SELECT c.id, c.clause_no, c.heading, c.part_name, c.page_number, c.text,
                       c.has_table, c.has_figure,
                       bm25(clauses_fts, 2.0, 14.0, 1.0, 1.0) AS rank
                FROM clauses_fts
                JOIN clauses c ON c.id = clauses_fts.rowid
                WHERE clauses_fts MATCH ?
                ORDER BY rank LIMIT ?
            """
            try:
                c_rows = conn.execute(sql, (fq, limit)).fetchall()
            except sqlite3.OperationalError:
                c_rows = []
            for r in c_rows:
                if r["id"] in seen_cids:
                    continue
                if _NOISE_CLAUSE_RE.match(str(r["clause_no"] or "")):
                    continue
                if part_filter and part_filter not in (r["part_name"] or "").lower():
                    continue
                seen_cids.add(r["id"])
                head = r["heading"] or ""
                head_low = head.lower()
                txt_low = (r["text"] or "")[:120].lower()
                is_def_row = bool(re.match(r"^[a-z0-9,/()'\-\s]{2,60}\s*(?:—|–|--)\s+", txt_low))
                head_boost = 0.0
                if is_def_row and low_terms and any(t in head_low or t in txt_low.split("—")[0] for t in low_terms):
                    head_boost += 48.0 if is_def_intent else 18.0
                elif low_terms and all(t in head_low for t in low_terms):
                    head_boost += 16.0
                results.append({
                    "kind": "clause",
                    "id": r["id"],
                    "code": r["clause_no"],
                    "title": head or f"Clause {r['clause_no']}",
                    "part_name": r["part_name"],
                    "page_number": r["page_number"],
                    "has_table": bool(r["has_table"]),
                    "has_figure": bool(r["has_figure"]),
                    "snippet": _highlight_text(r["text"], terms, 220),
                    "score": bonus + head_boost - float(r["rank"] or 0.0),
                })
            if len([x for x in results if x["kind"] == "clause"]) >= 12:
                break

    # 5. Figures FTS5 search (diagrams & figures)
    if kind in ("all", "figure") and fts_strict:
        seen_fids = set()
        raw_fig_rows: list[sqlite3.Row] = []
        for fq, bonus in ((fts_strict, 85.0), (fts_relax, 4.0)):
            if not fq:
                continue
            sql = """
                SELECT f.id, f.fig_no, f.caption, f.part_name, f.page_number,
                       f.width_px, f.height_px, f.bbox_json, bm25(figures_fts) AS rank
                FROM figures_fts
                JOIN figures f ON f.id = figures_fts.rowid
                WHERE figures_fts MATCH ?
                ORDER BY rank LIMIT 30
            """
            try:
                f_rows = conn.execute(sql, (fq,)).fetchall()
            except sqlite3.OperationalError:
                f_rows = []
            for r in f_rows:
                if r["id"] in seen_fids:
                    continue
                if part_filter and part_filter not in (r["part_name"] or "").lower():
                    continue
                seen_fids.add(r["id"])
                raw_fig_rows.append((r, bonus))
            if len(raw_fig_rows) >= 15:
                break

        # Deduplicate overlapping / caption-only sub-crops on the same page
        by_page: dict[int, list[tuple[sqlite3.Row, float]]] = {}
        for r, bonus in raw_fig_rows:
            by_page.setdefault(r["page_number"], []).append((r, bonus))
        kept_fig_ids: set[int] = set()
        for p_items in by_page.values():
            deduped = _dedup_figures([r for r, _ in p_items])
            for d in deduped:
                kept_fig_ids.add(d["id"])
        for r, bonus in raw_fig_rows:
            if r["id"] not in kept_fig_ids:
                continue
            results.append({
                "kind": "figure",
                "id": r["id"],
                "code": r["fig_no"],
                "title": r["caption"],
                "part_name": r["part_name"],
                "page_number": r["page_number"],
                "snippet": f"Diagram ({r['width_px']}x{r['height_px']} px) — p. {r['page_number']}",
                "score": bonus - float(r["rank"] or 0.0),
            })

    # 6. Full-page FTS5 fallback if results are still sparse
    if kind == "all" and len(results) < 8 and fts_strict:
        seen_pages = {r["page_number"] for r in results}
        try:
            p_rows = conn.execute(
                """
                SELECT p.page_number, p.part_name, p.text, bm25(pages_fts) AS rank
                FROM pages_fts
                JOIN pages p ON p.page_number = pages_fts.rowid
                WHERE pages_fts MATCH ?
                ORDER BY rank LIMIT 12
                """,
                (fts_strict,),
            ).fetchall()
        except sqlite3.OperationalError:
            p_rows = []
        for r in p_rows:
            if r["page_number"] in seen_pages:
                continue
            if part_filter and part_filter not in (r["part_name"] or "").lower():
                continue
            results.append({
                "kind": "page",
                "id": r["page_number"],
                "code": f"Page {r['page_number']}",
                "title": r["part_name"] or f"Page {r['page_number']}",
                "part_name": r["part_name"],
                "page_number": r["page_number"],
                "snippet": _highlight_text(r["text"], terms, 220),
                "score": 25.0 - float(r["rank"] or 0.0),
            })

    results.sort(key=lambda x: x["score"], reverse=True)
    trimmed = results[:limit]
    return {
        "results": trimmed,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        "total": len(trimmed),
        "terms": terms,
    }


def _dedup_figures(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    """Drop blank decorative crops and sub-cropped/caption-only duplicate figures on the same page."""
    parsed: list[tuple[int, dict[str, Any], list[float] | None, float]] = []
    for idx, r in enumerate(rows):
        d = dict(r)
        blob_len = d.pop("blob_len", None)
        fno_chk = (d.get("fig_no") or "").strip().lower()
        if blob_len is not None and int(blob_len) < 1200 and fno_chk.startswith("figure (p."):
            continue
        bbox: list[float] | None = None
        area = 0.0
        raw_bb = d.pop("bbox_json", None)
        if raw_bb:
            try:
                bb = json.loads(raw_bb)
                if isinstance(bb, list) and len(bb) == 4:
                    bbox = [float(x) for x in bb]
                    area = max(0.0, bbox[2] - bbox[0]) * max(0.0, bbox[3] - bbox[1])
            except Exception:
                bbox = None
        if area == 0.0 and d.get("width_px") and d.get("height_px"):
            area = float(d["width_px"]) * float(d["height_px"])
        parsed.append((idx, d, bbox, area))

    parsed.sort(key=lambda x: x[3], reverse=True)
    kept: list[tuple[int, dict[str, Any], list[float] | None, float]] = []
    for idx, d, bb, area in parsed:
        fno = (d.get("fig_no") or "").strip().lower()
        is_generic = not fno or fno.startswith("figure (p.")
        dup = False
        for _, kd, kbb, karea in kept:
            if bb and kbb and area > 0:
                ix0 = max(bb[0], kbb[0])
                iy0 = max(bb[1], kbb[1])
                ix1 = min(bb[2], kbb[2])
                iy1 = min(bb[3], kbb[3])
                if ix1 > ix0 and iy1 > iy0:
                    inter = (ix1 - ix0) * (iy1 - iy0)
                    if inter / area >= 0.40:
                        dup = True
                        break
            kfno = (kd.get("fig_no") or "").strip().lower()
            if not is_generic and fno == kfno and karea >= area:
                dup = True
                break
        if dup:
            continue
        kept.append((idx, d, bb, area))

    kept.sort(key=lambda x: x[0])
    return [d for _, d, _, _ in kept]


def get_item_detail(conn: sqlite3.Connection, kind: str, item_id: int) -> dict[str, Any] | None:
    if kind == "table":
        row = conn.execute("SELECT * FROM book_tables WHERE id = ?", (item_id,)).fetchone()
        if not row:
            return None
        pno = row["page_number"]
        related_clauses = [
            dict(r) for r in conn.execute("SELECT id, clause_no, heading FROM clauses WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        ]
        related_figures = _dedup_figures(
            conn.execute("SELECT id, fig_no, caption, bbox_json, length(image_blob) AS blob_len FROM figures WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        )
        return {
            "kind": "table",
            "id": row["id"],
            "table_no": row["table_no"],
            "caption": row["caption"],
            "part_name": row["part_name"],
            "page_number": pno,
            "headers": json.loads(row["headers_json"] or "[]"),
            "rows": json.loads(row["rows_json"] or "[]"),
            "related_clauses": related_clauses,
            "related_figures": related_figures,
        }

    if kind == "clause":
        row = conn.execute("SELECT * FROM clauses WHERE id = ?", (item_id,)).fetchone()
        if not row:
            return None
        pno = row["page_number"]
        related_tables = [
            {
                "id": t["id"],
                "table_no": t["table_no"],
                "caption": t["caption"],
                "headers": json.loads(t["headers_json"] or "[]"),
                "rows": json.loads(t["rows_json"] or "[]"),
            }
            for t in conn.execute("SELECT * FROM book_tables WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        ]
        related_figures = _dedup_figures(
            conn.execute("SELECT id, fig_no, caption, width_px, height_px, bbox_json, length(image_blob) AS blob_len FROM figures WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        )
        return {
            "kind": "clause",
            "id": row["id"],
            "clause_no": row["clause_no"],
            "heading": row["heading"],
            "part_name": row["part_name"],
            "page_number": pno,
            "text": row["text"],
            "related_tables": related_tables,
            "related_figures": related_figures,
        }

    if kind == "figure":
        row = conn.execute(
            "SELECT id, fig_no, caption, part_name, page_number, width_px, height_px, mime_type FROM figures WHERE id = ?",
            (item_id,),
        ).fetchone()
        if not row:
            return None
        pno = row["page_number"]
        related_clauses = [
            dict(r) for r in conn.execute("SELECT id, clause_no, heading FROM clauses WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        ]
        return {
            "kind": "figure",
            **dict(row),
            "related_clauses": related_clauses,
        }

    if kind == "page":
        row = conn.execute("SELECT * FROM pages WHERE page_number = ?", (item_id,)).fetchone()
        if not row:
            return None
        pno = row["page_number"]
        tables = [
            {"id": t["id"], "table_no": t["table_no"], "caption": t["caption"], "headers": json.loads(t["headers_json"] or "[]"), "rows": json.loads(t["rows_json"] or "[]")}
            for t in conn.execute("SELECT * FROM book_tables WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        ]
        figures = _dedup_figures(
            conn.execute("SELECT id, fig_no, caption, bbox_json, length(image_blob) AS blob_len FROM figures WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        )
        clauses = [
            dict(c) for c in conn.execute("SELECT id, clause_no, heading, text FROM clauses WHERE page_number = ? ORDER BY id", (pno,)).fetchall()
        ]
        return {
            "kind": "page",
            "id": pno,
            "page_number": pno,
            "part_name": row["part_name"],
            "text": row["text"],
            "tables": tables,
            "figures": figures,
            "clauses": clauses,
        }

    return None
