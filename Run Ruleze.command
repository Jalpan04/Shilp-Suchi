#!/bin/bash
set -e
cd "$(dirname "$0")"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is not installed. Please install Python 3 from https://www.python.org/downloads/macos/ and try again."
  read -p "Press Enter to exit..."
  exit 1
fi

VENV_DIR="$HOME/Library/Application Support/Ruleze/venv"
if [ ! -x "$VENV_DIR/bin/python" ]; then
  echo "First-time setup: creating local environment and installing dependencies..."
  mkdir -p "$(dirname "$VENV_DIR")"
  python3 -m venv "$VENV_DIR"
  "$VENV_DIR/bin/pip" install --upgrade pip -q
  "$VENV_DIR/bin/pip" install -r requirements.txt
fi

echo "Starting Ruleze..."
"$VENV_DIR/bin/python" launcher.py
