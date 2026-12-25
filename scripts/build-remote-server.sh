#!/usr/bin/env bash
# Builds the server that Remote SSH and WSL install on the remote machine.
#
#   ./scripts/build-remote-server.sh linux x64
#
# Run it on the exact commit the desktop release was built from: the server refuses an editor built from any other
# commit. Upload the archive to the v<version> release under the name it gets here, which is the name in
# DEFAULT_DOWNLOAD_URL_TEMPLATE (extensions/open-remote-ssh/src/serverSetup.ts).
set -euo pipefail

OS="${1:?usage: build-remote-server.sh <linux|darwin|win32|alpine> <x64|arm64|armhf>}"
ARCH="${2:?usage: build-remote-server.sh <os> <arch>}"
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./product.json').orbitVersion")"
ARCHIVE="$PWD/orbit-reh-$OS-$ARCH-$VERSION.tar.gz"

node --max-old-space-size=8192 ./node_modules/gulp/bin/gulp.js "vscode-reh-$OS-$ARCH-min"
tar -czf "$ARCHIVE" -C .. "vscode-reh-$OS-$ARCH"
echo "Created $ARCHIVE"
