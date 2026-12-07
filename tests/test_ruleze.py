"""Verification tests for Ruleze search, tables, figures, and RAG chatbot."""

from __future__ import annotations

from pathlib import Path
import sys
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app import chatbot as chat_mod
from app.server import app


def test_search_tables_clauses_figures_and_rag(monkeypatch):
    with TestClient(app) as client:
        st = client.get("/api/stats").json()
        assert int(st["meta"]["clauses_count"]) == 8351
        assert int(st["meta"]["tables_count"]) == 916
        assert int(st["meta"]["figures_count"]) == 1588

        # Search exact travel distance -> should return fast hits including tables
        r1 = client.get("/api/search", params={"q": "travel distance"}).json()
        print("travel distance:", r1["elapsed_ms"], "ms | total:", r1["total"], "| top:", [(x["kind"], x["code"], x["page_number"]) for x in r1["results"][:5]])
        assert r1["elapsed_ms"] < 150.0
        assert r1["total"] > 0

        # Search exact clause 4.4.2.4.1
        r2 = client.get("/api/search", params={"q": "4.4.2.4.1"}).json()
        assert r2["results"][0]["code"] == "4.4.2.4.1"
        det = client.get(f"/api/item/clause/{r2['results'][0]['id']}").json()
        assert det["page_number"] == 2774

        # Search Table 5 -> inspect structured cells
        r3 = client.get("/api/search", params={"q": "Table 5", "kind": "table"}).json()
        print("Table 5 hits:", [(x["code"], x["title"], x["page_number"]) for x in r3["results"][:4]])
        assert len(r3["results"]) > 0
        t_det = client.get(f"/api/item/table/{r3['results'][0]['id']}").json()
        assert len(t_det["rows"]) > 0

        # Serve a figure PNG directly from SQLite (no PDF needed)
        fig = client.get("/api/search", params={"q": "staircase", "kind": "figure"}).json()
        assert len(fig["results"]) > 0
        img_resp = client.get(f"/api/figure/{fig['results'][0]['id']}/image")
        assert img_resp.status_code == 200
        assert img_resp.headers["content-type"] == "image/png"
        assert len(img_resp.content) > 500

        # RAG Chatbot grounded in retrieved tables & clauses
        monkeypatch.setattr(chat_mod, "load_ai_settings", lambda: {"provider": "gemini", "model": "gemini-2.5-flash", "api_key": "test"})
        monkeypatch.setattr(chat_mod, "_call_llm", lambda cfg, prompt: "Check Table 5 [p. 2775] and Clause 4.4.2.2 [p. 2772].")
        cr = client.post("/api/chat", json={"question": "What is the maximum travel distance?"}).json()
        assert cr["ok"] is True
        assert len(cr["citations"]) > 0
