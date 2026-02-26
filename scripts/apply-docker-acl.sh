#!/usr/bin/env bash
# Apply a persistent ACL fix so the current user can access /var/run/docker.sock
# This creates a systemd drop-in for docker.service that reapplies an ACL after
# docker starts. Requires root privileges to write under /etc/systemd.

set -euo pipefail

if [ "$(uname -s)" != "Linux" ]; then
  echo "This helper is only for Linux (systemd). Aborting." >&2
  exit 2
fi

if [ "$EUID" -ne 0 ]; then
  echo "This script needs root to write /etc/systemd/system/docker.service.d/socket-acl.conf"
  echo "You can run it with sudo, or run the commands printed below manually as root."
  echo
  echo "Manual commands to run as root:"
  cat <<'EOF'
mkdir -p /etc/systemd/system/docker.service.d
tee /etc/systemd/system/docker.service.d/socket-acl.conf <<'UNIT'
[Service]
ExecStartPost=/usr/bin/setfacl -m u:$(logname):rw /var/run/docker.sock
UNIT
systemctl daemon-reload
systemctl restart docker
EOF
  exit 3
fi

mkdir -p /etc/systemd/system/docker.service.d
cat > /etc/systemd/system/docker.service.d/socket-acl.conf <<'UNIT'
[Service]
ExecStartPost=/usr/bin/setfacl -m u:$(logname):rw /var/run/docker.sock
UNIT

echo "Wrote /etc/systemd/system/docker.service.d/socket-acl.conf"
echo "Reloading systemd daemon and restarting docker (may require docker installed)."
systemctl daemon-reload || true
systemctl restart docker || true

echo "Done. If Docker fails to start, inspect systemctl status docker and /var/log/syslog or journalctl -u docker." 
