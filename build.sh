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
cp agents.mjs claude-relay.mjs platform.mjs persistence.mjs process.mjs access.mjs sandbox.mjs refs.mjs autonomous.mjs workspace.mjs ego.mjs visual.mjs plugins.mjs hub.mjs server.mjs setup.mjs installer.mjs provider.mjs "$engine/"
runtime="$bundle/Contents/Resources/runtime"
mkdir -p "$runtime"
nodeArchive=${AGENTHUB_NODE_ARCHIVE:-"$stage/node-mac.tgz"}
if [ ! -f "$nodeArchive" ]; then
  curl -fsSL --max-time 300 https://nodejs.org/dist/v26.15.0/node-v26.15.0-darwin-arm64.tar.gz -o "$nodeArchive"
fi
printf '%s  %s\n' 6de622de10ad1bd66a25d6d5d9cef09aafc9b9985a79e83dfa0d52f0c93be406 "$nodeArchive" | shasum -a 256 -c -
tar -xzf "$nodeArchive" -C "$stage" node-v26.15.0-darwin-arm64/bin/node node-v26.15.0-darwin-arm64/LICENSE
cp "$stage/node-v26.15.0-darwin-arm64/bin/node" "$stage/node-v26.15.0-darwin-arm64/LICENSE" "$runtime/"
codesign --force --sign - "$runtime/node"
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
