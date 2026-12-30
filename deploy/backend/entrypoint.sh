#!/usr/bin/env bash
# =============================================================================
# Joneer ERP — Backend Container Entrypoint
# 1. Ensures persistent media & backup directory structure exists.
# 2. Waits up to 30s for PostgreSQL readiness (via DATABASE_URL or POSTGRES_*/PG* env).
# 3. Applies pending Django migrations and collects static assets (WhiteNoise).
# 4. Execs Gunicorn (or any explicit override command).
# =============================================================================

set -euo pipefail

MEDIA_DIR="${MEDIA_ROOT:-/data/media}"
BACKUP_DIR="${BACKUP_ROOT:-/data/backups}"

mkdir -p \
  "${MEDIA_DIR}" \
  "${MEDIA_DIR}/_trash" \
  "${BACKUP_DIR}/db" \
  "${BACKUP_DIR}/bundles" \
  "${BACKUP_DIR}/pre_restore_safety"

# Wait for PostgreSQL readiness (up to 30s) when PostgreSQL is configured via DATABASE_URL or POSTGRES_*/PG*
if [[ ( -n "${DATABASE_URL:-}" && "${DATABASE_URL}" == postgres* ) || ( -n "${POSTGRES_DB:-}" && -n "${POSTGRES_USER:-}" && -n "${POSTGRES_PASSWORD:-}" ) || ( -n "${PGDATABASE:-}" && -n "${PGUSER:-}" ) ]]; then
  echo "[entrypoint] Waiting for PostgreSQL readiness (max 30s)..."
  python - <<'PY'
import os
import sys
import time
import psycopg2

db_url = os.environ.get("DATABASE_URL", "").strip()
deadline = time.monotonic() + 30.0
last_err = None

if db_url.startswith("postgres"):
    connect_kwargs = {"dsn": db_url, "connect_timeout": 3}
else:
    host = os.environ.get("POSTGRES_HOST", "").strip() or os.environ.get("PGHOST", "").strip() or "db"
    port = os.environ.get("POSTGRES_PORT", "").strip() or os.environ.get("PGPORT", "").strip() or "5432"
    dbname = os.environ.get("POSTGRES_DB", "").strip() or os.environ.get("PGDATABASE", "").strip()
    user = os.environ.get("POSTGRES_USER", "").strip() or os.environ.get("PGUSER", "").strip()
    password = os.environ.get("POSTGRES_PASSWORD")
    if password is None:
        password = os.environ.get("PGPASSWORD", "")
    connect_kwargs = {
        "host": host,
        "port": port,
        "dbname": dbname,
        "user": user,
        "password": password,
        "connect_timeout": 3,
    }

while time.monotonic() < deadline:
    try:
        conn = psycopg2.connect(**connect_kwargs)
        conn.close()
        print("[entrypoint] PostgreSQL is ready.", flush=True)
        sys.exit(0)
    except Exception as exc:
        last_err = exc
        time.sleep(1.0)

print(f"[entrypoint] ERROR: PostgreSQL not ready after 30s: {last_err}", file=sys.stderr, flush=True)
sys.exit(1)
PY
fi

echo "[entrypoint] Running Django migrations..."
python manage.py migrate --noinput

# Collect static assets when STATIC_ROOT is configured (enables Django /admin/ via WhiteNoise)
if python -c "import os, django; os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings'); django.setup(); from django.conf import settings; raise SystemExit(0 if getattr(settings, 'STATIC_ROOT', None) else 1)"; then
  echo "[entrypoint] Collecting Django static assets..."
  python manage.py collectstatic --noinput --clear >/dev/null
fi

if [[ "$#" -gt 0 ]]; then
  exec "$@"
fi

exec gunicorn core.wsgi:application -c gunicorn.conf.py
