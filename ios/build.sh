#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node ios/bundle.mjs
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app="$stage/Payload/AxyHarness.app"
mkdir -p "$app" release
cp -R dist-ios "$app/web"
cp ios/Info.plist "$app/Info.plist"
plutil -lint "$app/Info.plist"
sdk=$(xcrun --sdk iphoneos --show-sdk-path)
xcrun --sdk iphoneos swiftc -sdk "$sdk" -swift-version 5 -target arm64-apple-ios17.0 -O -parse-as-library ios/*.swift -Xlinker -no_adhoc_codesign -o "$app/AxyHarness"
file "$app/AxyHarness" | grep arm64
xcrun vtool -show-build "$app/AxyHarness" | grep -i 'platform IOS$'
cp ios/icon.swift.txt "$stage/icon.swift"
xcrun swift "$stage/icon.swift" "$app"
(cd "$stage" && /usr/bin/zip -qr AxyHarness.ipa Payload)
cp "$stage/AxyHarness.ipa" release/AxyHarness.ipa
unzip -tq release/AxyHarness.ipa
shasum -a 256 release/AxyHarness.ipa
