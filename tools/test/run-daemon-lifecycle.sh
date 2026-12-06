#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
daemon="$root/daemon/target/debug/siftd"
[ -x "$daemon" ] || cargo build --manifest-path "$root/daemon/Cargo.toml"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home" "$tmp/config/sift" "$tmp/cache" "$tmp/data/dbus-1/services" "$tmp/state"
printf 'roots = ["%s"]\n' "$tmp/home" > "$tmp/config/sift/config.toml"
printf '[D-BUS Service]\nName=io.github.alphabeast97.Sift\nExec=%s\n' "$daemon" \
    > "$tmp/data/dbus-1/services/io.github.alphabeast97.Sift.service"

export HOME="$tmp/home"
export XDG_CONFIG_HOME="$tmp/config"
export XDG_CACHE_HOME="$tmp/cache"
export XDG_DATA_HOME="$tmp/data"
export XDG_STATE_HOME="$tmp/state"

dbus-run-session -- gjs -m "$root/tools/test/daemon-lifecycle.js"
