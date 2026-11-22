#!/usr/bin/env bash
# Build the app and install it where Launchpad and Spotlight find it.
#
#   scripts/install.sh              build, then install to ~/Applications (no admin needed)
#   scripts/install.sh --system     build, then install to /Applications (all users)
#   scripts/install.sh --uninstall  remove it from both locations
set -euo pipefail

cd "$(dirname "$0")/.."

APP_NAME="AI Chat Export"
BUNDLE_ID="local.ai-chat-export"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

usage() { sed -n '2,6s/^# \{0,1\}//p' "$0"; }

mode="user"
case "${1:-}" in
    "")           ;;
    --system)     mode="system" ;;
    --uninstall)  mode="uninstall" ;;
    -h|--help)    usage; exit 0 ;;
    *)            usage >&2; exit 2 ;;
esac

# Quit a running copy so the old binary isn't left running after it's replaced or removed.
quit_running() {
    if pgrep -f "/$APP_NAME.app/Contents/MacOS/" >/dev/null; then
        echo "Quitting the running $APP_NAME..."
        osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
        for _ in {1..20}; do
            pgrep -f "/$APP_NAME.app/Contents/MacOS/" >/dev/null || break
            sleep 0.25
        done
    fi
}

remove_app() {
    local app="$1"
    [[ -d "$app" ]] || return 0
    # Unregister first, so Spotlight and Launchpad drop the entry.
    "$LSREGISTER" -u "$app" 2>/dev/null || true
    rm -rf "$app"
    echo "Removed $app"
}

if [[ "$mode" == "uninstall" ]]; then
    quit_running
    remove_app "$HOME/Applications/$APP_NAME.app"
    if [[ -d "/Applications/$APP_NAME.app" ]]; then
        if [[ -w /Applications ]]; then
            remove_app "/Applications/$APP_NAME.app"
        else
            echo "/Applications/$APP_NAME.app needs admin rights to remove:" >&2
            echo "  sudo rm -rf \"/Applications/$APP_NAME.app\"" >&2
        fi
    fi
    exit 0
fi

if ! command -v swift >/dev/null 2>&1; then
    echo "error: Swift isn't installed. Install the Command Line Tools with:" >&2
    echo "  xcode-select --install" >&2
    exit 1
fi

if [[ "$mode" == "system" ]]; then
    DEST_DIR="/Applications"
    if [[ ! -w "$DEST_DIR" ]]; then
        echo "error: $DEST_DIR isn't writable by $(whoami). Run without --system to install to ~/Applications." >&2
        exit 1
    fi
else
    DEST_DIR="$HOME/Applications"
    mkdir -p "$DEST_DIR"
fi

scripts/bundle.sh

SRC="build/$APP_NAME.app"
DEST="$DEST_DIR/$APP_NAME.app"

quit_running
rm -rf "$DEST"
# ditto preserves the code signature and extended attributes.
ditto "$SRC" "$DEST"

# Register with Launch Services and ask Spotlight to index it now, not on its next pass.
"$LSREGISTER" -f "$DEST"
mdimport "$DEST" 2>/dev/null || true

# Installing to one location leaves an older copy in the other one visible in Spotlight.
other="$HOME/Applications/$APP_NAME.app"
[[ "$mode" == "system" ]] || other="/Applications/$APP_NAME.app"
if [[ -d "$other" ]]; then
    echo "note: an older copy is still at $other. Spotlight may show both." >&2
fi

echo
echo "Installed $DEST"
echo "Open it from Spotlight (⌘Space, then type \"$APP_NAME\") or with:"
echo "  open \"$DEST\""
