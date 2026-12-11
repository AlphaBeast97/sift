#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Sift command-line helper. Run `sift --doctor` to diagnose an install.
set -u

UUID=sift@alphabeast97.github.io
BUS_NAME=io.github.alphabeast97.Sift
OBJECT_PATH=/io/github/alphabeast97/Sift
SELF_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
CACHE_HOME=${XDG_CACHE_HOME:-$HOME/.cache}
STATE_HOME=${XDG_STATE_HOME:-$HOME/.local/state}
CONFIG_FILE=$CONFIG_HOME/sift/config.toml

usage() {
    cat <<EOF
Usage: sift [--doctor]

  --doctor, doctor   check the Sift install and print a report
  -h, --help         show this help
EOF
}

case ${1:-} in
    ''|doctor|--doctor) ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'sift: unknown command: %s\n' "$1" >&2; usage >&2; exit 2 ;;
esac

fail=0
say() { printf '  %-14s %-5s %s\n' "$1" "$2" "$3"; }
info() { printf '  %-14s %s\n' "$1" "$2"; }
ok() { say "$1" ok "$2"; }
warn() { say "$1" warn "$2"; }
bad() { say "$1" FAIL "$2"; fail=1; }
json_string() {
    printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"
}
json_number() {
    printf '%s' "$1" | sed -n "s/.*\"$2\":\([0-9][0-9]*\).*/\1/p"
}
json_bool() {
    printf '%s' "$1" | sed -n "s/.*\"$2\":\(true\|false\).*/\1/p"
}
megabytes() {
    awk -v bytes="${1:-0}" 'BEGIN { printf "%.1f MB", bytes / 1000000 }'
}
redact() {
    local text=$1
    # shortcut: a home prefix also matches sibling names like /home/alice2
    if [ -n "${HOME:-}" ] && [ "$HOME" != / ]; then
        text=${text//"$HOME"/\~}
    fi
    printf '%s' "$text"
}

printf 'Sift doctor\n'
info privacy 'paths are shown as ~; review before posting'
info generated "$(date '+%Y-%m-%dT%H:%M:%S%z' 2>/dev/null || date)"
info system "$(uname -sr 2>/dev/null || echo unknown) / ${XDG_SESSION_TYPE:-unknown session}"
if [ -r /etc/os-release ]; then
    distro=$(sed -n 's/^PRETTY_NAME="\(.*\)"/\1/p' /etc/os-release)
    [ -n "$distro" ] && info distro "$distro"
fi

if command -v gnome-shell >/dev/null 2>&1; then
    version=$(gnome-shell --version 2>/dev/null || true)
    case $version in
        'GNOME Shell 51'*) ok shell "$version" ;;
        *) bad shell "$version (GNOME Shell 51 is required)" ;;
    esac
else
    bad shell 'gnome-shell not found'
fi

if command -v gjs >/dev/null 2>&1; then
    ok gjs "$(gjs --version 2>/dev/null)"
else
    bad gjs 'gjs not found'
fi

EXT=
for dir in "$DATA_HOME/gnome-shell/extensions/$UUID" \
    "$HOME/.local/share/gnome-shell/extensions/$UUID" \
    "/usr/share/gnome-shell/extensions/$UUID"; do
    if [ -f "$dir/metadata.json" ]; then
        EXT=$dir
        break
    fi
done

ext_version=
if [ -n "$EXT" ]; then
    ext_version=$(sed -n 's/.*"version-name": "\([^"]*\)".*/\1/p' \
        "$EXT/metadata.json" | head -1)
    ok extension "$(redact "$EXT")${ext_version:+ ($ext_version)}"
    missing=
    for file in extension.js prefs.js stylesheet.css metadata.json; do
        [ -f "$EXT/$file" ] || missing="$missing $file"
    done
    [ -d "$EXT/src" ] || missing="$missing src/"
    [ -d "$EXT/schemas" ] || missing="$missing schemas/"
    if [ -n "$missing" ]; then
        bad extension-files "missing:$missing"
    else
        ok extension-files 'all files present'
    fi
    if [ -f "$EXT/schemas/gschemas.compiled" ]; then
        ok schema 'compiled settings schema present'
    else
        warn schema 'gschemas.compiled is missing; reinstall Sift'
    fi
else
    bad extension "not installed for ${USER:-$(id -un)}"
fi

