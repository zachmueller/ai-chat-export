#!/usr/bin/env bash
# Build a release binary and wrap it in an ad-hoc signed .app bundle.
# Output: build/AI Chat Export.app
set -euo pipefail

cd "$(dirname "$0")/.."

APP_NAME="AI Chat Export"
EXECUTABLE="AIChatExport"
BUNDLE_ID="local.ai-chat-export"
# The one place the version lives is ChatExportCore.version.
VERSION="$(sed -n 's/.*static let version = "\(.*\)".*/\1/p' Sources/ChatExportCore/ChatExportCore.swift)"
[[ -n "$VERSION" ]] || { echo "error: couldn't read ChatExportCore.version" >&2; exit 1; }
BUILD_NUMBER="$(git rev-list --count HEAD 2>/dev/null || echo 1)"

swift build -c release --product "$EXECUTABLE"
BIN_DIR="$(swift build -c release --show-bin-path)"

# SwiftPM's generated Bundle.module accessor looks for resource bundles at the .app root,
# where codesign rejects them. No target has resources today, so fail loudly if that changes.
shopt -s nullglob
resource_bundles=("$BIN_DIR"/*.bundle)
if (( ${#resource_bundles[@]} > 0 )); then
    echo "error: SwiftPM resource bundles found; bundle.sh doesn't handle them yet:" >&2
    printf '  %s\n' "${resource_bundles[@]}" >&2
    exit 1
fi

APP="build/$APP_NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN_DIR/$EXECUTABLE" "$APP/Contents/MacOS/$EXECUTABLE"

# App icon: drawn by scripts/make-icon.swift, then packed with iconutil (no asset catalog,
# because actool needs Xcode).
ICON_WORK="build/icon"
rm -rf "$ICON_WORK"
mkdir -p "$ICON_WORK"
swiftc -O -o "$ICON_WORK/make-icon" scripts/make-icon.swift
"$ICON_WORK/make-icon" "$ICON_WORK/AppIcon.iconset"
iconutil -c icns -o "$APP/Contents/Resources/AppIcon.icns" "$ICON_WORK/AppIcon.iconset"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>     <string>en</string>
    <key>CFBundleDisplayName</key>           <string>$APP_NAME</string>
    <key>CFBundleExecutable</key>            <string>$EXECUTABLE</string>
    <key>CFBundleIconFile</key>              <string>AppIcon</string>
    <key>CFBundleIdentifier</key>            <string>$BUNDLE_ID</string>
    <key>CFBundleInfoDictionaryVersion</key> <string>6.0</string>
    <key>CFBundleName</key>                  <string>$APP_NAME</string>
    <key>CFBundlePackageType</key>           <string>APPL</string>
    <key>CFBundleShortVersionString</key>    <string>$VERSION</string>
    <key>CFBundleVersion</key>               <string>$BUILD_NUMBER</string>
    <key>LSApplicationCategoryType</key>     <string>public.app-category.developer-tools</string>
    <key>LSMinimumSystemVersion</key>        <string>14.0</string>
    <key>NSHighResolutionCapable</key>       <true/>
    <key>NSPrincipalClass</key>              <string>NSApplication</string>
</dict>
</plist>
PLIST
plutil -lint -s "$APP/Contents/Info.plist"

codesign --force --sign - "$APP"
codesign --verify --strict "$APP"

echo "Built $APP ($VERSION, build $BUILD_NUMBER)"
