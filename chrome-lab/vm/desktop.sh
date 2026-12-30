#!/bin/bash
# systemd starts this as the unprivileged viewer, never as Lima's administrative user.
set -euo pipefail
umask 077
cd /home/viewer
export DISPLAY=:1 XAUTHORITY=/run/chrome-lab/Xauthority XDG_RUNTIME_DIR=/run/chrome-lab
: >"$XAUTHORITY"
xauth add "$DISPLAY" . "$(mcookie)"

# Stop Chrome first so it can flush its profile with the display still running.
# Also handle a stop while the window manager is still starting up.
finish() {
    trap - EXIT TERM INT
    rm -f "$XDG_RUNTIME_DIR/ready"
    if [[ -n ${chrome_pid:-} ]]; then
        kill -TERM "$chrome_pid" 2>/dev/null || true
        wait "$chrome_pid" || true
    fi
    for pid in "${wm_pid:-}" "${display_pid:-}" "${bus_pid:-}"; do
        if [[ -n $pid ]]; then kill -TERM "$pid" 2>/dev/null || true; fi
    done
    wait || true
    # Chrome's helpers can briefly outlive their parents. With KillMode=mixed,
    # systemd would otherwise kill those helpers as soon as this script exits.
    for _ in {1..30}; do
        mapfile -t processes </sys/fs/cgroup/system.slice/chrome-lab.service/cgroup.procs
        if (( ${#processes[@]} <= 1 )); then break; fi
        sleep .1
    done
}
trap finish EXIT
trap 'exit 0' TERM INT
# RFB has no network listener. The only path in is the viewer's private Unix socket
# over the already authenticated Lima connection. Do not enable TCP or clipboard.
Xtigervnc "$DISPLAY" -auth "$XAUTHORITY" -nolisten tcp -noreset \
    -desktop 'Chrome Lab' -geometry 1200x820 -depth 24 -rfbport -1 \
    -rfbunixpath "$XDG_RUNTIME_DIR/display" -rfbunixmode 0600 -SecurityTypes None \
    -NeverShared -DisconnectClients=0 -noclipboard -AllowOverride= \
    -SendCutText=0 -AcceptCutText=0 -SetPrimary=0 -SendPrimary=0 &
display_pid=$!
for _ in {1..80}; do
    kill -0 "$display_pid"
    if xdpyinfo >/dev/null 2>&1; then break; fi
    sleep .1
done
xdpyinfo >/dev/null
# Run a private bus as a direct child so shutdown can reap it too.
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
dbus-daemon --session --nofork --nopidfile --address="$DBUS_SESSION_BUS_ADDRESS" &
bus_pid=$!
for _ in {1..50}; do
    kill -0 "$bus_pid"
    if [[ -S $XDG_RUNTIME_DIR/bus ]]; then break; fi
    sleep .1
done
[[ -S $XDG_RUNTIME_DIR/bus ]]
xset s off
xsetroot -solid '#242634'
openbox --config-file /opt/pi-lab/vm/openbox.xml &
wm_pid=$!
wait_for_window() {
    for _ in {1..100}; do
        kill -0 "$1"
        if [[ $(xprop -root "$2") =~ 'window id # 0x'[1-9a-f] ]]; then return; fi
        sleep .1
    done
    exit 1
}
wait_for_window "$wm_pid" _NET_SUPPORTING_WM_CHECK
# The test profile starts with a local page. No remote debugging, browser automation
# flags, real Chrome data, credential migration, extension auto-install or sandbox exceptions.
google-chrome-stable --no-first-run --no-default-browser-check --start-maximized http://127.0.0.1:8765/ &
chrome_pid=$!
wait_for_window "$chrome_pid" _NET_CLIENT_LIST
touch "$XDG_RUNTIME_DIR/ready"
wait -n "$chrome_pid" "$wm_pid" "$display_pid" "$bus_pid" || true
