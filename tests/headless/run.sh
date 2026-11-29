#!/bin/bash
# Headless end-to-end test: starts an isolated GNOME Shell 51 (own D-Bus
# session, own config/data dirs, nothing touches your real session) with
# spotify-topbar, a fake Spotify MPRIS player and a probe extension that
# drives the UI and takes screenshots.
#
#   tests/headless/run.sh            # screenshots + logs land in $OUT
#   OUT=/tmp/st-out tests/headless/run.sh

# Run with a clean environment (snap/flatpak terminals leak stale
# GSETTINGS_SCHEMA_DIR / XDG_DATA_DIRS that crash the shell).
[ -z "$ST_CLEAN" ] && exec env -i ST_CLEAN=1 HOME="$HOME" USER="$USER" LANG=C.UTF-8 \
    PATH=/usr/local/bin:/usr/bin:/bin XDG_DATA_DIRS=/usr/local/share:/usr/share \
    OUT="${OUT:-}" "$0" "$@"

set -u
H=$(dirname "$(readlink -f "$0")")
PROJ=$(readlink -f "$H/../..")
UUID=spotify-topbar@jorgen-vikinggod.github.com
T=${OUT:-$(mktemp -d /tmp/st-headless.XXXXXX)}
rm -rf "$T"/{config,data,cache,out,run}
mkdir -p "$T"/{config/glib-2.0/settings,data/gnome-shell/extensions,cache,out,run}
chmod 700 "$T/run"   # short path: also hosts the Wayland socket

glib-compile-schemas "$PROJ/schemas"
ln -s "$PROJ" "$T/data/gnome-shell/extensions/$UUID"
cp -r "$H/probe@test" "$T/data/gnome-shell/extensions/"
cat > "$T/config/glib-2.0/settings/keyfile" <<KEY
[org/gnome/shell]
enabled-extensions=['$UUID', 'probe@test']
disable-user-extensions=false
welcome-dialog-last-shown-version='999'
[org/gnome/desktop/interface]
enable-animations=false
KEY

# Serve album art over HTTP so the download + cache path is exercised.
ART=$(ls /usr/share/backgrounds/*.jpg 2>/dev/null | head -1)
mkdir -p "$T/www"; [ -n "$ART" ] && cp "$ART" "$T/www/art.jpg"
PORT=$((20000 + RANDOM % 20000))
python3 -m http.server --bind 127.0.0.1 --directory "$T/www" $PORT > "$T/http.log" 2>&1 & HTTP=$!
ART_URI=http://127.0.0.1:$PORT/art.jpg

export XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache XDG_RUNTIME_DIR=$T/run
export GSETTINGS_BACKEND=keyfile PROBE_OUT=$T/out GIO_USE_VFS=local NO_AT_BRIDGE=1 G_MESSAGES_DEBUG=all

inner() {
    gjs -m "$H/fakeplayer.js" "$ART_URI" > "$T/fakeplayer.log" 2>&1 & FP=$!
    export FAKEPLAYER_PID=$FP
    sleep 1
    gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 \
        --wayland-display=wl-st > "$T/shell.log" 2>&1 & SH=$!
    for _ in $(seq 1 120); do
        grep -q '\[probe\] DONE' "$T/shell.log" && break
        kill -0 $SH 2>/dev/null || break
        sleep 0.5
    done
    kill $SH 2>/dev/null; sleep 1; kill -9 $SH 2>/dev/null; kill $FP 2>/dev/null
    wait $SH $FP 2>/dev/null
}

if command -v dbus-run-session >/dev/null; then
    export -f inner; export H T ART_URI
    dbus-run-session -- bash -c inner
else
    # No dbus-daemon: run a private dbus-broker on an abstract socket.
    export DBUS_SESSION_BUS_ADDRESS=unix:abstract=st-test-bus-$$
    systemd-socket-activate -l "@st-test-bus-$$" \
        env DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" XDG_RUNTIME_DIR="$T/run" \
        dbus-broker-launch --scope user > "$T/broker.log" 2>&1 & BR=$!
    sleep 0.5
    inner
    kill $BR 2>/dev/null; pkill -f "st-test-bus-$$" 2>/dev/null
fi

kill $HTTP 2>/dev/null

echo "== probe"
grep -o '\[probe\].*' "$T/shell.log"
PROBLEMS=$(grep -E 'JS ERROR|Clutter-WARNING|St-WARNING|CRITICAL|\[spotify-topbar\].*(failed|Could not)' "$T/shell.log")
[ -n "$PROBLEMS" ] && { echo "== problems"; echo "$PROBLEMS"; }
echo "== output: $T/out (screenshots), $T/shell.log"

grep -q '\[probe\] DONE' "$T/shell.log" || { echo "FAIL: probe did not finish"; exit 1; }
grep -q 'after player quit visible=false' "$T/shell.log" || { echo "FAIL: indicator not hidden after player quit"; exit 1; }
grep -q 'artStyle=background-image: url(".*/cache/spotify-topbar/art/' "$T/shell.log" || { echo "FAIL: album art not downloaded into cache"; exit 1; }
[ -z "$PROBLEMS" ] || { echo "FAIL: warnings/errors in shell log"; exit 1; }
echo "PASS"
