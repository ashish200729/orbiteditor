#!/usr/bin/env bash
set -euo pipefail

REPO="${ORBIT_UPDATE_REPO:-ashish200729/orbiteditor}"
REF="${ORBIT_INSTALL_REF:-main}"
RAW_BASE="${ORBIT_INSTALL_BASE_URL:-https://raw.githubusercontent.com/$REPO/$REF/scripts}"
MANIFEST_URL="${ORBIT_UPDATE_MANIFEST_URL:-${MANIFEST_URL:-https://raw.githubusercontent.com/$REPO/$REF/update/latest.json}}"

case "$(uname -s)" in
	Linux)
		SCRIPT=install-linux.sh
		;;
	Darwin)
		SCRIPT=install-macos.sh
		;;
	*)
		echo "This installer supports Linux and macOS, not $(uname -s)." >&2
		echo "Windows installers: https://github.com/$REPO/releases/latest" >&2
		exit 1
		;;
esac

TMP_DIR="$(mktemp -d)"
TMP_SCRIPT="$TMP_DIR/scripts/$SCRIPT"
mkdir -p "$TMP_DIR/scripts"
trap 'rm -rf "$TMP_DIR"' EXIT
curl --fail --location --silent --show-error --proto '=https' --tlsv1.2 "$RAW_BASE/$SCRIPT" --output "$TMP_SCRIPT"
if [[ "$SCRIPT" == install-macos.sh ]]; then
	curl --fail --location --silent --show-error --proto '=https' --tlsv1.2 "$RAW_BASE/verify-update-manifest.js" --output "$TMP_DIR/scripts/verify-update-manifest.js"
fi
ORBIT_UPDATE_REPO="$REPO" ORBIT_UPDATE_MANIFEST_URL="$MANIFEST_URL" MANIFEST_URL="$MANIFEST_URL" bash "$TMP_SCRIPT"
