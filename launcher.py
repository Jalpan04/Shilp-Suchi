"""Desktop launcher for Shilp Suchi: starts silent local server and opens dedicated app window."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from app.server import app


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _find_app_browser() -> str | None:
    if sys.platform == "darwin":
        candidates = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            shutil.which("google-chrome"),
        ]
    else:
        candidates = [
            shutil.which("msedge"),
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            shutil.which("chrome"),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        ]
    for c in candidates:
        if c and Path(c).is_file():
            return str(c)
    return None


def _get_profile_dir() -> Path:
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("LOCALAPPDATA", str(Path.home())))
    return base / "ShilpSuchi" / "window_profile"


def main() -> None:
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")

    port = _find_free_port()
    url = f"http://127.0.0.1:{port}"

    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        access_log=False,
        log_config=None,
    )
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()

    # Wait until local server responds (verify health before opening window)
    server_ready = False
    for _ in range(75):
        if not t.is_alive():
            break
        try:
            with urllib.request.urlopen(f"{url}/api/stats", timeout=0.5) as resp:
                if resp.status == 200:
                    server_ready = True
                    break
        except Exception:
            time.sleep(0.08)

    if not server_ready:
        server.should_exit = True
        raise RuntimeError(f"Shilp Suchi local server failed to start on {url}")

    # On macOS (or if pywebview is installed), prefer native WebView so Chrome tabs never open
    try:
        import webview  # type: ignore

        webview.create_window("Shilp Suchi", url, width=1320, height=860, min_size=(900, 620))
        webview.start()
        server.should_exit = True
        return
    except Exception:
        pass

    browser = _find_app_browser()
    if browser:
        user_profile = _get_profile_dir()
        user_profile.mkdir(parents=True, exist_ok=True)
        proc = subprocess.Popen(
            [
                browser,
                f"--app={url}",
                "--new-window",
                "--no-first-run",
                "--no-default-browser-check",
                f"--user-data-dir={user_profile}",
                "--window-size=1320,860",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        proc.wait()
        server.should_exit = True
    else:
        webbrowser.open(url)
        try:
            while t.is_alive():
                time.sleep(0.5)
        except KeyboardInterrupt:
            server.should_exit = True


if __name__ == "__main__":
    main()
