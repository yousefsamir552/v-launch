"""
WSGI config for core project.

It exposes the WSGI callable as a module-level variable named ``application``.

IMPORTANT:
Do NOT execute synchronous database migrations, advisory locks, or schema
self-healing inside this module on import. Gunicorn (especially with
``--preload``) imports ``core.wsgi`` before binding ``0.0.0.0:$PORT``, so any
blocking DB work here can trigger Render's port-scan startup timeout.
Migrations run in the build phase (``python manage.py migrate``), and runtime
schema self-healing runs lazily or in a post-worker-init daemon thread
(see ``backend/gunicorn.conf.py`` and ``api/services_schema_seed.py``).
"""

import os
from django.core.wsgi import get_wsgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')

application = get_wsgi_application()
