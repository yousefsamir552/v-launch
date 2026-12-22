#!/usr/bin/env bash
# =============================================================================
# Joneer ERP — On-Demand Factory Backup & Non-Destructive Google Drive Sync
#
# Usage:
#   docker compose exec backup /app/deploy/backup/run_backup_once.sh --slot manual
#   docker compose exec backup /app/deploy/backup/run_backup_once.sh --sync-only --slot catchup
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DAEMON_PY="${SCRIPT_DIR}/backup_daemon.py"

SLOT="manual"
SYNC_ONLY="false"

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --slot)
      if [[ "$#" -lt 2 ]]; then
        echo "[ERROR] --slot requires a value" >&2
        exit 1
      fi
      SLOT="$2"
      shift 2
      ;;
    --sync-only)
      SYNC_ONLY="true"
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--slot <label>] [--sync-only]"
      exit 0
      ;;
    *)
      echo "[ERROR] Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

PYTHON_BIN="${PYTHON_BIN:-python}"
if ! command -v "${PYTHON_BIN}" >/dev/null 2>&1; then
  PYTHON_BIN="python3"
fi

if [[ "${SYNC_ONLY}" == "true" ]]; then
  exec "${PYTHON_BIN}" "${DAEMON_PY}" --sync-only --slot "${SLOT}"
fi

exec "${PYTHON_BIN}" "${DAEMON_PY}" --once --slot "${SLOT}"
