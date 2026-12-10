#!/usr/bin/env bash
set -euo pipefail
export MAESTRO_CLI_NO_ANALYTICS=1
mkdir -p .local/mobile-ui
trap 'adb logcat -d -s ReactNativeJS:V AndroidRuntime:E > .local/mobile-ui/native-logcat.txt || true' EXIT
adb install -r .local/mobile-builds/SchoolFlow-preview.apk
adb shell cmd connectivity airplane-mode enable
adb shell svc wifi disable
adb shell svc data disable
test "$(adb shell settings get global airplane_mode_on | tr -d '\r')" = 1
adb shell getprop ro.build.version.sdk > .local/mobile-ui/android-api.txt
adb shell getprop ro.product.model > .local/mobile-ui/device-model.txt
adb shell getprop ro.product.cpu.abi > .local/mobile-ui/cpu-abi.txt
adb shell settings put system font_scale 1.0
maestro test --format junit --output .local/mobile-ui/results.xml --test-output-dir .local/mobile-ui/normal .maestro/offline-preview.yaml
adb shell settings put system font_scale 1.3
maestro test --format junit --output .local/mobile-ui/large-text-results.xml --test-output-dir .local/mobile-ui/large-text .maestro/offline-preview.yaml
adb shell settings put system font_scale 1.0
maestro test --format junit --output .local/mobile-ui/extended-results.xml --test-output-dir .local/mobile-ui/extended .maestro/extended-preview.yaml
