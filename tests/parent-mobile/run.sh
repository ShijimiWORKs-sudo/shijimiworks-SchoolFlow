#!/usr/bin/env bash
set -euo pipefail
export MAESTRO_CLI_NO_ANALYTICS=1
PACKAGE=jp.shijimiworks.schoolflow.preview
mkdir -p .local/parent-ui
python3 -m unittest discover -s tests/parent-mobile -p 'test_*.py'
function audit_exit() {
  result=$?
  trap - EXIT
  if [ -n "${LOG_AUDIT_PID:-}" ]; then
    touch .local/parent-ui/stop-log-watch
    wait "$LOG_AUDIT_PID" || result=1
  elif [ -n "${APP_UID:-}" ]; then
    python3 tests/parent-mobile/log_privacy.py "$APP_UID" || result=1
  fi
  # Even an early watcher failure must not leave later Maestro raw logs in the artifact.
  python3 tests/parent-mobile/log_privacy.py --scrub-only || result=1
  exit "$result"
}
trap audit_exit EXIT
adb install -r .local/parent-build/SchoolFlow-parent-beta.apk
# Retry only known transport disconnects before any app launch/log audit.
# A denied root request, timeout, or uid other than 0 still fails immediately.
python3 tests/parent-mobile/adb_root.py
APP_UID=$(adb shell cmd package list packages -U "$PACKAGE" | tr -d '\r' | sed -n 's/.*uid:\([0-9][0-9]*\).*/\1/p')
[[ "$APP_UID" =~ ^[0-9]+$ ]]
# Complete transport-affecting setup before clearing logs or opening the reader.
adb shell cmd connectivity airplane-mode enable
adb shell svc wifi disable
adb shell svc data disable
test "$(adb shell settings get global airplane_mode_on | tr -d '\r')" = 1
adb shell settings put system font_scale 1.0
adb shell getprop ro.build.version.sdk > .local/parent-ui/android-api.txt
adb shell getprop ro.product.model > .local/parent-ui/device-model.txt
adb shell getprop ro.product.cpu.abi > .local/parent-ui/cpu-abi.txt
python3 tests/parent-mobile/adb_stability.py
rm -f .local/parent-ui/stop-log-watch .local/parent-ui/log-watch-ready
adb logcat -c -b all
python3 tests/parent-mobile/log_privacy.py "$APP_UID" --watch &
LOG_AUDIT_PID=$!
# Fixed non-document marker from the adb shell UID proves binary records arrive.
adb shell log -p i -t SchoolFlowAudit prelaunch-reader-check
# No app flow may begin unless the continuous reader survived startup.
log_ready=false
for attempt in $(seq 1 120); do
  if ! kill -0 "$LOG_AUDIT_PID" 2>/dev/null; then break; fi
  if [ -f .local/parent-ui/log-watch-ready ]; then log_ready=true; break; fi
  sleep 0.25
done
test "$log_ready" = true
maestro test --format junit --output .local/parent-ui/offline.xml --test-output-dir .local/parent-ui/offline tests/parent-mobile/offline.yaml

if [ "${PROBE_ONLY:-false}" = true ]; then
  python3 - <<'PY'
import json,pathlib
pathlib.Path('.local/parent-ui/probe-only.json').write_text(json.dumps({'status':'PROBE_ONLY','meaning':'Only offline OCR/persistence executed. Not final-source or release approval.'})+'\n')
PY
  exit 0
fi

# Only now grant calendar permissions, after the explicit denial check above.
adb shell pm grant "$PACKAGE" android.permission.READ_CALENDAR
adb shell pm grant "$PACKAGE" android.permission.WRITE_CALENDAR
maestro test --format junit --output .local/parent-ui/calendar-create.xml --test-output-dir .local/parent-ui/calendar-create tests/parent-mobile/calendar-create.yaml
python3 tests/parent-mobile/provider-assert.py created
maestro test --format junit --output .local/parent-ui/calendar-update.xml --test-output-dir .local/parent-ui/calendar-update tests/parent-mobile/calendar-update.yaml
python3 tests/parent-mobile/provider-assert.py updated
maestro test --format junit --output .local/parent-ui/calendar-delete.xml --test-output-dir .local/parent-ui/calendar-delete tests/parent-mobile/calendar-delete.yaml
python3 tests/parent-mobile/provider-assert.py deleted

maestro test --format junit --output .local/parent-ui/quality.xml --test-output-dir .local/parent-ui/quality tests/parent-mobile/quality.yaml
maestro test --format junit --output .local/parent-ui/background-preview.xml --test-output-dir .local/parent-ui/background-preview tests/parent-mobile/background-preview.yaml
python3 tests/parent-mobile/vault_assert.py foreground
adb shell input keyevent KEYCODE_HOME
python3 tests/parent-mobile/vault_assert.py background

python3 tests/parent-mobile/generate-invalid.py
adb shell mkdir -p /sdcard/Download
for input in .local/parent-test-inputs/*.pdf .local/parent-test-inputs/*.png .local/parent-test-inputs/*.jpg; do
  adb push "$input" "/sdcard/Download/$(basename "$input")"
done
maestro test --format junit --output .local/parent-ui/invalid-input.xml --test-output-dir .local/parent-ui/invalid-input tests/parent-mobile/invalid-input.yaml
maestro test --format junit --output .local/parent-ui/valid-picker.xml --test-output-dir .local/parent-ui/valid-picker tests/parent-mobile/valid-picker.yaml

adb shell pm grant "$PACKAGE" android.permission.CAMERA
adb shell content query --uri content://media/external/images/media --projection _id > .local/parent-ui/gallery-before.txt
maestro test --format junit --output .local/parent-ui/camera.xml --test-output-dir .local/parent-ui/camera tests/parent-mobile/camera.yaml
adb shell content query --uri content://media/external/images/media --projection _id > .local/parent-ui/gallery-after.txt
cmp .local/parent-ui/gallery-before.txt .local/parent-ui/gallery-after.txt

# Count every OUTPUT packet for this app UID, on both IPv4 and IPv6; do not filter hosts.
# RETURN changes no routing/firewall decision. A missing root/counter implementation fails the test.
for firewall in iptables ip6tables; do
  adb shell "$firewall" -w -N SF_PARENT_AUDIT
  adb shell "$firewall" -w -A SF_PARENT_AUDIT -j RETURN
  adb shell "$firewall" -w -I OUTPUT 1 -m owner --uid-owner "$APP_UID" -j SF_PARENT_AUDIT
done
adb shell cmd connectivity airplane-mode disable
adb shell svc wifi enable
adb shell svc data enable
online=false
for attempt in $(seq 1 30); do
  if adb shell dumpsys connectivity | grep VALIDATED > /dev/null; then online=true; break; fi
  sleep 2
done
test "$online" = true
test "$(adb shell settings get global airplane_mode_on | tr -d '\r')" = 0
maestro test --format junit --output .local/parent-ui/online.xml --test-output-dir .local/parent-ui/online tests/parent-mobile/online.yaml
adb shell settings put system font_scale 1.3
maestro test --format junit --output .local/parent-ui/large-text.xml --test-output-dir .local/parent-ui/large-text tests/parent-mobile/online.yaml
adb shell settings put system font_scale 1.0
adb shell iptables -w -L SF_PARENT_AUDIT -v -n -x > .local/parent-ui/ipv4-counters.txt
adb shell ip6tables -w -L SF_PARENT_AUDIT -v -n -x > .local/parent-ui/ipv6-counters.txt
python3 - <<'PY'
import json,pathlib,re
out=pathlib.Path('.local/parent-ui')
counts={}
for version in ['ipv4','ipv6']:
    rows=re.findall(r'^\s*(\d+)\s+(\d+)\s+RETURN\s', (out/(version+'-counters.txt')).read_text(), re.M)
    assert len(rows)==1,'UID traffic counter missing'
    packets,bytes_=map(int,rows[0]);counts[version]={'packets':packets,'bytes':bytes_}
report={'status':'PASS' if all(c['packets']==0 and c['bytes']==0 for c in counts.values()) else 'FAIL',
    'onlineValidated':True,'measurement':'Android app UID OUTPUT counters during synthetic JPEG OCR and large-text repeat',
    'scopeLimit':'Does not measure other UIDs such as OS calendar sync, Google services or isolated PDF workers. No real documents/accounts used.',
    'traffic':counts,'googleSyncTested':False,'physicalDeviceTested':False}
(out/'network-observation.json').write_text(json.dumps(report,indent=2)+'\n')
assert report['status']=='PASS','Unexpected online app UID traffic'
PY

# Deletions are separate from calendar deletion, and reset is the final action.
# Inspect actual app-private files only on this rooted synthetic emulator.
adb shell input keyevent KEYCODE_HOME
python3 tests/parent-mobile/vault_assert.py before-delete
maestro test --format junit --output .local/parent-ui/delete-original.xml --test-output-dir .local/parent-ui/delete-original tests/parent-mobile/delete-original.yaml
python3 tests/parent-mobile/vault_assert.py after-delete
maestro test --format junit --output .local/parent-ui/delete-item.xml --test-output-dir .local/parent-ui/delete-item tests/parent-mobile/delete-item.yaml
python3 tests/parent-mobile/corrupt_state.py inject
maestro test --format junit --output .local/parent-ui/corrupt-storage.xml --test-output-dir .local/parent-ui/corrupt-storage tests/parent-mobile/corrupt-observe.yaml
python3 tests/parent-mobile/corrupt_state.py unchanged
maestro test --format junit --output .local/parent-ui/reset.xml --test-output-dir .local/parent-ui/reset tests/parent-mobile/corrupt-reset.yaml
python3 tests/parent-mobile/corrupt_state.py wait-reset
maestro test --format junit --output .local/parent-ui/reset-restart.xml --test-output-dir .local/parent-ui/reset-restart tests/parent-mobile/reset-restart.yaml
python3 tests/parent-mobile/vault_assert.py reset
python3 tests/parent-mobile/provider-assert.py deleted
