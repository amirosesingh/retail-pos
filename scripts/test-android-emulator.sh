#!/usr/bin/env bash
# Run on a disposable hosted Ubuntu runner only, never against attached devices.
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$RUNNER_OS" == Linux ]]
export ANDROID_AVD_HOME="$RUNNER_TEMP/retail-avd"
mkdir -p "$ANDROID_AVD_HOME"
image='system-images;android-35;google_apis;x86_64'
sdkmanager "emulator" "$image"
avdmanager create avd -n retail_test -k "$image" <<< no
if [[ ! -w /dev/kvm ]]; then
  sudo setfacl -m "u:$(id -un):rw" /dev/kvm
fi
"$ANDROID_HOME/emulator/emulator" -avd retail_test -port 5554 -no-window -no-audio \
  -no-boot-anim -no-snapshot -gpu swiftshader_indirect >"$RUNNER_TEMP/retail-emu.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
device() { adb -s emulator-5554 "$@"; }
timeout 100 adb -s emulator-5554 wait-for-device
for _ in {1..60}; do
  [[ "$(device shell getprop sys.boot_completed | tr -d '\r')" == 1 ]] && break
  sleep 2
done
[[ "$(device shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]
[[ "$(device shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
app=com.luckycharms.pos
device shell input keyevent 82
device install -g android/app/build/outputs/apk/debug/app-debug.apk
# Launch from bundled assets with no branch registration or app credentials.
version=$(node -p "require('./package.json').version")
device shell dumpsys package "$app" | grep -F "versionName=$version"
device shell svc wifi disable
device shell svc data disable
for size in 1080x2280 1920x1200; do
  if [[ "$size" == 1080x2280 ]]; then device shell wm density 420; else device shell wm density 240; fi
  device shell wm size "$size"
  device shell am force-stop "$app"
  device shell am start -W -n "$app/.MainActivity"
  for _ in {1..15}; do
    screen=$(device shell uiautomator dump /sdcard/retail-launch.xml >/dev/null && device exec-out cat /sdcard/retail-launch.xml || true)
    if [[ "$screen" == *"Connect to the database"* && "$screen" == *"package=\"$app\""* ]]; then
      echo "Verified the unconfigured POS screen at $size"
      break
    fi
    sleep 1
  done
  [[ "$screen" == *"Connect to the database"* && "$screen" == *"package=\"$app\""* ]]
  device shell pidof "$app"
done
