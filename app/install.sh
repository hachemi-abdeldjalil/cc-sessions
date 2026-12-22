#!/bin/zsh
# Installs the cc-sessions command and the "CC Sessions" menu bar app. Safe to re-run.
set -e
SRC=${0:A:h}
D=~/.local/share/cc-sessions
APP=~/Applications/"CC Sessions.app"

mkdir -p $D ~/.local/bin "$APP/Contents/MacOS"
cp "$SRC/sessions_dashboard.py" $D/cc_sessions.py
cp "$SRC/cc_sessions.html" "$SRC/menubar.swift" $D/
chmod +x $D/cc_sessions.py
ln -sf $D/cc_sessions.py ~/.local/bin/cc-sessions

swiftc -O "$SRC/menubar.swift" -o "$APP/Contents/MacOS/CCSessions"
cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.cc-sessions</string>
  <key>CFBundleName</key><string>CC Sessions</string>
  <key>CFBundleExecutable</key><string>CCSessions</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>14.4</string>
  <key>LSUIElement</key><true/>
</dict></plist>
EOF
codesign --force -s - "$APP"

pkill -x CCSessions 2>/dev/null || true
while pgrep -x CCSessions >/dev/null; do sleep 0.2; done  # opening while it still quits fails with -600
# macOS can refuse (-600) for a moment after the old copy quits
for i in {1..10}; do open "$APP" 2>/dev/null && break; sleep 0.5; done
pgrep -x CCSessions >/dev/null || { sleep 1; pgrep -x CCSessions >/dev/null; } || { echo "CC Sessions did not start" >&2; exit 1; }
echo "Installed: cc-sessions command + $APP"
