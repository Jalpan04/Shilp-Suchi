"""Smart build-time extractor for `ruleze.db`.

Reuses the already sanitized `sections`, `pages`, `clauses`, and validated `page_regions`
(tables + figures) from Project 1's `nbc_checker.db`, then extracts full table headers/cells
and cropped compressed diagram images directly from `sp7_2026_nbc.pdf` for ONLY those pages.
At runtime, Ruleze needs zero PDF file.
"""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from typing import Any

try:
    import fitz  # type: ignore
except ImportError:
    fitz = None  # type: ignore

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.schema import RULEZE_SCHEMA_SQL  # noqa: E402

SRC_DB = Path(r"D:\Sangath Intenship\Project 1\nbc-checker\data\nbc_checker.db")
SRC_PDF = Path(r"D:\Sangath Intenship\Project 1\sp7_2026_nbc.pdf")
OUT_DB = ROOT / "data" / "ruleze.db"

_LIGATURES = str.maketrans({"\ufb01": "fi", "\ufb02": "fl", "\ufb00": "ff", "\ufb03": "ffi", "\ufb04": "ffl"})
_WATERMARK_RE = re.compile(r"(?:Free Standard provided by BIS|BSB Edge|Spam Spam|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})", re.I)
_TABLE_NO_RE = re.compile(r"\b(Table\s+\d+[A-Z]?(?:\.\d+)?)\b", re.I)
_FIG_NO_RE = re.compile(r"\b((?:Fig\.?|Figure)\s+\d+[A-Z]?(?:\.\d+)?)\b", re.I)
_DEF_TERM_RE = re.compile(r"^\s*([A-Z][A-Za-z0-9,/()'\-\s]{1,75}?)\s*(?:—|–|--)\s+\S")


def enrich_clause_headings(conn: sqlite3.Connection) -> int:
    """Backfill empty clause headings for NBC 'Term — ...' definitions and parent section headings."""
    rows = conn.execute("SELECT id, clause_no, heading, part_name, text FROM clauses ORDER BY id").fetchall()
    parent_headings: dict[tuple[str, str], str] = {}
    for r in rows:
        h = (r[2] or "").strip()
        if h:
            parent_headings[(r[3] or "", r[1] or "")] = h

    updates: list[tuple[str, int]] = []
    for cid, cno, heading, part, text in rows:
        if (heading or "").strip():
            continue
        first_line = ((text or "").strip().splitlines() or [""])[0].strip()
        m_def = _DEF_TERM_RE.match(first_line)
        parent_no = cno.rsplit(".", 1)[0] if "." in (cno or "") else ""
        parent_h = parent_headings.get((part or "", parent_no), "")
        is_terminology_parent = any(k in parent_h.lower() for k in ("terminology", "definition", "glossary"))
        if m_def and (is_terminology_parent or cno.startswith("2.") or len(m_def.group(1).split()) <= 6):
            term = re.sub(r"\s+", " ", m_def.group(1)).strip()
            updates.append((term, cid))
        elif parent_h:
            updates.append((parent_h, cid))

    if updates:
        conn.executemany("UPDATE clauses SET heading = ? WHERE id = ?", updates)
    return len(updates)


def _clean_cell(val: Any) -> str:
    txt = str(val or "").translate(_LIGATURES)
    txt = re.sub(r"(?<=\d)[\u2009\u00a0\u202f](?=\d)", "", txt)
    txt = re.sub(r"[\u2009\u00a0\u202f\s]+", " ", txt).strip()
    if _WATERMARK_RE.search(txt):
        return ""
    return txt


def _nearest_part(page_num: int, sections: list[tuple[int, str, int, int]]) -> str:
    best = ""
    for lvl, title, sp, ep in sections:
        if sp <= page_num <= ep and lvl <= 3:
            best = title
            if "PART" in title.upper():
                return title
    return best


