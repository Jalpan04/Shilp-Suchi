Ruleze (NBC 2026 Instant Search) — Mac Instructions
====================================================

1. Copy the entire "Ruleze-Mac" folder from the pendrive onto your Mac (for example, to your Desktop or Applications folder).
   (Running directly from a read-only/NTFS pendrive may be slower; copying to Desktop is recommended.)

2. Make sure Python 3 is installed on the Mac:
   Open Terminal and check:  python3 --version
   If not installed, download it from https://www.python.org/downloads/macos/

3. First-time launch (in Terminal):
   cd ~/Desktop/Ruleze-Mac
   chmod +x "Run Ruleze.command"
   ./"Run Ruleze.command"

   On first run, it creates a small private environment in ~/Library/Application Support/Ruleze/venv
   and installs fastapi, uvicorn, and httpx (requires internet once).
   After that, Ruleze works 100% offline for search, tables, and diagrams.

4. Future launches:
   Simply double-click "Run Ruleze.command" in Finder.
   (If macOS Gatekeeper blocks it, right-click "Run Ruleze.command" -> Open.)

5. Optional — Build a standalone Ruleze.app on the Mac:
   cd ~/Desktop/Ruleze-Mac
   "$HOME/Library/Application Support/Ruleze/venv/bin/pip" install pyinstaller
   "$HOME/Library/Application Support/Ruleze/venv/bin/python" build_exe.py
   This creates dist/Ruleze.app.
