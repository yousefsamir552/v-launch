# =============================================================================
# Joneer ERP — Production Django/Gunicorn Backend Dockerfile
# Base: python:3.11-slim-bookworm + PostgreSQL 17 Client Tools (PGDG)
# Build context: repository root (.)
# =============================================================================

FROM python:3.11-slim-bookworm

ENV TZ=Africa/Cairo \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DEBIAN_FRONTEND=noninteractive

# Install OS dependencies, Africa/Cairo timezone, Pillow/cryptography/psycopg2
# runtime libraries, and official PostgreSQL 17 client tools (pg_dump/pg_restore v17)
# so Neon PG 16/17 dumps succeed cleanly without server version mismatch errors.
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
    pg_restore --version; \
    apt-get purge -y --auto-remove gnupg; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend

# Install Python dependencies cleanly with layer caching
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r /app/backend/requirements.txt

# Copy backend source, migration scripts, and container entrypoint
COPY backend /app/backend
COPY scripts /app/scripts
COPY deploy/backend/entrypoint.sh /app/deploy/backend/entrypoint.sh

RUN chmod +x /app/deploy/backend/entrypoint.sh /app/scripts/pull_cloud_to_factory.sh \
    && mkdir -p /data/media /data/media/_trash /data/backups/db /data/backups/bundles /data/backups/pre_restore_safety

EXPOSE 8000

ENTRYPOINT ["/app/deploy/backend/entrypoint.sh"]
CMD ["gunicorn", "core.wsgi:application", "-c", "gunicorn.conf.py"]
