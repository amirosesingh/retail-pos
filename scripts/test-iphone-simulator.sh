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
  echo "::warning::No iPhone simulator runtime installed. Device compilation only."
  exit 0
fi
read -r phone runtime <<< "$pair"
id=$(xcrun simctl create "Retail QA $GITHUB_RUN_ID" "$phone" "$runtime")
[[ "$id" =~ ^[0-9A-Fa-f-]{36}$ ]]
trap 'xcrun simctl shutdown "$id" >/dev/null 2>&1 || true; xcrun simctl delete "$id"' EXIT
xcrun simctl bootstatus "$id" -b
xcodebuild -quiet -workspace ios/App/App.xcworkspace -scheme App -configuration Debug \
  -sdk iphonesimulator -destination "id=$id" -derivedDataPath "$RUNNER_TEMP/retail-sim" \
  MARKETING_VERSION="$(node -p "require('./package.json').version")" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
app="$RUNNER_TEMP/retail-sim/Build/Products/Debug-iphonesimulator/App.app"
bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
[[ "$bundle" == com.luckycharms.pos.beta ]]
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
