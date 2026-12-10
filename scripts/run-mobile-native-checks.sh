#!/usr/bin/env bash
set -euo pipefail
export MAESTRO_CLI_NO_ANALYTICS=1
mkdir -p .local/mobile-ui
cp .local/mobile-builds/android-build.json .local/mobile-ui/android-build.json
if [ ! -f .local/mobile-ui/provenance.json ]; then
  python3 - <<'PY'
import json, os, pathlib, subprocess
report = json.loads(pathlib.Path('.local/mobile-builds/android-build.json').read_text())
commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
assert report['status'] == 'PASS' and report['source_commit'] == commit
pathlib.Path('.local/mobile-ui/provenance.json').write_text(json.dumps({
    'build_run': int(os.environ['GITHUB_RUN_ID']), 'apk_source_commit': commit,
    'test_commit': commit, 'application_source_unchanged': True, 'build_job': 'success'
}, indent=2) + '\n')
PY
fi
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
