#!/bin/bash
# Builds Vendor/Pgpcore.xcframework, the OpenPGP of the app (PGPCore/, on GopenPGP), with gomobile. Needs Go (the
# version of PGPCore/go.mod) and Xcode, so macOS. `xcodegen generate` and the build expect the framework there;
# it is not committed. Run again after a change in PGPCore/.
set -euo pipefail
cd "$(dirname "$0")/.."

# gomobile's own version: the one PGPCore/go.mod requires, so gobind and the bind runtime agree.
MOBILE=$(cd PGPCore && go list -m -f '{{.Version}}' golang.org/x/mobile)
TOOLS="$PWD/build/gomobile-$MOBILE"
if [ ! -x "$TOOLS/gomobile" ] || [ ! -x "$TOOLS/gobind" ]; then
  GOBIN="$TOOLS" go install "golang.org/x/mobile/cmd/gomobile@$MOBILE" "golang.org/x/mobile/cmd/gobind@$MOBILE"
fi
export PATH="$TOOLS:$PATH"

mkdir -p Vendor
rm -rf Vendor/Pgpcore.xcframework
cd PGPCore
# -iosversion: the app's deployment target (project.yml). -trimpath and no symbol table: a smaller binary that
# does not carry the build machine's paths.
gomobile bind -target ios,iossimulator -iosversion 17.0 -trimpath -ldflags "-s -w" \
  -o ../Vendor/Pgpcore.xcframework .
echo "Vendor/Pgpcore.xcframework built (x/mobile $MOBILE)"
