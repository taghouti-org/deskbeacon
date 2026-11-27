#!/bin/sh
# Install Deskbeacon as a user service: it starts when you log in to the
# desktop, lives in the tray, and is restarted if it crashes.
#   ./packaging/install-service.sh            install / update and start
#   ./packaging/install-service.sh --remove   stop and remove
set -e
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/deskbeacon.service"

if [ "$1" = "--remove" ]; then
  systemctl --user disable --now deskbeacon.service 2>/dev/null || true
  rm -f "$UNIT"
  systemctl --user daemon-reload
  echo "Removed."
  exit 0
fi

# Electron's own sandbox helper must be owned by root to be used; without that
# (see README) the app has to be started with --no-sandbox.
SANDBOX="$APP_DIR/node_modules/electron/dist/chrome-sandbox"
FLAGS=""
if [ "$(stat -c '%U %a' "$SANDBOX" 2>/dev/null)" != "root 4755" ]; then FLAGS="--no-sandbox"; fi

mkdir -p "$UNIT_DIR"
cat > "$UNIT" <<UNIT_EOF
[Unit]
Description=Deskbeacon team status board
After=graphical-session.target
PartOf=graphical-session.target

[Service]
ExecStart=$APP_DIR/node_modules/electron/dist/electron $FLAGS $APP_DIR --hidden
Restart=on-failure
RestartSec=5

[Install]
WantedBy=graphical-session.target
UNIT_EOF

systemctl --user daemon-reload
systemctl --user enable deskbeacon.service
systemctl --user restart deskbeacon.service
echo "Installed: $UNIT"
systemctl --user --no-pager status deskbeacon.service | head -4
