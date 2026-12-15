"""
WSGI config for core project.

It exposes the WSGI callable as a module-level variable named ``application``.
"""

import os
from django.core.wsgi import get_wsgi_application
from django.core.management import call_command

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')

application = get_wsgi_application()

# تطبيق تحديثات الجداول تلقائياً عند تشغيل الخادم على الاستضافة (Render وغيرها)
# مع قفل استشاري على PostgreSQL لمنع تصادم عمال Gunicorn عند بدء التشغيل المتزامن.
_MIGRATE_ADVISORY_LOCK_ID = 74656572
try:
    from django.db import connection
    if connection.vendor == 'postgresql':
        lock_acquired = False
        try:
            with connection.cursor() as cursor:
                cursor.execute('SELECT pg_advisory_lock(%s)', [_MIGRATE_ADVISORY_LOCK_ID])
                lock_acquired = True
            call_command('migrate', interactive=False, verbosity=1)
        finally:
            if lock_acquired:
                try:
                    with connection.cursor() as cursor:
                        cursor.execute('SELECT pg_advisory_unlock(%s)', [_MIGRATE_ADVISORY_LOCK_ID])
                except Exception as unlock_exc:
                    print(f"Auto-migrate unlock notice: {unlock_exc}")
    else:
        call_command('migrate', interactive=False, verbosity=1)
except Exception as exc:
    print(f"Auto-migrate notice: {exc}")
