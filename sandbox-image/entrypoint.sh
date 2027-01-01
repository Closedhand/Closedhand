#!/bin/bash
set -e

# 0. The way out (egress.sh): the internet and Closedhand's gateway, never
# the local network or the database. Set as root before anything else runs,
# then NET_ADMIN is given up for good by this script and all it starts, so
# not even a program that became root in here could change the rules. The
# Mac's VM sets its own (desktop/workspace/guest/init.sh).
if [ "${SANDBOX_MODE:-}" != "vm" ] && [ -z "${CLOSEDHAND_EGRESS_SET:-}" ] && [ "$(id -u)" = 0 ]; then
    /usr/local/sbin/closedhand-egress || true
    export CLOSEDHAND_EGRESS_SET=1
    if setpriv --bounding-set -net_admin --inh-caps -net_admin true 2>/dev/null; then
        exec setpriv --bounding-set -net_admin --inh-caps -net_admin -- "$0" "$@"
    fi
fi

# The token is the agent's alone: the display, the window manager, Chrome
# and websockify start without it, and only the agent gets it (the last line).
AGENT_TOKEN="${SANDBOX_TOKEN:-}"
unset SANDBOX_TOKEN

# 1. Fix workspace ownership (Railway volumes mount as root)
chown sandbox:sandbox /workspace 2>/dev/null || true
mkdir -p /tmp/matplotlib && chown sandbox:sandbox /tmp/matplotlib
# Browser profile lives ON the volume so logins survive redeploys
mkdir -p /workspace/.chromium-profile && chown -R sandbox:sandbox /workspace/.chromium-profile

# 2. Downloads go to workspace
mkdir -p /home/sandbox/.config
cat > /home/sandbox/.config/user-dirs.dirs <<'XDGEOF'
XDG_DOWNLOAD_DIR="/workspace"
XDG_DOCUMENTS_DIR="/workspace"
XDGEOF
chown -R sandbox:sandbox /home/sandbox/.config

# With little memory for everything (Docker given under 6 GB), the screen and
# its browser rest until something needs them (agent/screen-rest.js): they
# hold most of a gigabyte. With more they are always on, so nobody waits.
# While the file asleep is there each of the parts
# below waits on a pipe of its own, which the agent writes to as it wakes them.
# The Mac's VM sleeps whole instead.
SCREEN_REST=""
if [ "${SANDBOX_MODE:-}" != "vm" ] && [ "$(awk '/^MemTotal/ { print $2 }' /proc/meminfo)" -lt 6000000 ]; then
    export SCREEN_REST=/run/closedhand-screen
    rm -rf "$SCREEN_REST" && mkdir -p "$SCREEN_REST" && touch "$SCREEN_REST/asleep"
    for part in display windows browser stream; do mkfifo "$SCREEN_REST/$part"; done
    chown -R sandbox:sandbox "$SCREEN_REST"
fi
asleep() { [ -n "$SCREEN_REST" ] && [ -e "$SCREEN_REST/asleep" ]; }
rest_as() { while asleep; do read -r _ < "$SCREEN_REST/$1" || true; done; }
ended() { asleep || echo "[entrypoint] $1, restarting" >&2; }
# What draws on the display waits until it answers.
await_display() {
    for _ in $(seq 50); do xdpyinfo -display :99 >/dev/null 2>&1 && return 0; asleep && return 0; sleep 0.2; done
}

# 3. The screen: TigerVNC's Xvnc is the display and shares it, supervised.
# Chrome already had a supervisor; the display it depends on did not, so an
# OOM-killed display left Chrome crash-looping on "Missing X server" for ever
# with nothing to heal it.
# Xvnc sends a frame for each one the viewer asks for, and the viewer asks
# ahead (webapp/public/novnc/closedhand-screen.js); its own way, frames sent
# unasked, waits for each one's fence and gives one per round trip.
# The size is what a person watching over the internet pays for: every
# redraw crosses the tunnel, and at 1920x1080 a full one was about 290 KB,
# close to a second on a phone. 1280x800 is a normal laptop screen for the
# sites and about 45% less to send. A phone watching gets a phone-shaped
# screen instead (agent /desktop/shape, by RandR).
# Only this machine connects (websockify, below); no password, as before.
# The lock and socket the display leaves when it is killed outright (out of
# memory) outlive it, and so do ones from before a restart (the container
# keeps /tmp). The display then refuses to start while the lock's process
# number is in use, by anything at all, so the screen stayed grey for good.
# A lock not held by a display that is running is stale.
clear_stale_display() {
    local pid
    [ -f /tmp/.X99-lock ] || return 0
    pid=$(tr -d ' \n' < /tmp/.X99-lock || true)
    if [ -n "$pid" ] && [ "$(cat /proc/"$pid"/comm 2>/dev/null)" != "Xvnc" ]; then
        rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
        echo "[entrypoint] cleared a stale display lock" >&2
    fi
}
display_supervisor() {
    while true; do
        rest_as display
        clear_stale_display
        gosu sandbox Xvnc :99 -geometry 1280x800 -depth 24 -rfbport 5900 -localhost \
            -SecurityTypes None -AlwaysShared -AcceptSetDesktopSize=0 \
            -ac +extension GLX +render -noreset || true
        ended "Xvnc exited"
        sleep 1
    done
}
display_supervisor &
sleep 0.5