if command -v gnome-extensions >/dev/null 2>&1; then
    ext_info=$(gnome-extensions info "$UUID" 2>&1) || true
    if printf '%s\n' "$ext_info" | grep -q 'Enabled: Yes'; then
        state=$(printf '%s\n' "$ext_info" |
            sed -n 's/^[[:space:]]*State: //p' | head -1)
        if [ "$state" = ACTIVE ]; then
            ok enabled 'active'
        else
            warn enabled "enabled but $state; log out and back in on Wayland"
        fi
    else
        bad enabled "not enabled; run: gnome-extensions enable $UUID"
    fi
else
    bad enabled 'gnome-extensions not found'
fi

DAEMON=
if [ -x "$SELF_DIR/siftd" ]; then
    DAEMON=$SELF_DIR/siftd
elif command -v siftd >/dev/null 2>&1; then
    DAEMON=$(command -v siftd)
fi
binary_version=
if [ -n "$DAEMON" ]; then
    binary_version=$("$DAEMON" --version 2>/dev/null | awk '{print $2}')
    ok binary "$(redact "$DAEMON")${binary_version:+ ($binary_version)}"
else
    bad binary 'siftd not found; reinstall Sift'
fi

SERVICE=
for file in "$DATA_HOME/dbus-1/services/$BUS_NAME.service" \
    "$SELF_DIR/../share/dbus-1/services/$BUS_NAME.service" \
    "/usr/share/dbus-1/services/$BUS_NAME.service"; do
    if [ -f "$file" ]; then
        SERVICE=$file
        break
    fi
done
if [ -n "$SERVICE" ]; then
    exec_path=$(sed -n 's/^Exec=//p' "$SERVICE" | awk '{print $1}')
    if [ -x "$exec_path" ]; then
        ok service "$(redact "$SERVICE")"
    else
        bad service "$(redact "$SERVICE") starts a missing binary: $(redact "$exec_path")"
    fi
else
    bad service 'D-Bus activation file is missing; reinstall Sift'
fi

if [ -n "$DAEMON" ]; then
    if config_output=$("$DAEMON" --check-config --config "$CONFIG_FILE" 2>&1); then
        ok config "$(redact "$config_output")"
    else
        bad config "$(redact "$config_output")"
    fi
elif [ -r "$CONFIG_FILE" ]; then
    warn config "cannot validate without siftd ($(redact "$CONFIG_FILE"))"
else
    warn config "no config yet; using defaults ($(redact "$CONFIG_FILE"))"
fi

STATUS=
if command -v gdbus >/dev/null 2>&1; then
    if answer=$(timeout 5 gdbus call --session --dest "$BUS_NAME" \
        --object-path "$OBJECT_PATH" --method "$BUS_NAME.Ping" 2>&1); then
        daemon_version=$(printf '%s' "$answer" | sed -n "s/.*'\([^']*\)'.*/\1/p")
        ok daemon "reachable (${daemon_version:-unknown})"
        if [ -n "$ext_version" ] && [ -n "$daemon_version" ]; then
            if [ "${ext_version%%+*}" = "${daemon_version%%+*}" ]; then
                ok versions "extension and daemon ${ext_version%%+*}"
            else
                warn versions "extension $ext_version, daemon $daemon_version"
            fi
        fi
    else
        bad daemon "not reachable: $answer"
    fi

    if [ -n "$SERVICE" ] && [ -n "$DAEMON" ]; then
        if raw=$(timeout 5 gdbus call --session --dest "$BUS_NAME" \
            --object-path "$OBJECT_PATH" \
            --method org.freedesktop.DBus.Properties.Get \
            "$BUS_NAME" Status 2>/dev/null); then
            STATUS=$(printf '%s' "$raw" | sed -e "s/^(<'//" -e "s/'>,)$//")
            state=$(json_string "$STATUS" state)
            watcher=$(json_string "$STATUS" watcher)
            indexed=$(json_number "$STATUS" indexed)
            truncated=$(json_bool "$STATUS" truncated)
            content=$(json_string "$STATUS" content)
            content_bytes=$(json_number "$STATUS" content_bytes)
            content_files=$(json_number "$STATUS" content_files)
            content_limit_bytes=$(json_number "$STATUS" content_limit_bytes)
            content_limit_files=$(json_number "$STATUS" content_limit_files)
            content_truncated=$(json_bool "$STATUS" content_truncated)

            case ${state:-} in
                ready) ok index "${indexed:-0} entries" ;;
                starting|indexing)
                    info index "state ${state} (${indexed:-0} entries)"
                    ;;
                *) warn index "state ${state:-unknown}" ;;
            esac
            if [ "$watcher" = ok ]; then
                ok watcher "$watcher"
            else
                warn watcher "${watcher:-unknown}"
            fi
            if [ "$truncated" = true ]; then
                warn index-cap 'max_entries reached; name results are capped'
            fi

            roots=$(printf '%s' "$STATUS" |
                sed -n 's/.*"roots":\[\([^]]*\)\].*/\1/p')
            missing_roots=
            if [ -n "$roots" ]; then
                while IFS= read -r root; do
                    [ -z "$root" ] || [ -d "$root" ] || missing_roots="$missing_roots $root"
                done < <(printf '%s' "$roots" | tr ',' '\n' |
                    sed 's/^"//; s/"$//')
            fi
            if [ -n "$missing_roots" ]; then
                warn roots "missing:$(redact "$missing_roots")"
            elif [ -n "$roots" ]; then
                ok roots 'all indexed folders exist'
            fi
            case ${content:-} in
                off) info content 'off' ;;
                indexing) info content 'indexing' ;;
                ready)
                    ok content "${content_files:-0} files, $(megabytes "${content_bytes:-0}") of $(megabytes "${content_limit_bytes:-0}"), limit ${content_limit_files:-0} files"
                    ;;
                unavailable) bad content 'unavailable' ;;
                '') ;;
                *) warn content "state ${content}" ;;
            esac
            if [ "$content_truncated" = true ]; then
                warn content-cap 'budget reached; new files are skipped'
            fi
        fi
    fi
