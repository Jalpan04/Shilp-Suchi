"""SQLite schemas for Ruleze read-only knowledge base (`ruleze.db`) and user state (`user_data.db`)."""

from __future__ import annotations

RULEZE_SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS book_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sections (
    id INTEGER PRIMARY KEY,
    level INTEGER NOT NULL,
    title TEXT NOT NULL,
    start_page INTEGER NOT NULL,
    end_page INTEGER NOT NULL,
    parent_id INTEGER,
    breadcrumb TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pages (
    page_number INTEGER PRIMARY KEY,
    part_name TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT ''
);

CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
    part_name,
    text,
    content='pages',
    content_rowid='page_number',
    tokenize='porter unicode61'
);

CREATE TABLE IF NOT EXISTS clauses (
    id INTEGER PRIMARY KEY,
    clause_no TEXT NOT NULL,
    heading TEXT NOT NULL DEFAULT '',
    part_name TEXT NOT NULL DEFAULT '',
    page_number INTEGER NOT NULL,
    text TEXT NOT NULL,
    has_table INTEGER NOT NULL DEFAULT 0,
    has_figure INTEGER NOT NULL DEFAULT 0,
    bbox_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_clauses_no ON clauses(clause_no);
CREATE INDEX IF NOT EXISTS idx_clauses_page ON clauses(page_number);

CREATE VIRTUAL TABLE IF NOT EXISTS clauses_fts USING fts5(
    clause_no,
    heading,
    part_name,
    text,
    content='clauses',
    content_rowid='id',
    tokenize='porter unicode61'
);

CREATE TABLE IF NOT EXISTS book_tables (
    id INTEGER PRIMARY KEY,
    table_no TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    part_name TEXT NOT NULL DEFAULT '',
    page_number INTEGER NOT NULL,
    headers_json TEXT NOT NULL,
    rows_json TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    col_count INTEGER NOT NULL,
    search_text TEXT NOT NULL,
    bbox_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_book_tables_page ON book_tables(page_number);

CREATE VIRTUAL TABLE IF NOT EXISTS book_tables_fts USING fts5(
    table_no,
    caption,
    part_name,
    search_text,
    content='book_tables',
    content_rowid='id',
    tokenize='porter unicode61'
);

CREATE TABLE IF NOT EXISTS figures (
    id INTEGER PRIMARY KEY,
    fig_no TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    part_name TEXT NOT NULL DEFAULT '',
    page_number INTEGER NOT NULL,
    width_px INTEGER NOT NULL,
    height_px INTEGER NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'image/png',
    image_blob BLOB NOT NULL,
    bbox_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_figures_page ON figures(page_number);

CREATE VIRTUAL TABLE IF NOT EXISTS figures_fts USING fts5(
    fig_no,
    caption,
    part_name,
    content='figures',
    content_rowid='id',
    tokenize='porter unicode61'
);
"""

USER_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_kind TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(item_kind, item_id)
);

CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'quick',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    mode TEXT DEFAULT '',
    citations_json TEXT DEFAULT '[]',
    is_error INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, id);

CREATE TABLE IF NOT EXISTS answer_cache (
    cache_key TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    answer TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    model TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
"""
