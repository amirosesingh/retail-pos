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
project=ios/App
# ML Kit's iOS scanner excludes arm64 simulators. The actual device IPA has
# already been built with the scanner. Keep that project and its Pods intact.
if [[ "$(uname -m)" == arm64 ]] && grep -Eq 'EXCLUDED_ARCHS.*iphonesimulator.*arm64' \
    "ios/App/Pods/Target Support Files/Pods-App/Pods-App.debug.xcconfig"; then
  grep -q 'MLKitBarcodeScanning' ios/App/Podfile.lock
  test -d ios/DerivedData/Build/Products/Release-iphoneos/CapacitorMlkitBarcodeScanning
  echo "::notice::Device build includes the barcode plugin. This arm64 simulator tests startup without camera scanning."
  project=$(mktemp -d ios/RetailSimulator.XXXXXXXX)
  cp -R ios/App/App ios/App/App.xcodeproj ios/App/Podfile.lock "$project/"
  sed "/pod 'CapacitorMlkitBarcodeScanning',/d" ios/App/Podfile > "$project/Podfile"
  # Keep Capacitor's native registration consistent with the simulator Pods.
  python3 - "$project/App/capacitor.config.json" <<'PY'
import json, pathlib, sys
file = pathlib.Path(sys.argv[1])
config = json.loads(file.read_text())
if "packageClassList" in config:
    config["packageClassList"] = [c for c in config["packageClassList"] if c != "BarcodeScannerPlugin"]
    file.write_text(json.dumps(config))
PY
  (cd "$project" && pod install)
fi

id=$(xcrun simctl create "Retail QA $GITHUB_RUN_ID" "$phone" "$runtime")
[[ "$id" =~ ^[0-9A-Fa-f-]{36}$ ]]
trap 'xcrun simctl shutdown "$id" >/dev/null 2>&1 || true; xcrun simctl delete "$id"' EXIT
xcrun simctl boot "$id"
# Build for the simulator SDK while the fresh device boots. The device build
# uses iphoneos and its supported destination must not carry into this check.
xcodebuild -quiet -workspace "$project/App.xcworkspace" -scheme App -configuration Debug \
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