def _reconstruct_table_from_words(page: fitz.Page, clip: fitz.Rect) -> list[list[str]]:
    """Reconstruct a multi-column table from word coordinates when PDF lacks vertical grid lines."""
    words = page.get_text("words", clip=clip) or []
    clean_words = []
    for w in words:
        x0, y0, x1, y1, txt = float(w[0]), float(w[1]), float(w[2]), float(w[3]), _clean_cell(w[4])
        if txt:
            clean_words.append((x0, y0, x1, y1, txt))
    if not clean_words:
        return []

    # 1. Group words into visual rows by y-center
    clean_words.sort(key=lambda w: ((w[1] + w[3]) * 0.5, w[0]))
    vrows: list[list[tuple[float, float, float, float, str]]] = []
    for w in clean_words:
        ym = (w[1] + w[3]) * 0.5
        if vrows and abs(ym - sum((x[1] + x[3]) * 0.5 for x in vrows[-1]) / len(vrows[-1])) <= 4.5:
            vrows[-1].append(w)
        else:
            vrows.append([w])

    # 2. Merge adjacent words on the same row into cells when x-gap <= 8pt
    cell_rows: list[list[tuple[float, float, str]]] = []
    for vr in vrows:
        vr.sort(key=lambda w: w[0])
        cells: list[tuple[float, float, str]] = []
        for x0, _, x1, _, txt in vr:
            if cells and (x0 - cells[-1][1]) <= 8.0:
                px0, _, ptxt = cells[-1]
                cells[-1] = (px0, max(cells[-1][1], x1), f"{ptxt} {txt}")
            else:
                cells.append((x0, x1, txt))
        cell_rows.append(cells)

    # 3. Infer column left-edges by clustering cell x0 starts (immune to wide cells or prose below)
    multi_rows = [cr for cr in cell_rows if len(cr) >= 2]
    if not multi_rows:
        return []
    x0_list = sorted(c[0] for cr in multi_rows for c in cr)
    col_clusters: list[list[float]] = []
    for x0 in x0_list:
        if col_clusters and x0 - (sum(col_clusters[-1]) / len(col_clusters[-1])) <= 36.0:
            col_clusters[-1].append(x0)
        else:
            col_clusters.append([x0])
    # Keep column anchors supported by at least 2 cells (or all if small table)
    min_sup = max(2, len(multi_rows) // 5) if len(multi_rows) >= 5 else 1
    anchors = [sum(cl) / len(cl) for cl in col_clusters if len(cl) >= min_sup]
    if len(anchors) < 2:
        anchors = [sum(cl) / len(cl) for cl in col_clusters]
    if len(anchors) < 2:
        return []

    # 4. Place every cell into the column whose anchor is closest to cell's left edge
    matrix: list[list[str]] = []
    for cr in cell_rows:
        row_out = [""] * len(anchors)
        for cx0, _, ctxt in cr:
            best_c = min(range(len(anchors)), key=lambda ci: abs(cx0 - anchors[ci]))
            row_out[best_c] = f"{row_out[best_c]} {ctxt}".strip() if row_out[best_c] else ctxt
        if any(row_out):
            matrix.append(row_out)
    return matrix


def _extract_page_artifacts(args: tuple[str, list[dict[str, Any]]]) -> dict[str, Any]:
    """Worker: extract structured table cells & cropped diagram images for one batch of pages."""
    pdf_path, page_jobs = args
    doc = fitz.open(pdf_path)
    out_tables: list[dict[str, Any]] = []
    out_figures: list[dict[str, Any]] = []

    try:
        for job in page_jobs:
            pno = int(job["page_number"])
            part_name = job["part_name"]
            page = doc[pno - 1]
            pw, ph = float(page.rect.width), float(page.rect.height)

            # 1. Extract structured tables clipped cleanly around validated table regions
            tbl_regions = job.get("tables", [])
            for tr in tbl_regions:
                bx = tr["bbox"]
                cap = _clean_cell(tr.get("caption") or "")
                clip = fitz.Rect(max(0.0, bx[0] - 8), max(0.0, bx[1] - 12), min(pw, bx[2] + 8), min(ph, bx[3] + 10))
                headers: list[str] = []
                rows: list[list[str]] = []

                tabs = []
                try:
                    tf = page.find_tables(clip=clip)
                    cand = list(tf.tables or [])
                    if cand:
                        best = max(cand, key=lambda t: t.row_count * max(1, t.col_count))
                        if best.col_count >= 2:
                            tabs = cand
                except Exception:
                    tabs = []

                cleaned_rows: list[list[str]] = []
                if tabs:
                    best_tab = max(tabs, key=lambda t: t.row_count * max(1, t.col_count))
                    raw_matrix = best_tab.extract() or []
                    cleaned_rows = [[_clean_cell(c) for c in r] for r in raw_matrix]
                    cleaned_rows = [r for r in cleaned_rows if any(c for c in r)]
                else:
                    cleaned_rows = _reconstruct_table_from_words(page, clip)

                if cleaned_rows:
                    ncols = max(len(r) for r in cleaned_rows)
                    keep_cols = [c for c in range(ncols) if any(c < len(r) and r[c] for r in cleaned_rows)]
                    if keep_cols:
                        cleaned_rows = [[r[c] if c < len(r) else "" for c in keep_cols] for r in cleaned_rows]
                    headers = cleaned_rows[0]
                    rows = cleaned_rows[1:] if len(cleaned_rows) > 1 else []
                else:
                    # Line-grouped text fallback inside validated table box (always captures numbers safely)
                    raw_lines = [ln.strip() for ln in page.get_text("text", clip=clip).splitlines() if _clean_cell(ln)]
                    if raw_lines:
                        headers = ["Line", "Table Content"]
                        rows = [[str(i + 1), _clean_cell(ln)] for i, ln in enumerate(raw_lines)]

                if not cap:
                    # Check just above bbox for Table caption
                    above_clip = fitz.Rect(0.0, max(40.0, bx[1] - 42), pw, max(40.0, bx[1] + 2))
                    for line in page.get_text("text", clip=above_clip).splitlines():
                        cl = _clean_cell(line)
                        if _TABLE_NO_RE.search(cl):
                            cap = cl[:180]
                            break

                m_tno = _TABLE_NO_RE.search(cap)
                tno = m_tno.group(1) if m_tno else f"Table (p.{pno})"

                # Denormalize headers + cells so FTS5 matches e.g. "Assembly travel distance 30"
                search_chunks = [tno, cap, part_name]
                if headers:
                    search_chunks.append(" | ".join(h for h in headers if h))
                for r in rows:
                    paired = []
                    for ci, val in enumerate(r):
                        if not val:
                            continue
                        hdr = headers[ci] if ci < len(headers) and headers[ci] else ""
                        paired.append(f"{hdr}: {val}" if hdr else val)
                    if paired:
                        search_chunks.append(" | ".join(paired))

                out_tables.append(
                    {
                        "table_no": tno,
                        "caption": cap or tno,
                        "part_name": part_name,
                        "page_number": pno,
                        "headers_json": json.dumps(headers, ensure_ascii=False),
                        "rows_json": json.dumps(rows, ensure_ascii=False),
                        "row_count": len(rows),
                        "col_count": len(headers),
                        "search_text": "\n".join(search_chunks),
                        "bbox_json": json.dumps(bx),
                    }
                )

            # 2. Extract cropped figure/diagram PNGs (vector linework stays tiny & sharp as PNG)
            # Resolve captions first, then deduplicate overlapping / caption-only sub-crops on the same page
            fig_candidates: list[dict[str, Any]] = []
            for fr in job.get("figures", []):
                bx = fr["bbox"]
                clip = fitz.Rect(max(0.0, bx[0] - 8), max(0.0, bx[1] - 12), min(pw, bx[2] + 8), min(ph, bx[3] + 12))
                if clip.width < 20 or clip.height < 20:
                    continue
                cap = _clean_cell(fr.get("caption") or "")
                if not cap:
                    near_clip = fitz.Rect(0.0, max(40.0, bx[1] - 28), pw, min(ph - 45.0, bx[3] + 34))
                    for line in page.get_text("text", clip=near_clip).splitlines():
                        cl = _clean_cell(line)
                        if _FIG_NO_RE.search(cl):
                            cap = cl[:180]
                            break
                m_fno = _FIG_NO_RE.search(cap)
                fno = m_fno.group(1) if m_fno else f"Figure (p.{pno})"
                area = max(0.0, bx[2] - bx[0]) * max(0.0, bx[3] - bx[1])
                fig_candidates.append({"bbox": bx, "clip": clip, "cap": cap, "fno": fno, "area": area})

            fig_candidates.sort(key=lambda f: f["area"], reverse=True)
            kept_figs: list[dict[str, Any]] = []
            for fc in fig_candidates:
                bx, area, fno = fc["bbox"], fc["area"], fc["fno"].lower()
                is_generic = fno.startswith("figure (p.")
                dup = False
                for kf in kept_figs:
                    kb = kf["bbox"]
                    inter = max(0.0, min(bx[2], kb[2]) - max(bx[0], kb[0])) * max(0.0, min(bx[3], kb[3]) - max(bx[1], kb[1]))
                    if area > 0 and inter / area >= 0.40:
                        dup = True
                    elif not is_generic and fno == kf["fno"].lower():
                        dup = True
                    if dup:
                        if len(fc["cap"]) > len(kf["cap"]):
                            kf["cap"] = fc["cap"]
                        break
                if not dup:
                    kept_figs.append(fc)

            for kf in kept_figs:
                bx, clip, cap, fno = kf["bbox"], kf["clip"], kf["cap"], kf["fno"]
                # Target ~950px max dimension, grayscale for diagrams -> crisp text + tiny bytes
                scale = min(1.8, 950.0 / max(clip.width, clip.height, 1.0))
                scale = max(1.0, scale)
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, colorspace=fitz.csGRAY, alpha=False)
                blob = pix.tobytes("png")
                out_figures.append(
                    {
                        "fig_no": fno,
                        "caption": cap or fno,
                        "part_name": part_name,
                        "page_number": pno,
                        "width_px": pix.width,
                        "height_px": pix.height,
                        "mime_type": "image/png",
                        "image_blob": blob,
                        "bbox_json": json.dumps(bx),
                    }
                )
    finally:
        doc.close()

    return {"tables": out_tables, "figures": out_figures}


