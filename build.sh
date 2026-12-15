#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
bundle="$stage/AgentHub.app"
engine="$bundle/Contents/Resources/engine"
mkdir -p "$bundle/Contents/MacOS" "$engine" "$stage/AgentHub.iconset"
swiftc -parse-as-library -target arm64-apple-macos14.0 -O AgentHub.swift -o "$bundle/Contents/MacOS/AgentHub"
swift icon.swift "$stage/AgentHub.iconset"
iconutil -c icns "$stage/AgentHub.iconset" -o "$bundle/Contents/Resources/AgentHub.icns"
cp Info.plist "$bundle/Contents/"
cp agents.mjs platform.mjs refs.mjs autonomous.mjs workspace.mjs ego.mjs visual.mjs plugins.mjs hub.mjs server.mjs "$engine/"
# Copy optional backend modules only when present in the repository.
for mod in orchestration.mjs framework.mjs team.mjs artifacts.mjs questions.mjs artifact-*.mjs; do
  if [ -f "$mod" ]; then
    cp "$mod" "$engine/"
  fi
done
cp -R public "$engine/"
codesign --force --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
dest=${1:-../AgentHub.app}
if [ -e "$dest" ]; then
  printf 'Choose a new output path: %s already exists\n' "$dest" >&2
  exit 1
fi
ditto "$bundle" "$dest"
