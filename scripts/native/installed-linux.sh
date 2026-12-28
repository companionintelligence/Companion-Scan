#!/usr/bin/env bash
# Ephemeral hosted runner or a disposable Fedora container only.
set -euo pipefail
shopt -s nullglob
name=companion-scan-editor
case "$KIND" in
  deb)
    test "$GITHUB_ACTIONS" = true
    packages=("$PWD"/packages/deb/*.deb)
    test "${#packages[@]}" = 1
    VERSION=$(node -p 'require("./desktop/package.json").version')
    test "$(dpkg-deb -f "${packages[0]}" Version)" = "$VERSION"
    sudo apt-get update
    sudo apt-get install -y xvfb xauth xdotool dbus-x11 libayatana-appindicator3-1 libxdo3 "${packages[0]}"
    ;;
  rpm)
    test -f /.dockerenv
    packages=(/packages/rpm/*.rpm)
    test "${#packages[@]}" = 1
    test "$(rpm -qp --qf '%{VERSION}' "${packages[0]}")" = "$VERSION"
    name=$(rpm -qp --qf '%{NAME}' "${packages[0]}")
    dnf -y install xorg-x11-server-Xvfb xorg-x11-xauth xdotool dbus-daemon webkit2gtk4.1 shadow-utils util-linux "${packages[0]}"
    useradd -m tester
    ;;
  *) exit 2 ;;
esac
sha256sum "${packages[0]}"
test -s '/usr/lib/Companion Scan Editor/web/viewer.html'
# Without %u the browser can launch the editor but the sign-in callback is lost.
entry='/usr/share/applications/Companion Scan Editor.desktop'
grep -Fxq 'Exec=companion-scan-desktop %u' "$entry"
grep -Eq '^MimeType=(.*;)?x-scheme-handler/computer\.ci\.scan\.desktop(;.*)?$' "$entry"
ldd /usr/bin/companion-scan-desktop > /tmp/desktop-libraries
if grep 'not found' /tmp/desktop-libraries; then exit 1; fi
# A new process alone does not establish that the window appeared.
cat >/tmp/window-smoke <<'EOF'
set -euo pipefail
export LIBGL_ALWAYS_SOFTWARE=1
companion-scan-desktop &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
timeout 45 xdotool search --sync --onlyvisible --all --pid "$pid" --name 'Companion Scan'
sleep 3
kill -0 "$pid"
EOF
if [[ "$KIND" == deb ]]; then
  dbus-run-session -- xvfb-run -a bash /tmp/window-smoke
  sudo apt-get purge -y "$name"
else
  runuser -u tester -- bash -c '
    Xvfb :88 -screen 0 1600x1000x24 -nolisten tcp &
    export DISPLAY=:88
    for i in {1..50}; do test -S /tmp/.X11-unix/X88 && break; sleep 0.2; done
    dbus-run-session -- bash /tmp/window-smoke
  '
  rpm -e "$name"
fi
test ! -e /usr/bin/companion-scan-desktop
