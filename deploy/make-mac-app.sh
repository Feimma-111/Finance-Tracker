#!/bin/bash
# Builds "Finance Tracker.app" in the project folder: a Mac app with the $ icon
# that you open like any other (double-click it, keep it in the Dock, or add it
# to Login Items) instead of running Finance Tracker.command. What the app does
# is in deploy/mac-app.applescript; its icon is deploy/mac-icon.svg.
#
#   deploy/make-mac-app.sh                 # build it
#   PORT=8001 deploy/make-mac-app.sh       # a server on another port
#   APP=/some/where.app deploy/make-mac-app.sh
#
# Run it again after moving the project folder, or after changing either file.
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

echo "Building the app..."
sed -e "s|__PROJECT__|$PROJECT|g" -e "s|__PORT__|$PORT|g" deploy/mac-app.applescript > "$WORK/app.applescript"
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
