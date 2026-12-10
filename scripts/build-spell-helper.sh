#!/usr/bin/env bash
# Builds the spell-check helper into electron/native/bin. It asks the macOS Greek dictionary which
# words are not words. Signed the way the teleprompter helper is (local identity when present,
# ad-hoc otherwise), so both helpers ship under one identity.
set -euo pipefail
cd "$(dirname "$0")/.."
PKG=electron/native/spell
swift build --package-path "$PKG" -c release
BIN=electron/native/bin/darwin-arm64/filmareto-spell
mkdir -p "$(dirname "$BIN")"
cp "$PKG/.build/release/filmareto-spell" "$BIN"
ID=com.filmareto.openscreen.spell
SIGN_DIR="$HOME/.filmareto-signing"
if [ -f "$SIGN_DIR/signing.keychain-db" ] && [ -f "$SIGN_DIR/password" ]; then
  KEYCHAIN="$SIGN_DIR/signing.keychain-db"
  security unlock-keychain -p "$(cat "$SIGN_DIR/password")" "$KEYCHAIN"
  IDENTITY=$(security find-identity -p codesigning "$KEYCHAIN" | awk '/Filmareto Local Signing/ {print $2; exit}')
  codesign --force --keychain "$KEYCHAIN" --sign "$IDENTITY" --identifier "$ID" "$BIN"
else
  codesign --force --sign - --identifier "$ID" "$BIN"
fi
echo "$BIN"
