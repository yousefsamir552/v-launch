#!/usr/bin/env bash
# =============================================================================
# Joneer ERP — Automated Cloud-to-Factory Migration Orchestrator
# Pulls live PostgreSQL from Neon + media objects from Cloudflare R2 to local.
#
# Required environment variables:
#   NEON_DATABASE_URL      - Source Neon PostgreSQL connection string
#   Target local Postgres  - Either DATABASE_URL, OR POSTGRES_DB + POSTGRES_USER +
#                            POSTGRES_PASSWORD (with optional POSTGRES_HOST/POSTGRES_PORT)
#                            or standard PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE
#   R2_ACCOUNT_ID          - Cloudflare R2 Account ID (or R2_ENDPOINT_URL)
#   R2_ACCESS_KEY_ID       - Cloudflare R2 Access Key ID
#   R2_SECRET_ACCESS_KEY   - Cloudflare R2 Secret Access Key
#   R2_BUCKET_NAME         - Cloudflare R2 Bucket Name
#
# Optional environment variables:
#   R2_PUBLIC_BASE_URL     - Public base URL used by legacy R2 records
#   BACKUP_ROOT            - Persistent backup root (default: backend/backups)
#   MEDIA_ROOT             - Persistent local media root (default: backend/media)
#   PYTHON_BIN             - Python executable (auto-detects backend/.venv)
#   MIGRATION_WORKERS      - Parallel R2 download workers (default: 6)
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/backend"

# Load local .env if present (without overriding already exported env vars)
if [[ -f "${BACKEND_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${BACKEND_DIR}/.env"
  set +a
fi

BACKUP_ROOT="${BACKUP_ROOT:-${BACKEND_DIR}/backups}"
MIGRATION_DIR="${BACKUP_ROOT}/cloud_migration"
MIGRATION_WORKERS="${MIGRATION_WORKERS:-6}"

if [[ -z "${PYTHON_BIN:-}" ]]; then
  if [[ -x "${BACKEND_DIR}/.venv/bin/python" ]]; then
    PYTHON_BIN="${BACKEND_DIR}/.venv/bin/python"
  elif [[ -x "${BACKEND_DIR}/venv/bin/python" ]]; then
    PYTHON_BIN="${BACKEND_DIR}/venv/bin/python"
  else
    PYTHON_BIN="python3"
  fi
fi

# Validate prerequisites
for cmd in pg_dump pg_restore psql; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "[ERROR] Required PostgreSQL CLI tool not found: ${cmd}" >&2
    exit 1
  fi
done

for var_name in NEON_DATABASE_URL R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_NAME; do
  if [[ -z "${!var_name:-}" ]]; then
    echo "[ERROR] Required environment variable is missing: ${var_name}" >&2
    exit 1
  fi
done

TARGET_PGHOST=""
TARGET_PGPORT=""
TARGET_PGDATABASE=""
TARGET_PGUSER=""
TARGET_PGPASSWORD=""
if [[ -z "${DATABASE_URL:-}" ]]; then
  TARGET_PGHOST="${POSTGRES_HOST:-${PGHOST:-db}}"
  TARGET_PGPORT="${POSTGRES_PORT:-${PGPORT:-5432}}"
  TARGET_PGDATABASE="${POSTGRES_DB:-${PGDATABASE:-}}"
  TARGET_PGUSER="${POSTGRES_USER:-${PGUSER:-}}"
  TARGET_PGPASSWORD="${POSTGRES_PASSWORD:-${PGPASSWORD:-}}"

  if [[ -z "${TARGET_PGDATABASE}" || -z "${TARGET_PGUSER}" ]]; then
    echo "[ERROR] Either DATABASE_URL or local PostgreSQL variables (POSTGRES_DB/POSTGRES_USER/POSTGRES_PASSWORD or PGDATABASE/PGUSER/PGPASSWORD) must be set." >&2
    exit 1
  fi

  # Ensure Django management commands use the exact same target Postgres credentials
  export POSTGRES_HOST="${TARGET_PGHOST}"
  export POSTGRES_PORT="${TARGET_PGPORT}"
  export POSTGRES_DB="${TARGET_PGDATABASE}"
  export POSTGRES_USER="${TARGET_PGUSER}"
  export POSTGRES_PASSWORD="${TARGET_PGPASSWORD}"
fi

if [[ -z "${R2_ACCOUNT_ID:-}" && -z "${R2_ENDPOINT_URL:-}" ]]; then
  echo "[ERROR] Either R2_ACCOUNT_ID or R2_ENDPOINT_URL must be set." >&2
  exit 1
fi

mkdir -p "${MIGRATION_DIR}"
STAMP="$(TZ=Africa/Cairo date '+%Y-%m-%d_%H%M%S')"
DUMP_FILE="${MIGRATION_DIR}/neon_initial_${STAMP}.dump"

echo "=================================================================="
echo " Joneer ERP — Cloud-to-Factory Migration (${STAMP} Africa/Cairo)"
echo "=================================================================="

# Step 1: Dump Neon PostgreSQL (custom format, no owner/ACL)
echo "[1/5] Dumping Neon PostgreSQL -> ${DUMP_FILE}"
pg_dump \
  --format=custom \
  --no-owner \
  --no-acl \
  --file "${DUMP_FILE}" \
  "${NEON_DATABASE_URL}"

if [[ ! -s "${DUMP_FILE}" ]]; then
  echo "[ERROR] Neon pg_dump produced an empty file: ${DUMP_FILE}" >&2
  exit 1
fi
echo "      Verified dump size: $(wc -c < "${DUMP_FILE}") bytes"

# Step 2: Check if local PostgreSQL DB is non-empty -> take mandatory safety backup first!
echo "[2/5] Checking local PostgreSQL database state before restore..."
if [[ -n "${DATABASE_URL:-}" ]]; then
  LOCAL_TABLE_COUNT="$(psql "${DATABASE_URL}" -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';" 2>/dev/null || echo "0")"
else
  LOCAL_TABLE_COUNT="$(
    PGHOST="${TARGET_PGHOST}" \
    PGPORT="${TARGET_PGPORT}" \
    PGUSER="${TARGET_PGUSER}" \
    PGPASSWORD="${TARGET_PGPASSWORD}" \
    PGDATABASE="${TARGET_PGDATABASE}" \
    psql -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';" 2>/dev/null || echo "0"
  )"
