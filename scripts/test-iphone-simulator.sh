#!/usr/bin/env bash
# Choose only an installed iPhone runtime. Never use an operator's simulator.
set -euo pipefail
pair=$(xcrun simctl list --json | python3 -c '
import json,sys
s=json.load(sys.stdin)
for runtime in reversed(s["runtimes"]):
    if not runtime["isAvailable"] or ".iOS-" not in runtime["identifier"]: continue
    types=runtime.get("supportedDeviceTypes",s["devicetypes"])
    phone=next((d["identifier"] for d in types if d["name"].startswith("iPhone ")),None)
    if phone:
        print(phone, runtime["identifier"])
        break')
if [[ -z "$pair" ]]; then
  echo "::error::An installed iOS simulator runtime is required for the opt-in launch test."
  exit 1
fi
read -r phone runtime <<< "$pair"
id=$(xcrun simctl create "Retail QA $GITHUB_RUN_ID" "$phone" "$runtime")
[[ "$id" =~ ^[0-9A-Fa-f-]{36}$ ]]
trap 'xcrun simctl shutdown "$id" >/dev/null 2>&1 || true; xcrun simctl delete "$id"' EXIT
xcrun simctl boot "$id"
# Build for the simulator SDK while the fresh device boots. The device build
# uses iphoneos and its supported destination must not carry into this check.
xcodebuild -quiet -workspace ios/App/App.xcworkspace -scheme App -configuration Debug \
  -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath "$RUNNER_TEMP/retail-sim" \
  SUPPORTED_PLATFORMS=iphonesimulator SDKROOT=iphonesimulator ARCHS="$(uname -m)" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
app="$RUNNER_TEMP/retail-sim/Build/Products/Debug-iphonesimulator/App.app"
bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
[[ "$bundle" == com.luckycharms.pos.beta ]]
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Info.plist")
[[ "$version" == "$(node -p "require('./package.json').version")" ]]
echo "Verified simulator app $version"
xcrun simctl bootstatus "$id" -b
xcrun simctl install "$id" "$app"
for pass in 1 2; do
  launch=$(xcrun simctl launch "$id" "$bundle")
  pid="${launch##*: }"
  [[ "$pid" =~ ^[0-9]+$ ]]
  sleep 10
  kill -0 "$pid"
  echo "iPhone simulator launch $pass stayed active"
  xcrun simctl terminate "$id" "$bundle"
done
