#!/usr/bin/env bash
# Repair helper for NanoClaw
# Detects platform, verifies container runtime, optionally builds, and restarts the service.
# Usage: scripts/repair-nanoclaw.sh [--no-build] [--build] [--tail]

set -euo pipefail

PROJECT_ROOT="$(pwd)"
LOG_DIR="$PROJECT_ROOT/logs"
MAIN_LOG="$LOG_DIR/nanoclaw.log"
ERR_LOG="$LOG_DIR/nanoclaw.error.log"

TAIL=false
DO_BUILD=auto

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tail) TAIL=true; shift ;;
    --no-build) DO_BUILD=false; shift ;;
    --build) DO_BUILD=true; shift ;;
    --help|-h) echo "Usage: $0 [--no-build|--build] [--tail]"; exit 0 ;;
    *) echo "Unknown arg: $1"; exit 2 ;;
  esac
done

mkdir -p "$LOG_DIR"

is_wsl() {
  if [[ "$(uname -s)" != "Linux" ]]; then
    return 1
  fi
  if grep -qi microsoft /proc/version 2>/dev/null; then
    return 0
  fi
  return 1
}

platform() {
  case "$(uname -s)" in
    Darwin) echo "macos" ;;
    Linux) echo "linux" ;;
    *) echo "unknown" ;;
  esac
}

command_exists() { command -v "$1" >/dev/null 2>&1; }

echo "[repair] Project: $PROJECT_ROOT"
PLATFORM=$(platform)
WSL=false
if is_wsl; then WSL=true; fi
echo "[repair] Platform: $PLATFORM (WSL=$WSL)"

ensure_container_runtime() {
  if [[ "$PLATFORM" == "macos" ]]; then
    if command_exists container; then
      echo "[repair] Using Apple Container (container) runtime"
      if ! container system status >/dev/null 2>&1; then
        echo "[repair] Starting Apple Container runtime..."
        container system start || true
      fi
      return 0
    fi
  fi

  if command_exists docker; then
    echo "[repair] Using Docker runtime"
    if ! docker info >/dev/null 2>&1; then
      echo "[repair] Docker not running — attempting to start (may require privileges)"
      if [[ "$PLATFORM" == "macos" ]]; then
        open -a Docker || true
      else
        sudo systemctl start docker || true
      fi
      sleep 3
      if ! docker info >/dev/null 2>&1; then
        echo "[repair][error] docker info still failing — please start Docker Desktop or the docker daemon and re-run this script."
        return 2
      fi
    fi
    return 0
  fi

  echo "[repair][error] No supported container runtime found (docker or container)."
  return 3
}

restart_service() {
  if [[ "$PLATFORM" == "macos" ]]; then
    PLIST="${HOME}/Library/LaunchAgents/com.nanoclaw.plist"
    if launchctl list | grep -q com.nanoclaw; then
      echo "[repair] Restarting launchd service com.nanoclaw"
      launchctl kickstart -k gui/$(id -u)/com.nanoclaw || true
    elif [[ -f "$PLIST" ]]; then
      echo "[repair] Loading plist: $PLIST"
      launchctl load "$PLIST" || true
      launchctl kickstart -k gui/$(id -u)/com.nanoclaw || true
    else
      echo "[repair] No plist found at $PLIST — ensure setup/service wrote the plist or run setup step 'service'"
      return 1
    fi
    return 0
  fi

  if [[ "$PLATFORM" == "linux" ]]; then
    # detect systemd user session
    if systemctl --user >/dev/null 2>&1; then
      echo "[repair] Using systemd --user"
      systemctl --user daemon-reload || true
      systemctl --user restart nanoclaw || true
      if systemctl --user is-active --quiet nanoclaw; then
        echo "[repair] nanoclaw service active"
      else
        echo "[repair][warn] nanoclaw service not active after restart — check 'journalctl --user -u nanoclaw'"
      fi
      return 0
    fi

    # fallback: nohup wrapper
    WRAPPER="$PROJECT_ROOT/start-nanoclaw.sh"
    if [[ -f "$WRAPPER" ]]; then
      echo "[repair] Running nohup wrapper: $WRAPPER"
      bash "$WRAPPER" || true
      return 0
    fi

    echo "[repair][error] No systemd user session and no start-nanoclaw.sh wrapper found."
    return 2
  fi

  echo "[repair][error] Unsupported platform: $PLATFORM"
  return 4
}

if [[ "$DO_BUILD" == "auto" ]]; then
  # default: build when dist not present or older than src
  if [[ ! -d dist || ! -f dist/index.js ]]; then
    DO_BUILD=true
  else
    DO_BUILD=false
  fi
fi

if [[ "$DO_BUILD" == true ]]; then
  echo "[repair] Running npm run build"
  if ! npm run build 2>&1 | tee "$LOG_DIR/setup-build.log"; then
    echo "[repair][error] Build failed — see $LOG_DIR/setup-build.log and $ERR_LOG"
    # continue to try restart; user may prefer to inspect build errors
  else
    echo "[repair] Build succeeded"
  fi
fi

echo "[repair] Ensuring container runtime available"
ensure_container_runtime || true

echo "[repair] Restarting service"
restart_service || true

echo "[repair] Waiting a few seconds for service to settle..."
sleep 2

echo "[repair] Recent logs (last 200 lines) -> $MAIN_LOG"
if [[ -f "$MAIN_LOG" ]]; then
  tail -n 200 "$MAIN_LOG" || true
else
  echo "[repair] No main log found at $MAIN_LOG"
fi

if [[ -f "$ERR_LOG" ]]; then
  echo "[repair] Recent error log (last 200 lines) -> $ERR_LOG"
  tail -n 200 "$ERR_LOG" || true
fi

if [[ "$TAIL" == true ]]; then
  echo "[repair] Tailing logs (press Ctrl-C to exit)"
  tail -n +1 -F "$MAIN_LOG" "$ERR_LOG" 2>/dev/null || true
fi

echo "[repair] Done"