else
    bad daemon 'gdbus not found (install the glib2 tools)'
fi

index_dir=$CACHE_HOME/sift/content-v1
if [ -d "$index_dir" ]; then
    if [ -w "$index_dir" ]; then
        ok content-cache "$(du -sh "$index_dir" 2>/dev/null | cut -f1) in $(redact "$index_dir")"
    else
        bad content-cache "not writable: $(redact "$index_dir")"
    fi
elif [ "${content:-off}" != off ]; then
    warn content-cache "no index yet ($(redact "$index_dir"))"
fi

if [ "${content:-off}" != off ]; then
    if command -v pdftotext >/dev/null 2>&1; then
        ok pdf "$(command -v pdftotext)"
    else
        warn pdf 'pdftotext not found; PDF text is skipped (install poppler-utils)'
    fi
fi

if [ -r "$CONFIG_FILE" ]; then
    info config-file "$(redact "$CONFIG_FILE")"
else
    info config-file "$(redact "$CONFIG_FILE") (defaults)"
fi

if [ -d "$CACHE_HOME/sift" ] && [ -w "$CACHE_HOME/sift" ]; then
    ok cache "$(redact "$CACHE_HOME/sift")"
else
    warn cache "no writable cache yet ($(redact "$CACHE_HOME/sift"))"
fi

if [ -d "$STATE_HOME/sift" ] && [ -w "$STATE_HOME/sift" ]; then
    ok state "$(redact "$STATE_HOME/sift")"
else
    warn state "no writable state yet ($(redact "$STATE_HOME/sift"))"
fi

if [ -r /proc/sys/fs/inotify/max_user_watches ]; then
    watches=$(cat /proc/sys/fs/inotify/max_user_watches)
    if [ "$watches" -ge 65536 ]; then
        ok inotify "$watches watches"
    else
        warn inotify "$watches watches; raise fs.inotify.max_user_watches for large trees"
    fi
fi

if command -v journalctl >/dev/null 2>&1; then
    logs=$(timeout 5 journalctl --user -b --no-pager -n 200 2>/dev/null |
        grep -iE 'siftd|sift[@:]' | tail -n 20 || true)
    if [ -n "$logs" ]; then
        printf '\nRecent Sift messages\n'
        redact "$logs" | sed 's/^/  /'
    fi
fi

if [ -n "$STATUS" ]; then
    roots_count=0
    if [ -n "${roots:-}" ]; then
        roots_count=$(printf '%s' "$roots" | grep -o '","' | wc -l)
        roots_count=$((roots_count + 1))
    fi
    status_report=$(printf '%s' "$STATUS" |
        sed 's/"roots":\[[^]]*\]/"roots":'"$roots_count"'/')
    printf '\nDetails for a bug report\n'
    printf '  status  %s\n' "$(redact "$status_report")"
fi

if [ "$fail" -ne 0 ]; then
    printf '\nSift doctor found problems. Paste this report into:\n'
    printf '  https://github.com/AlphaBeast97/sift/issues\n'
    exit 1
fi
printf '\nSift looks healthy.\n'
