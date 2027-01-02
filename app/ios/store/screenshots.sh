#!/usr/bin/env bash
# Takes the App Store screenshots in simulators, at Apple's sizes: 1320 x 2868
# (iPhone 6.9") and 2064 x 2752 (iPad 13"). After `npm run build:ios`:
#   bash ios/store/screenshots.sh [output folder]
# Makes its own simulators and deletes them again. About 15 minutes.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT="$(mkdir -p "${1:-/tmp/folkfriend-store}" && cd "${1:-/tmp/folkfriend-store}" && pwd)"
APP_ID=io.github.petrushy.folkfriend
unset CC CXX LD CFLAGS CXXFLAGS CPPFLAGS LDFLAGS # conda's would replace Xcode's linker

xcodebuild -project App/App.xcodeproj -scheme App -configuration Debug \
    -destination 'generic/platform=iOS Simulator' ARCHS=arm64 \
    -derivedDataPath "$OUT/build" CODE_SIGNING_ALLOWED=NO build > "$OUT/build.log" 2>&1 \
    || { grep -E 'error:' "$OUT/build.log" | sort -u || true; tail -30 "$OUT/build.log"; exit 1; }

# The microphone: two traditional slip jigs, a pause, two reels, then a search.
python3 - "$OUT/music.wav" ../../rust/wavs <<'PY'
import sys, wave
with wave.open(sys.argv[1], 'wb') as out:
    for i, (name, times, pause) in enumerate([
            ('the_cock_and_the_hen', 5, 0), ('the_kid_on_the_mountain', 7, 25),
            ('the_musical_priest', 5, 0), ('farewell_to_ireland', 6, 8), ('the_musical_priest', 30, 0)]):
        with wave.open(f'{sys.argv[2]}/{name}.wav') as tune:
            if i == 0:
                out.setparams(tune.getparams())
            sound = tune.readframes(tune.getnframes())
            second = tune.getframerate() * tune.getnchannels() * tune.getsampwidth()
        for _ in range(times):
            out.writeframes(sound)
        out.writeframes(bytes(second * pause))
PY

take() { # <folder> <device type>
    local folder="$OUT/$1" taken=0 name data
    mkdir -p "$folder"
    SIMULATOR="$(xcrun simctl create "FolkFriend store $1" "$2")"
    trap '[ -z "$SIMULATOR" ] || xcrun simctl delete "$SIMULATOR"' EXIT
    xcrun simctl bootstatus "$SIMULATOR" -b > /dev/null
    # English, and no window controls on the iPad. Read at the next start.
    xcrun simctl spawn "$SIMULATOR" defaults write -g AppleLocale en_US
    xcrun simctl spawn "$SIMULATOR" defaults write com.apple.springboard SBMedusaMultitaskingEnabled -bool false
    xcrun simctl spawn "$SIMULATOR" defaults write com.apple.springboard SBChamoisWindowingEnabled -bool false
    xcrun simctl shutdown "$SIMULATOR"
    xcrun simctl bootstatus "$SIMULATOR" -b > /dev/null
    xcrun simctl ui "$SIMULATOR" appearance light
    xcrun simctl status_bar "$SIMULATOR" override --time 9:41 --batteryState discharging --batteryLevel 100 --wifiBars 3 --cellularBars 4
    xcrun simctl install "$SIMULATOR" "$OUT/build/Build/Products/Debug-iphonesimulator/App.app"
    xcrun simctl privacy "$SIMULATOR" grant microphone "$APP_ID"
    data="$(xcrun simctl get_app_container "$SIMULATOR" "$APP_ID" data)"
    : > "$folder/app.log"
    # Unbuffered, or the SHOT lines arrive long after their screens.
    SIMCTL_CHILD_NSUnbufferedIO=YES xcrun simctl launch --stdout="$folder/app.log" --stderr="$folder/app-errors.log" "$SIMULATOR" "$APP_ID" \
        --capture-file "$OUT/music.wav" --page-test "$PWD/store/screens.js"
    for _ in $(seq 1 1200); do
        name="$(grep -ohE 'SHOT [a-z]+' "$folder/app.log" "$folder/app-errors.log" | sed -n "$((taken + 1))s/SHOT //p" || true)"
        if [ -n "$name" ]; then
            xcrun simctl io "$SIMULATOR" screenshot "$folder/$name.png" > /dev/null 2>&1
            taken=$((taken + 1))
        fi
        [ -f "$data/Documents/page-test.json" ] && break
        sleep 0.5
    done
    cat "$data/Documents/page-test.json"; echo
    [ "$taken" -eq 6 ] || { echo "$1: $taken of 6 screenshots"; return 1; }
    xcrun simctl shutdown "$SIMULATOR"
    xcrun simctl delete "$SIMULATOR"
    SIMULATOR=''
}

type_of() { xcrun simctl list devicetypes | grep -E "$1" | head -1 | sed -E 's/.*\((com[^)]*)\)$/\1/'; }
( take iphone "$(type_of '^iPhone [0-9]+ Pro Max ')" ) > "$OUT/iphone.out" 2>&1 & iphone=$!
( take ipad "$(type_of '^iPad Pro 13-inch')" ) > "$OUT/ipad.out" 2>&1 & ipad=$!
status=0
wait $iphone || status=1
wait $ipad || status=1
cat "$OUT/iphone.out" "$OUT/ipad.out"
exit $status
