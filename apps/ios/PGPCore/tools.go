//go:build tools

package pgpcore

// gomobile bind needs its runtime package in this module (apps/ios/scripts/build-pgpcore.sh).
import _ "golang.org/x/mobile/bind"
