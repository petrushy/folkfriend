#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../rust"
export PATH="$(dirname "$(rustup which rustc)"):$PATH"
unset CC CXX LD CFLAGS CXXFLAGS CPPFLAGS LDFLAGS
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
    cargo rustc --locked --lib --release --features native-bridge --target "$target" --crate-type staticlib
done