def build_ruleze_db(src_db: Path = SRC_DB, src_pdf: Path = SRC_PDF, out_db: Path = OUT_DB) -> dict[str, Any]:
    t0 = time.perf_counter()
    if not src_db.is_file():
        raise FileNotFoundError(f"Missing Project 1 database: {src_db}")
    if not src_pdf.is_file():
        raise FileNotFoundError(f"Missing source PDF: {src_pdf}")

    out_db.parent.mkdir(parents=True, exist_ok=True)
    if out_db.exists():
        out_db.unlink()

    src = sqlite3.connect(str(src_db))
    src.row_factory = sqlite3.Row
    dst = sqlite3.connect(str(out_db))
    dst.executescript(RULEZE_SCHEMA_SQL)

    # 1. Copy TOC sections, pages, and clauses directly from Project 1
    sec_rows = src.execute(
        "SELECT id, level, title, volume, part, section, start_page, end_page FROM sections ORDER BY id"
    ).fetchall()
    dst.executemany(
        "INSERT INTO sections (id, level, title, start_page, end_page, parent_id, breadcrumb) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (
                r["id"],
                r["level"],
                r["title"],
                r["start_page"],
                r["end_page"],
                None,
                " > ".join(p for p in (r["volume"], r["part"], r["section"] or r["title"]) if p),
            )
            for r in sec_rows
        ],
    )

    page_rows = src.execute("SELECT page_num, part, section, text FROM pages ORDER BY page_num").fetchall()
    page_part_map = {int(r["page_num"]): (r["part"] or r["section"] or "") for r in page_rows}
    page_tuples = [
        (int(r["page_num"]), r["part"] or r["section"] or "", (r["text"] or "").translate(_LIGATURES))
        for r in page_rows
    ]
    dst.executemany("INSERT INTO pages (page_number, part_name, text) VALUES (?, ?, ?)", page_tuples)

    clause_rows = src.execute(
        "SELECT clause_no, heading, part, section_path, page_num, text, has_table, has_figure, bbox_json FROM clauses ORDER BY id"
    ).fetchall()
    clause_tuples = [
        (
            r["clause_no"],
            (r["heading"] or "").translate(_LIGATURES),
            r["part"] or r["section_path"] or page_part_map.get(int(r["page_num"]), ""),
            int(r["page_num"]),
            (r["text"] or "").translate(_LIGATURES),
            int(r["has_table"] or 0),
            int(r["has_figure"] or 0),
            r["bbox_json"],
        )
        for r in clause_rows
    ]
    dst.executemany(
        "INSERT INTO clauses (clause_no, heading, part_name, page_number, text, has_table, has_figure, bbox_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        clause_tuples,
    )
    enrich_clause_headings(dst)

    # 2. Group ONLY pages with table/figure regions for PDF cell + cropped diagram extraction
    reg_rows = src.execute(
        "SELECT page_num, region_type, bbox_json, caption FROM page_regions ORDER BY page_num, id"
    ).fetchall()
    jobs_by_page: dict[int, dict[str, Any]] = {}
    for rr in reg_rows:
        pno = int(rr["page_num"])
        bx = json.loads(rr["bbox_json"])
        j = jobs_by_page.setdefault(pno, {"page_number": pno, "part_name": page_part_map.get(pno, ""), "tables": [], "figures": []})
        item = {"bbox": bx, "caption": rr["caption"] or ""}
        if rr["region_type"] == "table":
            j["tables"].append(item)
        else:
            j["figures"].append(item)

    src.close()

    all_jobs = [jobs_by_page[p] for p in sorted(jobs_by_page)]
    workers = min(8, max(2, (os.cpu_count() or 4) - 2))
    chunk_size = max(1, (len(all_jobs) + workers - 1) // workers)
    chunks = [(str(src_pdf), all_jobs[i : i + chunk_size]) for i in range(0, len(all_jobs), chunk_size)]

    total_tables = 0
    total_figures = 0
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for res in pool.map(_extract_page_artifacts, chunks):
            if res["tables"]:
                dst.executemany(
                    """
                    INSERT INTO book_tables (
                        table_no, caption, part_name, page_number,
                        headers_json, rows_json, row_count, col_count, search_text, bbox_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            t["table_no"], t["caption"], t["part_name"], t["page_number"],
                            t["headers_json"], t["rows_json"], t["row_count"], t["col_count"],
                            t["search_text"], t["bbox_json"],
                        )
                        for t in res["tables"]
                    ],
                )
                total_tables += len(res["tables"])
            if res["figures"]:
                dst.executemany(
                    """
                    INSERT INTO figures (
                        fig_no, caption, part_name, page_number,
                        width_px, height_px, mime_type, image_blob, bbox_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            fg["fig_no"], fg["caption"], fg["part_name"], fg["page_number"],
                            fg["width_px"], fg["height_px"], fg["mime_type"],
                            sqlite3.Binary(fg["image_blob"]), fg["bbox_json"],
                        )
                        for fg in res["figures"]
                    ],
                )
                total_figures += len(res["figures"])

    # 3. Populate all FTS5 indexes in one pass and compact DB
    dst.execute("INSERT INTO pages_fts(pages_fts) VALUES('rebuild')")
    dst.execute("INSERT INTO clauses_fts(clauses_fts) VALUES('rebuild')")
    dst.execute("INSERT INTO book_tables_fts(book_tables_fts) VALUES('rebuild')")
    dst.execute("INSERT INTO figures_fts(figures_fts) VALUES('rebuild')")

    meta = {
        "book_title": "National Building Construction Standards 2026 (SP 7)",
        "pages_count": str(len(page_tuples)),
        "sections_count": str(len(sec_rows)),
        "clauses_count": str(len(clause_tuples)),
        "tables_count": str(total_tables),
        "figures_count": str(total_figures),
        "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    dst.executemany("INSERT INTO book_meta (key, value) VALUES (?, ?)", list(meta.items()))
    dst.commit()
    dst.execute("VACUUM")
    dst.close()

    elapsed = round(time.perf_counter() - t0, 2)
    size_mb = round(out_db.stat().st_size / (1024 * 1024), 2)
    return {**meta, "elapsed_sec": elapsed, "size_mb": size_mb, "out_db": str(out_db)}


if __name__ == "__main__":
    info = build_ruleze_db()
    print(json.dumps(info, indent=2))
