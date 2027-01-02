#!/bin/sh
set -eu
cd "$(dirname "$0")"
app="build/NutriBar.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp Info.plist "$app/Contents/"
# Extract the shared JSON without running any Scriptable code.
strings="$app/Contents/Resources/strings.json"
awk '/^const catalog = JSON.parse\(`/ {copy=1; next} /^`\)/ {copy=0} copy' \
    ../scriptable/NutriBar.js > "$strings"
xcrun swift -e 'import Foundation; _ = try JSONDecoder().decode([String:[String:String]].self, from: FileHandle.standardInput.readDataToEndOfFile())' < "$strings"
xcrun swiftc -target "$(uname -m)-apple-macosx14.0" -O main.swift -o "$app/Contents/MacOS/NutriBar"
codesign --force --sign - "$app"
echo "Built $PWD/$app"