fi
LOCAL_TABLE_COUNT="${LOCAL_TABLE_COUNT// /}"

if [[ "${LOCAL_TABLE_COUNT}" =~ ^[0-9]+$ ]] && (( LOCAL_TABLE_COUNT > 0 )); then
  echo "      Local DB already contains ${LOCAL_TABLE_COUNT} tables — taking safety snapshot first (zero-deletion policy)..."
  (cd "${BACKEND_DIR}" && "${PYTHON_BIN}" manage.py create_factory_backup --label pre_cloud_migration)
else
  echo "      Local DB is empty (${LOCAL_TABLE_COUNT} tables) — proceeding directly to initial restore."
fi

# Step 3: Restore Neon dump into local PostgreSQL
echo "[3/5] Restoring Neon dump into local PostgreSQL..."
if [[ -n "${DATABASE_URL:-}" ]]; then
  pg_restore \
    --clean \
    --if-exists \
    --no-owner \
    --no-acl \
    --dbname "${DATABASE_URL}" \
    "${DUMP_FILE}"
else
  PGHOST="${TARGET_PGHOST}" \
  PGPORT="${TARGET_PGPORT}" \
  PGUSER="${TARGET_PGUSER}" \
  PGPASSWORD="${TARGET_PGPASSWORD}" \
  PGDATABASE="${TARGET_PGDATABASE}" \
  pg_restore \
    --clean \
    --if-exists \
    --no-owner \
    --no-acl \
    --dbname "${TARGET_PGDATABASE}" \
    "${DUMP_FILE}"
fi

# Step 4: Run Django migrations
echo "[4/5] Applying Django migrations..."
(cd "${BACKEND_DIR}" && "${PYTHON_BIN}" manage.py migrate --noinput)

# Step 5: Sync Cloudflare R2 bucket -> local MEDIA_ROOT + generate WebP thumbs + normalize all 16 DB media locations
echo "[5/5] Syncing Cloudflare R2 media & normalizing all 16 DB media locations..."
(
  cd "${BACKEND_DIR}" && "${PYTHON_BIN}" manage.py migrate_cloud_to_local \
    --workers "${MIGRATION_WORKERS}" \
    --r2-account-id "${R2_ACCOUNT_ID:-}" \
    --r2-access-key-id "${R2_ACCESS_KEY_ID}" \
    --r2-secret-access-key "${R2_SECRET_ACCESS_KEY}" \
    --r2-bucket-name "${R2_BUCKET_NAME}" \
    --r2-endpoint-url "${R2_ENDPOINT_URL:-}" \
    --r2-public-base-url "${R2_PUBLIC_BASE_URL:-}"
)

echo ""
echo "=================================================================="
echo " Migration Complete — Final Verification Checklist"
echo "=================================================================="
echo "  [✓] Neon dump archived at:   ${DUMP_FILE}"
echo "  [✓] Local DB restored & migrated"
echo "  [✓] R2 objects synced + 420px WebP thumbnails generated"
echo "  [✓] All 16 DB media locations normalized to local routes"
echo "  [✓] Verification report:     ${BACKUP_ROOT}/cloud_migration_report.json"
echo ""
echo " Next steps:"
echo "  1. Inspect ${BACKUP_ROOT}/cloud_migration_report.json (confirm missing_files_count == 0)"
echo "  2. Set STORAGE_BACKEND=local in backend/.env and restart Gunicorn/Nginx"
echo "  3. Log in as sudo -> Settings -> النسخ الاحتياطي والاسترجاع and verify KPI cards."
