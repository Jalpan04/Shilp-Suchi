"""Package Shilp Suchi into a portable app (`dist/ShilpSuchi/ShilpSuchi.exe` on Windows, `dist/ShilpSuchi.app` on macOS)."""

from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent


def main() -> None:
    sep = os.pathsep
    icon_path = ROOT / "ui" / "static" / ("logo-suchi.png" if sys.platform == "darwin" else "app.ico")
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--windowed",
        "--name",
        "ShilpSuchi",
        *(["--icon", str(icon_path)] if icon_path.exists() else []),
        *(["--hidden-import", "webview"] if sys.platform == "darwin" else []),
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
        out_path = ROOT / "dist" / "ShilpSuchi.app"
    else:
        out_path = ROOT / "dist" / "ShilpSuchi" / "ShilpSuchi.exe"
    print(f"Built portable Shilp Suchi app: {out_path} (exists={out_path.exists()})")


if __name__ == "__main__":
    main()
