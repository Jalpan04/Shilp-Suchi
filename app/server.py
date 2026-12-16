"""Minimal FastAPI server for Shilp Suchi desktop application."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Body, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
import json
import threading

from .chatbot import SUPPORTED_PROVIDERS, answer_with_rag, load_ai_settings, stream_answer_with_rag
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
    if "provider" in payload:
        prov = str(payload["provider"] or "").strip().lower()
        if prov not in SUPPORTED_PROVIDERS:
            raise HTTPException(status_code=400, detail=f"Unsupported provider '{prov}'.")
        payload["provider"] = prov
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


def _validate_chat_payload(payload: dict[str, Any]) -> tuple[str, list[dict[str, Any]], str]:
    question = str(payload.get("question") or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")
    if len(question) > 2000:
        raise HTTPException(status_code=400, detail="Question is too long (max 2,000 characters).")
    raw_hist = payload.get("history")
    history: list[dict[str, Any]] = []
    if isinstance(raw_hist, list):
        for item in raw_hist[-24:]:
            if isinstance(item, dict):
                history.append({
                    "role": str(item.get("role") or ""),
                    "content": str(item.get("content") or "")[:4000],
                })
    mode = str(payload.get("mode") or "quick").strip().lower()
    if mode not in ("quick", "think", "converse"):
        mode = "quick"
    return question, history, mode


@app.post("/api/chat")
def api_chat(payload: dict[str, Any] = Body(...)):
    question, history, mode = _validate_chat_payload(payload)
    with ruleze_db() as conn:
        return answer_with_rag(conn, question, history=history, mode=mode)


@app.post("/api/chat/stream")
def api_chat_stream(request: Request, payload: dict[str, Any] = Body(...)):
    question, history, mode = _validate_chat_payload(payload)

    cancelled = threading.Event()

    def _gen():
        try:
            with ruleze_db() as conn:
                for ev in stream_answer_with_rag(
                    conn, question, history=history, mode=mode, is_cancelled=cancelled.is_set
                ):
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        except GeneratorExit:
            cancelled.set()
            raise
        finally:
            cancelled.set()

    return StreamingResponse(_gen(), media_type="text/event-stream")


@app.get("/api/chats")
def api_list_chats():
    with user_db() as conn:
        rows = conn.execute(
            """
            SELECT s.id, s.title, s.mode, s.pinned, s.created_at, s.updated_at,
                   COUNT(m.id) AS message_count
            FROM chat_sessions s
            LEFT JOIN chat_messages m ON m.session_id = s.id
            GROUP BY s.id
            ORDER BY s.pinned DESC, s.updated_at DESC
            LIMIT 100
            """
        ).fetchall()
    return {"ok": True, "chats": [dict(r) for r in rows]}


@app.get("/api/chats/{session_id}")
def api_get_chat(session_id: str):
    with user_db() as conn:
        sess = conn.execute("SELECT * FROM chat_sessions WHERE id = ?", (session_id,)).fetchone()
        if not sess:
            raise HTTPException(status_code=404, detail="Chat session not found.")
        msgs = conn.execute(
            "SELECT role, content, mode, citations_json, is_error, created_at FROM chat_messages WHERE session_id = ? ORDER BY id ASC",
            (session_id,),
        ).fetchall()
    out_msgs = []
    for m in msgs:
        try:
            cites = json.loads(m["citations_json"] or "[]")
        except Exception:
            cites = []
        out_msgs.append({
            "role": m["role"],
            "content": m["content"],
            "mode": m["mode"] or "",
            "citations": cites if isinstance(cites, list) else [],
            "isError": bool(m["is_error"]),
            "created_at": m["created_at"],
        })
    return {"ok": True, "session": dict(sess), "messages": out_msgs}


@app.post("/api/chats")
def api_save_chat(payload: dict[str, Any] = Body(...)):
    import uuid
    from datetime import datetime, timezone

    now = datetime.now(timezone.utc).isoformat()
    sid = str(payload.get("id") or "").strip() or uuid.uuid4().hex[:16]
    mode = str(payload.get("mode") or "quick").strip().lower()
    if mode not in ("quick", "think", "converse"):
        mode = "quick"
    messages = payload.get("messages")
    if not isinstance(messages, list):
        messages = []

    title = str(payload.get("title") or "").strip()
    if not title:
        for m in messages:
            if isinstance(m, dict) and m.get("role") == "user" and str(m.get("content") or "").strip():
                raw = " ".join(str(m["content"]).split())
                title = (raw[:56] + "…") if len(raw) > 56 else raw
                break
    if not title:
        title = "New conversation"

    with user_db() as conn:
        existing = conn.execute("SELECT created_at, title FROM chat_sessions WHERE id = ?", (sid,)).fetchone()
        created_at = existing["created_at"] if existing else now
        final_title = existing["title"] if (existing and not str(payload.get("title") or "").strip()) else title
        conn.execute(
            """
            INSERT INTO chat_sessions (id, title, mode, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET title=excluded.title, mode=excluded.mode, updated_at=excluded.updated_at
            """,
            (sid, final_title, mode, created_at, now),
        )
        conn.execute("DELETE FROM chat_messages WHERE session_id = ?", (sid,))
        for m in messages:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "user")
            content = str(m.get("content") or "")
            m_mode = str(m.get("mode") or "")
            cites = json.dumps(m.get("citations") or [], ensure_ascii=False)
            is_err = 1 if m.get("isError") else 0
            conn.execute(
                """
                INSERT INTO chat_messages (session_id, role, content, mode, citations_json, is_error, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (sid, role, content, m_mode, cites, is_err, now),
            )
    return {"ok": True, "id": sid, "title": title, "updated_at": now}


@app.patch("/api/chats/{session_id}")
def api_update_chat(session_id: str, payload: dict[str, Any] = Body(...)):
    with user_db() as conn:
        exists = conn.execute("SELECT 1 FROM chat_sessions WHERE id = ?", (session_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Chat session not found.")
        if "title" in payload:
            title = str(payload["title"] or "").strip() or "New conversation"
            conn.execute("UPDATE chat_sessions SET title = ? WHERE id = ?", (title, session_id))
        if "pinned" in payload:
            pinned = 1 if payload["pinned"] else 0
            conn.execute("UPDATE chat_sessions SET pinned = ? WHERE id = ?", (pinned, session_id))
    return {"ok": True}


@app.delete("/api/chats/{session_id}")
def api_delete_chat(session_id: str):
    with user_db() as conn:
        conn.execute("DELETE FROM chat_messages WHERE session_id = ?", (session_id,))
        conn.execute("DELETE FROM chat_sessions WHERE id = ?", (session_id,))
    return {"ok": True}


@app.post("/api/open-url")
def api_open_url(payload: dict[str, Any] = Body(...)):
    import webbrowser
    url = str(payload.get("url") or "").strip()
    if not url.startswith("https://"):
        raise HTTPException(status_code=400, detail="Only https URLs are allowed.")
    webbrowser.open(url, new=2)
    return {"ok": True}


ui_dir = get_ui_dir()
if (ui_dir / "static").is_dir():
    app.mount("/static", StaticFiles(directory=str(ui_dir / "static")), name="static")


@app.get("/")
def serve_index():
    return FileResponse(str(ui_dir / "index.html"))