export DISPLAY=:99

# 4. Openbox, same treatment: without it windows lose management quietly.
# Its settings are the image's own (/etc/xdg/openbox/rc.xml): a copy the
# phone shape once wrote in the person's home folder kept windows to the top
# of a screen that is no longer taller than it looks.
rm -f /home/sandbox/.config/openbox/rc.xml
openbox_supervisor() {
    while true; do
        rest_as windows
        await_display
        gosu sandbox env DISPLAY=:99 openbox || true
        ended "openbox exited"
        sleep 1
    done
}
openbox_supervisor &
sleep 0.3

# 5. Launch Chrome in near-fullscreen (persistent profile on volume).
# Fresh profile: open Google sign-in so the first thing a user does is log in.
# Otherwise its new tab page, which is Google's (chrome-policies.json).
START_URL=""
if [ ! -d /workspace/.chromium-profile/Default ]; then
    START_URL="https://accounts.google.com"
fi

# Chrome IS the interface on this machine. There is no dock, panel or desktop to
# relaunch it from, so closing the last tab used to quit Chrome and leave the
# user staring at a black screen with no way back, and take the CDP port down
# with it so the bot could not use the browser either. Keep it running: on exit
# it comes straight back on a new tab page, the way closing the last tab behaves
# on a normal desktop.
browser_supervisor() {
    local url="$1"
    local fails=0 started ran
    while true; do
        rest_as browser
        await_display
        started=$(date +%s)
        if [ -n "$url" ]; then
            gosu sandbox env DISPLAY=:99 /usr/local/bin/chromium-launcher \
                --start-maximized --window-size=1280,760 --window-position=0,0 \
                --disable-session-crashed-bubble --hide-crash-restore-bubble --no-first-run "$url" || true
        else
            gosu sandbox env DISPLAY=:99 /usr/local/bin/chromium-launcher \
                --start-maximized --window-size=1280,760 --window-position=0,0 \
                --disable-session-crashed-bubble --hide-crash-restore-bubble --no-first-run || true
        fi
        ran=$(( $(date +%s) - started ))
        url=""  # relaunches land on the new tab page, not the first-run sign-in
        ended "Chrome exited after ${ran}s"

        # Exiting instantly and repeatedly means the profile or display is
        # broken, not that a user closed a tab. Back off rather than spin.
        if [ "$ran" -lt 5 ]; then fails=$((fails + 1)); else fails=0; fi
        if [ "$fails" -ge 5 ]; then
            echo "[entrypoint] Chrome failed to stay up $fails times, waiting 30s" >&2
            sleep 30
            fails=0
        else
            sleep 1
        fi
    done
}
browser_supervisor "$START_URL" &
sleep 1


# 6. Start websockify, on this machine only: the screen leaves it through the
# agent (/desktop/vnc, server.js), which asks for the token first, as the
# Mac's VM host does. Its own port was open to every container beside it,
# and the screen it shows has no password.
WS_LISTEN="127.0.0.1:6080"
# Supervised like the rest: it carries the screen to the Computers tab, and
# without it the browser runs on with nobody able to see it.
websockify_supervisor() {
    while true; do
        rest_as stream
        gosu sandbox websockify "$WS_LISTEN" localhost:5900 || true
        ended "websockify exited"
        sleep 2
    done
}
websockify_supervisor &

# 7. Run the CMD (agent server), under tini: the agent server would otherwise
# be process 1, which collects no finished processes, and each browser that
# crashed stayed in the process table (thousands after a few hours of a grey
# screen). -s collects them even where tini is not process 1.
SANDBOX_TOKEN="$AGENT_TOKEN" exec tini -s -- gosu sandbox env DISPLAY=:99 "$@"
