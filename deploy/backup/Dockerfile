# =============================================================================
# Joneer ERP — 6x Daily Cairo Backup + Non-Destructive Google Drive rclone Sync
# Includes PostgreSQL 17 client tools + official rclone binary + Django CLI
# Build context: repository root (.)
# =============================================================================

FROM rclone/rclone:1.68 AS rclone_stage

FROM python:3.11-slim-bookworm

ENV TZ=Africa/Cairo \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DEBIAN_FRONTEND=noninteractive \
    RCLONE_CONFIG=/config/rclone/rclone.conf

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        gnupg \
        tzdata \
        libpq5 \
        libjpeg62-turbo \
        libwebp7 \
        zlib1g \
        libfreetype6 \
        liblcms2-2 \
        libopenjp2-7 \
        libtiff6; \
    ln -snf /usr/share/zoneinfo/Africa/Cairo /etc/localtime; \
    echo "Africa/Cairo" > /etc/timezone; \
    install -d /usr/share/keyrings; \
    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        | gpg --dearmor -o /usr/share/keyrings/postgresql.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/postgresql.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
        > /etc/apt/sources.list.d/pgdg.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends postgresql-client-17; \
    pg_dump --version; \
    apt-get purge -y --auto-remove gnupg; \
    rm -rf /var/lib/apt/lists/*

COPY --from=rclone_stage /usr/local/bin/rclone /usr/local/bin/rclone
RUN rclone version

WORKDIR /app/backend

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY deploy/backup /app/deploy/backup

RUN chmod +x /app/deploy/backup/run_backup_once.sh /app/deploy/backup/backup_daemon.py \
    && mkdir -p /data/media /data/backups/db /data/backups/bundles /data/backups/pre_restore_safety /config/rclone

CMD ["python", "/app/deploy/backup/backup_daemon.py", "--daemon"]
