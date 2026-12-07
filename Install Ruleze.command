#!/bin/bash
set -e
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SUPPORT="$HOME/Library/Application Support/Ruleze"
APP_SRC="$APP_SUPPORT/app_src"
VENV_DIR="$APP_SUPPORT/venv"
APP_BUNDLE="$HOME/Applications/Ruleze.app"

osascript -e 'display dialog "Welcome to the Ruleze (NBC 2026) Setup Wizard.\n\nThis will install Ruleze into your Applications folder so you can launch it like a normal Mac app." buttons {"Cancel", "Install"} default button "Install" with title "Ruleze Installer"' >/dev/null

if ! command -v python3 >/dev/null 2>&1; then
  osascript -e 'display dialog "Python 3 is required to run Ruleze, but was not found on this Mac.\n\nClick Open Download Page to install Python 3, then run this installer again." buttons {"Cancel", "Open Download Page"} default button "Open Download Page" with icon caution with title "Ruleze Installer"' >/dev/null && open "https://www.python.org/downloads/macos/"
  exit 1
fi

osascript -e 'display notification "Installing Ruleze files and dependencies..." with title "Ruleze Installer"' >/dev/null 2>&1 || true

mkdir -p "$APP_SRC" "$HOME/Applications"
rm -rf "$APP_SRC"
mkdir -p "$APP_SRC"
cp -R "$SRC_DIR/app" "$APP_SRC/app"
cp -R "$SRC_DIR/ui" "$APP_SRC/ui"
mkdir -p "$APP_SRC/data"
cp "$SRC_DIR/data/ruleze.db" "$APP_SRC/data/ruleze.db"
cp "$SRC_DIR/launcher.py" "$APP_SRC/launcher.py"
cp "$SRC_DIR/requirements.txt" "$APP_SRC/requirements.txt"

if [ ! -x "$VENV_DIR/bin/python" ]; then
  python3 -m venv "$VENV_DIR"
  "$VENV_DIR/bin/pip" install --upgrade pip -q
fi
"$VENV_DIR/bin/pip" install -r "$APP_SRC/requirements.txt" -q

# Create a clickable Ruleze.app bundle in ~/Applications
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

cat > "$APP_BUNDLE/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Ruleze</string>
  <key>CFBundleDisplayName</key>
  <string>Ruleze</string>
  <key>CFBundleIdentifier</key>
  <string>com.ruleze.nbc2026</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>Ruleze</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
</dict>
</plist>
PLIST

cat > "$APP_BUNDLE/Contents/MacOS/Ruleze" << 'LAUNCHER'
#!/bin/bash
APP_SUPPORT="$HOME/Library/Application Support/Ruleze"
cd "$APP_SUPPORT/app_src" || exit 1
exec "$APP_SUPPORT/venv/bin/python" launcher.py
LAUNCHER
chmod +x "$APP_BUNDLE/Contents/MacOS/Ruleze"

CHOICE=$(osascript -e 'button returned of (display dialog "Ruleze is installed in ~/Applications/Ruleze.app.\n\nWould you like to launch Ruleze now?" buttons {"Done", "Launch Ruleze"} default button "Launch Ruleze" with title "Ruleze Installer")')
if [ "$CHOICE" = "Launch Ruleze" ]; then
  open "$APP_BUNDLE"
fi
