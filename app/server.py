"""Minimal FastAPI server for Shilp Suchi desktop application."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Body
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
import json

from .chatbot import answer_with_rag, load_ai_settings, stream_answer_with_rag
from .db import get_ui_dir, init_user_db, ruleze_db, user_db
from .search import get_item_detail, search_book


@asynccontextmanager
async def _lifespan(_: FastAPI):
    init_user_db()
    yield


app = FastAPI(title="Shilp Suchi — NBC 2026 Instant Search", version="1.0.0", lifespan=_lifespan)


def _mask_key(raw: str) -> str:
    if not raw:
        return ""
    if len(raw) <= 4:
        return "****"
    return f"****{raw[-4:]}"


@app.get("/api/stats")
def get_stats():
    with ruleze_db() as conn:
        meta = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM book_meta").fetchall()}
        parts = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT part_name FROM clauses WHERE part_name != '' ORDER BY part_name"
            ).fetchall()
        ]
    ai_cfg = load_ai_settings()
    return {
        "meta": meta,
        "parts": parts,
        "ai_configured": bool(ai_cfg["api_key"]) or ai_cfg["provider"] == "ollama",
        "ai_provider": ai_cfg["provider"],
        "ai_model": ai_cfg["model"],
        "api_key_masked": _mask_key(ai_cfg["api_key"]),
    }


@app.get("/api/search")
def api_search(
    q: str = Query(..., min_length=1),
    kind: str = Query("all"),
    part: str = Query(""),
    limit: int = Query(40, ge=1, le=100),
):
    with ruleze_db() as conn:
        return search_book(conn, query=q, kind=kind, part=part, limit=limit)


@app.get("/api/item/{kind}/{item_id}")
def api_item_detail(kind: str, item_id: int):
    with ruleze_db() as conn:
        detail = get_item_detail(conn, kind, item_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Item not found.")
    return detail


@app.get("/api/figure/{fig_id}/image")
def api_figure_image(fig_id: int):
    with ruleze_db() as conn:
        row = conn.execute("SELECT image_blob, mime_type FROM figures WHERE id = ?", (fig_id,)).fetchone()
    if row is None or not row["image_blob"]:
        raise HTTPException(status_code=404, detail="Figure not found.")
    return Response(
        content=bytes(row["image_blob"]),
        media_type=row["mime_type"] or "image/png",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/toc")
def api_toc():
    with ruleze_db() as conn:
        rows = conn.execute(
            "SELECT id, level, title, start_page, end_page, breadcrumb FROM sections WHERE level <= 3 ORDER BY id LIMIT 400"
        ).fetchall()
    return {"sections": [dict(r) for r in rows]}


@app.get("/api/settings")
def api_get_settings():
    cfg = load_ai_settings()
    return {
        "provider": cfg["provider"],
        "model": cfg["model"],
        "api_key_configured": bool(cfg["api_key"]),
        "api_key_masked": _mask_key(cfg["api_key"]),
    }


@app.put("/api/settings")
def api_put_settings(payload: dict[str, Any] = Body(...)):
    with user_db() as conn:
        for k in ("provider", "model", "api_key"):
            if k not in payload:
                continue
            val = str(payload[k] or "").strip()
            if k == "api_key" and not val and not payload.get("clear_key"):
                continue
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (k, val),
            )
    return api_get_settings()


@app.post("/api/chat")
def api_chat(payload: dict[str, Any] = Body(...)):
    question = str(payload.get("question") or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")
    history = payload.get("history")
    if not isinstance(history, list):
        history = []
    mode = str(payload.get("mode") or "quick").strip().lower()
    if mode not in ("quick", "think", "converse"):
        mode = "quick"
    with ruleze_db() as conn:
        return answer_with_rag(conn, question, history=history, mode=mode)


@app.post("/api/chat/stream")
def api_chat_stream(payload: dict[str, Any] = Body(...)):
    question = str(payload.get("question") or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")
    history = payload.get("history")
    if not isinstance(history, list):
        history = []
    mode = str(payload.get("mode") or "quick").strip().lower()
    if mode not in ("quick", "think", "converse"):
        mode = "quick"

    def _gen():
        with ruleze_db() as conn:
            for ev in stream_answer_with_rag(conn, question, history=history, mode=mode):
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"

    return StreamingResponse(_gen(), media_type="text/event-stream")


ui_dir = get_ui_dir()
if (ui_dir / "static").is_dir():
    app.mount("/static", StaticFiles(directory=str(ui_dir / "static")), name="static")


@app.get("/")
def serve_index():
    return FileResponse(str(ui_dir / "index.html"))
