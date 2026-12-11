"""Path resolution and SQLite helpers for Ruleze (source + PyInstaller frozen safe)."""

from __future__ import annotations

from contextlib import contextmanager
import os
from pathlib import Path
import sqlite3
import sys
from typing import Iterator

from .schema import USER_SCHEMA_SQL


def get_bundle_root() -> Path:
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            p = Path(meipass)
            if (p / "data" / "ruleze.db").is_file():
                return p
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


def get_user_data_dir() -> Path:
    candidates = []
    if os.environ.get("RULEZE_USER_DIR"):
        candidates.append(Path(os.environ["RULEZE_USER_DIR"]))
    if sys.platform == "darwin":
        candidates.append(Path.home() / "Library" / "Application Support" / "ShilpSuchi")
    if os.environ.get("LOCALAPPDATA"):
        candidates.append(Path(os.environ["LOCALAPPDATA"]) / "ShilpSuchi")
    candidates.append(get_bundle_root() / "user_data")
    import tempfile

    candidates.append(Path(tempfile.gettempdir()) / "ShilpSuchi")
    for d in candidates:
        try:
            d.mkdir(parents=True, exist_ok=True)
            return d
        except OSError:
            continue
    return get_bundle_root()


def get_ruleze_db_path() -> Path:
    return get_bundle_root() / "data" / "ruleze.db"


def get_user_db_path() -> Path:
    return get_user_data_dir() / "user_data.db"


def get_ui_dir() -> Path:
    return get_bundle_root() / "ui"


@contextmanager
def ruleze_db() -> Iterator[sqlite3.Connection]:
    db_path = get_ruleze_db_path()
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def init_user_db() -> None:
    p = get_user_db_path()
    conn = sqlite3.connect(str(p), check_same_thread=False, timeout=15.0)
    try:
        conn.executescript(USER_SCHEMA_SQL)
        try:
            conn.execute("ALTER TABLE chat_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
        except sqlite3.OperationalError:
            pass
        conn.commit()
    finally:
        conn.close()


@contextmanager
def user_db() -> Iterator[sqlite3.Connection]:
    p = get_user_db_path()
    if not p.exists():
        init_user_db()
    conn = sqlite3.connect(str(p), check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
