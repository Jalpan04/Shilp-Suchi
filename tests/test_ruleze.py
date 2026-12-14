"""Targeted verification tests for Shilp Suchi search, citation precision, and RAG/history state."""

from __future__ import annotations

from pathlib import Path
import sys
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app import chatbot as chat_mod
from app.server import app


def test_search_definitions_tables_and_page_filters():
    with TestClient(app) as client:
        st = client.get("/api/stats").json()
        assert int(st["meta"]["clauses_count"]) == 8351
        assert int(st["meta"]["tables_count"]) == 916
        assert int(st["meta"]["figures_count"]) == 1226

        # 1. Definition lookup ("what is a ramp") must surface Cl. 2.56 (Definition: Ramp) at #1
        r_def = client.get("/api/search", params={"q": "what is a ramp"}).json()
        assert r_def["elapsed_ms"] < 150.0
        assert r_def["results"][0]["code"] == "2.56"
        assert "Ramp" in r_def["results"][0]["title"]

        # 2. Exact Table 5 lookup + filtered page jump ("p. 2778" with kind=table must be empty)
        r_tbl = client.get("/api/search", params={"q": "Table 5", "kind": "table"}).json()
        assert any(x["code"] == "Table 5" and "fire" in (x["part_name"] or "").lower() for x in r_tbl["results"])
        r_pg_filtered = client.get("/api/search", params={"q": "p. 2778", "kind": "table"}).json()
        assert r_pg_filtered["results"] == []


def test_citation_precision_no_false_positives():
    candidates = [
        {"kind": "clause", "id": 10, "code": "4.4", "label": "Cl. 4.4 · p. 2772", "page_number": 2772, "preview": "Exit"},
        {"kind": "clause", "id": 11, "code": "4.4.2.2", "label": "Cl. 4.4.2.2 · p. 2772", "page_number": 2772, "preview": "Travel"},
        {"kind": "table", "id": 20, "code": "Table 5", "label": "Table 5 · p. 1352", "page_number": 1352, "preview": "Concrete"},
        {"kind": "table", "id": 21, "code": "Table 5", "label": "Table 5 · p. 2775", "page_number": 2775, "preview": "Fire"},
    ]
    # Measurement "4.4 m" and shared page "p. 2772" must NOT attach Cl. 4.4 or the wrong Table 5 (p. 1352)
    ans = "Maximum travel distance is **22.5 m** and corridor width is **4.4 m**.\n\nRef: Cl. 4.4.2.2 (p. 2772) · Table 5 (p. 2775)"
    picked = chat_mod._pick_citations(ans, candidates)
    assert [(c["kind"], c["id"]) for c in picked] == [("clause", 11), ("table", 21)]


def test_rag_intents_streaming_and_saved_chat_persistence(monkeypatch):
    def fake_call_llm(cfg, messages, **kwargs):
        txt = messages[-1]["content"]
        if "classify an architect's message" in txt:
            if "Latest message: hi" in txt:
                return '{"intent": "chitchat", "queries": []}'
            return '{"intent": "code", "queries": ["travel distance assembly", "Table 4"]}'
        if "Latest message: hi" in txt or txt.strip() == "hi":
            return "Hey! Ask me any NBC 2026 question and I will check the exact clause or table."
        return "Maximum travel distance is **30.0 m**.\n\nRef: Cl. 4.4.2.2 (p. 2772)"

    def fake_stream_llm(cfg, messages, **kwargs):
        yield "Maximum travel distance is **30.0 m**.\n\n"
        yield "Ref: Cl. 4.4.2.2 (p. 2772)"

    monkeypatch.setattr(chat_mod, "load_ai_settings", lambda: {"provider": "gemini", "model": "gemini-2.5-flash", "api_key": "test"})
    monkeypatch.setattr(chat_mod, "_call_llm", fake_call_llm)
    monkeypatch.setattr(chat_mod, "_stream_llm", fake_stream_llm)

    with TestClient(app) as client:
        # Chitchat skips citations completely
        r_hi = client.post("/api/chat", json={"question": "hi"}).json()
        assert r_hi["ok"] is True and r_hi["citations"] == []

        # Live SSE stream yields deltas + grounded citation
        s_resp = client.post("/api/chat/stream", json={"question": "Travel distance for assembly?"})
        assert s_resp.status_code == 200 and '"type": "done"' in s_resp.text

        # Invalid provider rejected + renamed chat title & citations preserved on subsequent save
        assert client.put("/api/settings", json={"provider": "invalid_xyz"}).status_code == 400
        created = client.post(
            "/api/chats",
            json={
                "mode": "converse",
                "messages": [
                    {"role": "user", "content": "Staircase width?"},
                    {"role": "assistant", "content": "1.50 m", "mode": "converse", "citations": [{"kind": "clause", "id": 1, "label": "Cl. 4.4", "page_number": 2778}]},
                ],
            },
        ).json()
        sid = created["id"]
        assert client.patch(f"/api/chats/{sid}", json={"title": "School Stairs"}).status_code == 200
        # Subsequent auto-save without title must NOT overwrite "School Stairs"
        client.post("/api/chats", json={"id": sid, "mode": "converse", "messages": [{"role": "user", "content": "Staircase width?"}]})
        reloaded = client.get(f"/api/chats/{sid}").json()
        assert reloaded["session"]["title"] == "School Stairs"
        client.delete(f"/api/chats/{sid}")
