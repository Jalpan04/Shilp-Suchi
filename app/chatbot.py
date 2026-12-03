"""Grounded RAG AI Assistant (Shilp Sawal) for Shilp Suchi (retrieves exact tables & clauses first, never invents limits)."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Any

import httpx

from .db import user_db
from .search import search_book

_DEFAULT_MODELS = {
    "groq": "openai/gpt-oss-120b",
    "gemini": "gemini-2.5-flash",
    "openai": "gpt-4o-mini",
    "anthropic": "claude-3-5-haiku-latest",
    "ollama": "qwen2.5:7b",
}


def load_ai_settings() -> dict[str, Any]:
    with user_db() as conn:
        rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
    cfg = {r["key"]: r["value"] for r in rows}
    provider = str(cfg.get("provider", "gemini")).strip().lower()
    model = str(cfg.get("model", "")).strip() or _DEFAULT_MODELS.get(provider, "gemini-2.5-flash")
    api_key = str(cfg.get("api_key", "")).strip()
    return {"provider": provider, "model": model, "api_key": api_key}


def _table_to_compact_md(headers: list[str], rows: list[list[str]], max_rows: int = 25) -> str:
    lines: list[str] = []
    if headers:
        lines.append(" | ".join(headers))
        lines.append(" | ".join("---" for _ in headers))
    for r in rows[:max_rows]:
        lines.append(" | ".join(r))
    if len(rows) > max_rows:
        lines.append(f"... ({len(rows) - max_rows} more rows)")
    return "\n".join(lines)


def _call_llm(cfg: dict[str, Any], prompt: str) -> str:
    provider = cfg["provider"]
    model = cfg["model"]
    api_key = cfg["api_key"]
    with httpx.Client(timeout=20.0) as client:
        if provider == "groq":
            resp = client.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={"model": model, "temperature": 0.1, "messages": [{"role": "user", "content": prompt}]},
            )
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"]
        if provider == "gemini":
            if api_key.startswith("AQ."):
                url = f"https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent?key={api_key}"
            else:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            resp = client.post(
                url,
                json={
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                    "generationConfig": {"temperature": 0.1},
                },
            )
            resp.raise_for_status()
            return resp.json()["candidates"][0]["content"]["parts"][0]["text"]
        if provider == "openai":
            resp = client.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={"model": model, "temperature": 0.1, "messages": [{"role": "user", "content": prompt}]},
            )
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"]
        if provider == "anthropic":
            resp = client.post(
                "https://api.anthropic.com/v1/messages",
                headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
                json={"model": model, "max_tokens": 1000, "temperature": 0.1, "messages": [{"role": "user", "content": prompt}]},
            )
            resp.raise_for_status()
            return resp.json()["content"][0]["text"]
        if provider == "ollama":
            resp = client.post(
                "http://127.0.0.1:11434/api/chat",
                json={"model": model, "stream": False, "messages": [{"role": "user", "content": prompt}]},
            )
            resp.raise_for_status()
            return resp.json()["message"]["content"]
    raise ValueError(f"Unsupported provider: {provider}")


def answer_with_rag(conn: sqlite3.Connection, question: str) -> dict[str, Any]:
    t0 = time.perf_counter()
    cfg = load_ai_settings()
    if cfg["provider"] != "ollama" and not cfg["api_key"]:
        return {
            "ok": False,
            "error": "No API key configured yet. Paste your API key in the Key icon above to chat.",
            "citations": [],
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }

    # Retrieve best matching tables & clauses locally (<40 ms)
    t_hits = search_book(conn, question, kind="table", limit=4)["results"]
    c_hits = search_book(conn, question, kind="clause", limit=5)["results"]
    f_hits = search_book(conn, question, kind="figure", limit=2)["results"]

    context_blocks: list[str] = []
    citations: list[dict[str, Any]] = []

    for h in t_hits:
        row = conn.execute("SELECT table_no, caption, page_number, headers_json, rows_json FROM book_tables WHERE id = ?", (h["id"],)).fetchone()
        if not row:
            continue
        md = _table_to_compact_md(json.loads(row["headers_json"]), json.loads(row["rows_json"]))
        context_blocks.append(f"[TABLE | {row['table_no']} — {row['caption']} | p. {row['page_number']}]\n{md}")
        t_no = row["table_no"] or "Table"
        label = t_no if f"p.{row['page_number']}" in t_no.replace(" ", "") else f"{t_no} (p. {row['page_number']})"
        citations.append({"kind": "table", "id": h["id"], "label": label, "page_number": row["page_number"], "code": t_no})

    for h in c_hits:
        row = conn.execute("SELECT clause_no, heading, page_number, text FROM clauses WHERE id = ?", (h["id"],)).fetchone()
        if not row:
            continue
        context_blocks.append(f"[CLAUSE {row['clause_no']} — {row['heading']} | p. {row['page_number']}]\n{(row['text'] or '')[:1400]}")
        citations.append({"kind": "clause", "id": h["id"], "label": f"Clause {row['clause_no']} (p. {row['page_number']})", "page_number": row["page_number"], "code": str(row["clause_no"])})

    for h in f_hits:
        citations.append({"kind": "figure", "id": h["id"], "label": f"{h['code']} (p. {h['page_number']})", "page_number": h["page_number"], "code": str(h["code"])})

    if not context_blocks:
        return {
            "ok": True,
            "answer": "No matching clauses or tables were found in NBC 2026 for that query. Try different architectural terms.",
            "citations": [],
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }

    prompt = (
        "You are Shilp Sawal, a practical code assistant for Indian architects using NBC 2026 (SP 7).\n"
        "Answer ONLY from the retrieved NBC 2026 excerpts below. Never guess or invent numbers.\n\n"
        "Style rules (strict):\n"
        "- Be brief and direct. Start with a 1-2 sentence plain-English answer giving the exact rule/number.\n"
        "- Use short bullet points for building-type variations or exceptions. Do NOT repeat the same info twice.\n"
        "- Always translate NBC codes into plain English (e.g., say 'Apartments / Hostels (A-I to A-III)' or 'Hotels (A-IV, A-V)', never drop bare codes like 'A-I' without explaining what building type it is).\n"
        "- Avoid large markdown tables unless the user asks for a full comparison.\n"
        "- Cite only the specific source(s) you actually used, inline at the end like [Clause 4.4.2.4.3.2, p. 2778].\n"
        "- If a value is missing from the snippets, state that in one short sentence.\n\n"
        f"Question: {question}\n\n"
        "Retrieved Excerpts:\n"
        + "\n\n---\n\n".join(context_blocks)
    )

    try:
        answer = _call_llm(cfg, prompt).strip()
        used_citations = [
            {"kind": c["kind"], "id": c["id"], "label": c["label"], "page_number": c["page_number"]}
            for c in citations
            if (c.get("code") and c["code"].lower() in answer.lower()) or f"p. {c['page_number']}" in answer or f"p.{c['page_number']}" in answer
        ]
        if not used_citations:
            used_citations = [
                {"kind": c["kind"], "id": c["id"], "label": c["label"], "page_number": c["page_number"]}
                for c in citations[:3]
            ]
        return {
            "ok": True,
            "answer": answer,
            "citations": used_citations,
            "provider": cfg["provider"],
            "model": cfg["model"],
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }
    except Exception as exc:
        err_msg = str(exc)
        if "key=" in err_msg:
            err_msg = err_msg.split("key=", 1)[0] + "key=***"
        return {
            "ok": False,
            "error": f"LLM call failed ({type(exc).__name__}: {err_msg[:140]}). Search results are still shown below.",
            "citations": citations,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }
