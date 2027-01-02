#!/usr/bin/env bash
# Installs a Debug build of the iPhone app in a simulator and runs page-test.js in
# it. After `npm run build:ios`:  bash ios/test/run-simulator.sh [output folder]
# Erases nothing but FolkFriend itself, on the simulator it picks.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT="$(mkdir -p "${1:-/tmp/folkfriend-ios-test}" && cd "${1:-/tmp/folkfriend-ios-test}" && pwd)"
APP_ID=io.github.petrushy.folkfriend

xcodebuild -project App/App.xcodeproj -scheme App -configuration Debug \
    -destination 'generic/platform=iOS Simulator' ARCHS=arm64 \
    -derivedDataPath "$OUT/build" CODE_SIGNING_ALLOWED=NO build > "$OUT/build.log" 2>&1 \
    || { grep -E 'error:' "$OUT/build.log" | sort -u; tail -30 "$OUT/build.log"; exit 1; }

DEVICE="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
found = [(runtime, d["udid"]) for runtime, devices in json.load(sys.stdin)["devices"].items()
         if ".iOS-" in runtime for d in devices if d["name"].startswith("iPhone 1")]
key = lambda f: [int(n) for n in f[0].split(".iOS-")[1].split("-")]
print(max(found, key=key)[1])')"
xcrun simctl bootstatus "$DEVICE" -b > /dev/null

# Two reels, 48 seconds of each in turn, as the microphone.
python3 - "$OUT/music.wav" ../../rust/wavs/the_golden_keyboard.wav ../../rust/wavs/farewell_to_ireland.wav <<'PY'
import sys, wave
with wave.open(sys.argv[1], 'wb') as out:
    for turn in range(12):
        with wave.open(sys.argv[2 + turn % 2]) as tune:
            if turn == 0:
                out.setparams(tune.getparams())
            sound = tune.readframes(tune.getnframes())
        for _ in range(6):
            out.writeframes(sound)
PY

xcrun simctl uninstall "$DEVICE" "$APP_ID" || true
xcrun simctl install "$DEVICE" "$OUT/build/Build/Products/Debug-iphonesimulator/App.app"
xcrun simctl privacy "$DEVICE" grant microphone "$APP_ID"
DATA="$(xcrun simctl get_app_container "$DEVICE" "$APP_ID" data)"
RESULT="$DATA/Documents/page-test.json"
xcrun simctl launch --stdout="$OUT/app.log" --stderr="$OUT/app-errors.log" "$DEVICE" "$APP_ID" \
    --capture-file "$OUT/music.wav" --page-test "$PWD/test/page-test.js"

for i in $(seq 1 120); do
    [ -f "$RESULT" ] && break
    [ $((i % 6)) -eq 1 ] && xcrun simctl io "$DEVICE" screenshot "$OUT/$(printf %03d "$i").png" > /dev/null 2>&1 || true
    sleep 5
done
xcrun simctl io "$DEVICE" screenshot "$OUT/end.png" > /dev/null 2>&1 || true
[ -f "$RESULT" ] || { echo 'The test did not finish in ten minutes.'; tail -40 "$OUT/app.log"; exit 1; }
cp "$RESULT" "$OUT/result.json"
python3 - "$OUT/result.json" <<'PY'
import json, sys
result = json.load(open(sys.argv[1]))
for s in result.get('steps', []):
    print('%s %s (%s s)%s' % ('ok  ' if s['ok'] else 'FAIL', s['name'], s['seconds'], ': ' + str(s['detail']) if s.get('detail') else ''))
sys.exit(0 if result.get('ok') else print(result.get('fatal', '')) or 1)
PY
