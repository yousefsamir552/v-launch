"""
Gunicorn configuration for Joneer ERP (Render / production).

Ensures Gunicorn binds ``0.0.0.0:$PORT`` immediately without preloading heavy
DB work before socket creation, and kicks off the guarded background schema
self-heal thread strictly after each worker finishes Django initialization.
"""

import os

bind = f"0.0.0.0:{os.environ.get('PORT', '8000')}"
preload_app = False
workers = int(os.environ.get('WEB_CONCURRENCY', '1'))
worker_class = os.environ.get('GUNICORN_WORKER_CLASS', 'gthread')
threads = int(os.environ.get('GUNICORN_THREADS', '4'))
if os.path.isdir('/dev/shm'):
    worker_tmp_dir = '/dev/shm'
max_requests = int(os.environ.get('GUNICORN_MAX_REQUESTS', '1000'))
max_requests_jitter = 100
timeout = int(os.environ.get('GUNICORN_TIMEOUT', '120'))
graceful_timeout = int(os.environ.get('GUNICORN_GRACEFUL_TIMEOUT', '30'))
keepalive = int(os.environ.get('GUNICORN_KEEPALIVE', '5'))


def post_worker_init(worker):
    """Run guarded non-blocking schema warmup after worker boot and port bind."""
    try:
        from api.services_schema_seed import schedule_startup_schema_self_heal

        schedule_startup_schema_self_heal()
    except Exception:
        pass
