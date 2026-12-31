#!/bin/bash
# Builds "Finance Tracker.app" in the project folder: a Mac app with the $ icon
# that you open like any other (double-click it, keep it in the Dock, or add it
# to Login Items) instead of running Finance Tracker.command. Its icon is
# deploy/mac-icon.svg.
#
# With requirements-mac.txt installed, the app has a window of its own
# (deploy/mac-window.py). Without it, the app opens your browser
# (deploy/mac-app.applescript).
#
#   deploy/make-mac-app.sh                 # build it
#   BROWSER=1 deploy/make-mac-app.sh       # one that opens your browser anyway
#   PORT=8001 deploy/make-mac-app.sh       # a server on another port
#   APP=/some/where.app deploy/make-mac-app.sh
#
# Run it again after moving the project folder, changing those files, installing
# requirements-mac.txt, or moving to a newer Python (3.15 to 3.16).
# Uses only tools that come with macOS (QuickLook, sips, iconutil, osacompile,
# codesign).
set -euo pipefail

cd "$(dirname "$0")/.."
PROJECT="$(pwd)"
PORT="${PORT:-8000}"
APP="${APP:-$PROJECT/Finance Tracker.app}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

case "$PROJECT" in
  *\"*|*\\*) echo "The project folder's path can't contain \" or \\ (it goes into the app's script)." >&2; exit 1 ;;
esac

echo "Drawing the icon..."
qlmanage -t -s 1024 -o "$WORK" deploy/mac-icon.svg > /dev/null 2>&1
PNG="$WORK/mac-icon.svg.png"
[ -f "$PNG" ] || { echo "Couldn't render deploy/mac-icon.svg" >&2; exit 1; }
ICONSET="$WORK/AppIcon.iconset"
mkdir "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$PNG" --out "$ICONSET/icon_${size}x${size}.png" > /dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$PNG" --out "$ICONSET/icon_${size}x${size}@2x.png" > /dev/null
done
iconutil -c icns "$ICONSET" -o "$WORK/applet.icns"

# Python's starter program, which only Python from python.org or Homebrew has.
STARTER="$(.venv/bin/python -c 'import sys; print(sys.base_prefix)' 2>/dev/null || true)/Resources/Python.app/Contents/MacOS/Python"
if [ -z "${BROWSER:-}" ] && [ -x "$STARTER" ] && .venv/bin/python -c "import webview" 2>/dev/null; then
  echo "Building the app, with its own window..."
  rm -rf "$APP"
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cp "$WORK/applet.icns" "$APP/Contents/Resources/AppIcon.icns"
  cp deploy/mac-window.py "$APP/Contents/Resources/start.py"
  cp "$STARTER" "$APP/Contents/MacOS/python"
  {
    echo '#!/bin/bash'
    echo '# Made by deploy/make-mac-app.sh. Starts this app'"'"'s own copy of Python with the project'"'"'s packages.'
    echo 'HERE="$(cd "$(dirname "$0")" && pwd)"'
    printf 'export __PYVENV_LAUNCHER__=%q\n' "$PROJECT/.venv/bin/python"
    printf 'exec "$HERE/python" "$HERE/../Resources/start.py" %q %q\n' "$PROJECT" "$PORT"
  } > "$APP/Contents/MacOS/Finance Tracker"
  chmod +x "$APP/Contents/MacOS/Finance Tracker"
  # NSAllowsLocalNetworking: macOS otherwise refuses pages that aren't https, this Mac's own included.
  cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Finance Tracker</string>
  <key>CFBundleDisplayName</key><string>Finance Tracker</string>
  <key>CFBundleIdentifier</key><string>local.finance-tracker</string>
  <key>CFBundleExecutable</key><string>Finance Tracker</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.finance</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSDocumentsFolderUsageDescription</key><string>The Finance Tracker folder is in your Documents.</string>
  <key>NSDesktopFolderUsageDescription</key><string>The Finance Tracker folder is on your Desktop.</string>
</dict></plist>
PLIST
  codesign --force --sign - "$APP/Contents/MacOS/python" 2> /dev/null
  codesign --force --sign - "$APP" 2> /dev/null
  touch "$APP"
  echo "Done: $APP"
  echo "Double-click it, or drag it to the Dock. Closing its window stops the server it started,"
  echo "so to keep using it from your phone, minimize or hide the window instead."
  exit 0
fi

echo "Building the app, which opens your browser..."
[ -n "${BROWSER:-}" ] || echo "(For a window of its own, install requirements-mac.txt first, then run this again.)"
FOLDER="$(printf '%s' "$PROJECT" | sed 's/[&|]/\\&/g')"   # sed gives these two a meaning of their own
sed -e "s|__PROJECT__|$FOLDER|g" -e "s|__PORT__|$PORT|g" deploy/mac-app.applescript > "$WORK/app.applescript"
rm -rf "$APP"
osacompile -s -o "$APP" "$WORK/app.applescript"   # -s: stays open (in the Dock) while the server runs

# Our icon instead of the script icon. Newer macOS also puts one in Assets.car,
# named by CFBundleIconName, which would win, so drop both.
cp "$WORK/applet.icns" "$APP/Contents/Resources/applet.icns"
rm -f "$APP/Contents/Resources/Assets.car"
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleName Finance Tracker" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleName string Finance Tracker" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string local.finance-tracker" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier local.finance-tracker" "$PLIST"

# Changing files inside the app breaks osacompile's signature; sign it again
# (ad hoc: fine for an app you built on this Mac).
codesign --force --deep --sign - "$APP" 2> /dev/null
touch "$APP"   # so Finder picks up the new icon

echo "Done: $APP"
echo "Double-click it, or drag it to the Dock. Quitting it stops the server it started."
