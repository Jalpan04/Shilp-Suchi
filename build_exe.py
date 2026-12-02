"""Package Ruleze into a portable app (`dist/Ruleze/Ruleze.exe` on Windows, `dist/Ruleze.app` on macOS)."""

from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent


def main() -> None:
    sep = os.pathsep
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--windowed",
        "--name",
        "Ruleze",
        "--add-data",
        f"ui{sep}ui",
        "--add-data",
        f"data/ruleze.db{sep}data",
        "--exclude-module", "PySide6",
        "--exclude-module", "shiboken6",
        "--exclude-module", "fitz",
        "--exclude-module", "pymupdf",
        "--exclude-module", "pandas",
        "--exclude-module", "numpy",
        "--exclude-module", "openpyxl",
        "--exclude-module", "ezdxf",
        "--exclude-module", "customtkinter",
        "--exclude-module", "tkinter",
        "--exclude-module", "matplotlib",
        "--exclude-module", "pytest",
        "launcher.py",
    ]
    subprocess.run(cmd, cwd=str(ROOT), check=True)
    if sys.platform == "darwin":
        out_path = ROOT / "dist" / "Ruleze.app"
    else:
        out_path = ROOT / "dist" / "Ruleze" / "Ruleze.exe"
    print(f"Built portable Ruleze app: {out_path} (exists={out_path.exists()})")


if __name__ == "__main__":
    main()
