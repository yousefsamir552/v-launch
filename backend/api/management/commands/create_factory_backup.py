"""Create a factory database dump (and optionally a full media `.tar.gz` bundle).

Usage::

    python manage.py create_factory_backup
    python manage.py create_factory_backup --label slot_1000
    python manage.py create_factory_backup --label nightly --include-media-tar
    python manage.py create_factory_backup --include-media-tar --include-trash --output-dir /srv/backups
"""

from django.core.management.base import BaseCommand, CommandError

from api.services_backup import create_factory_backup


class Command(BaseCommand):
    help = (
        'ينشئ نسخة احتياطية كاملة لقاعدة البيانات (مع ملف .meta.json و SHA-256) داخل BACKUP_ROOT، '
        'مع خيار حزمة .tar.gz شاملة للصور والملفات دون حذف أي نسخ سابقة.'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--label',
            type=str,
            default='scheduled',
            help='تسمية اللقطة أو سبب النسخ (افتراضي: scheduled).',
        )
        parser.add_argument(
            '--include-media-tar',
            action='store_true',
            default=False,
            help='إنشاء حزمة .tar.gz شاملة تحتوي قاعدة البيانات + manifest.json + مجلد media/.',
        )
        parser.add_argument(
            '--include-trash',
            action='store_true',
            default=False,
            help='تضمين أرشيف المحذوفات (_trash/) داخل الحزمة الشاملة (افتراضي: False).',
        )
        parser.add_argument(
            '--output-dir',
            type=str,
            default=None,
            help='مجلد حفظ النسخ الاحتياطية (افتراضي: settings.BACKUP_ROOT).',
        )

    def handle(self, *args, **options):
        label = options.get('label') or 'scheduled'
        include_media_tar = bool(options.get('include_media_tar'))
        include_trash = bool(options.get('include_trash'))
        output_dir = options.get('output_dir') or None

        try:
            result = create_factory_backup(
                label=label,
                include_media_tar=include_media_tar,
                include_trash=include_trash,
                output_dir=output_dir,
            )
        except Exception as exc:
            raise CommandError(f'فشل إنشاء النسخة الاحتياطية: {exc}') from exc

        db_meta = result['db']
        self.stdout.write(
            self.style.SUCCESS(
                f"[DB Backup] {db_meta['path']} "
                f"({db_meta['format']} | {db_meta['size_bytes']} bytes | sha256={db_meta['sha256'][:16]}...)"
            )
        )
        self.stdout.write(
            f"  Migration head: {db_meta.get('django_migration_head') or 'n/a'} | "
            f"Storage: {db_meta.get('storage_backend')} | Rows: {db_meta.get('row_counts')}"
        )

        bundle_meta = result.get('bundle')
        if bundle_meta:
            self.stdout.write(
                self.style.SUCCESS(
                    f"[Full Bundle] {bundle_meta['path']} "
                    f"({bundle_meta['size_bytes']} bytes | media_files={bundle_meta.get('media_files_count', 0)} | "
                    f"sha256={bundle_meta['sha256'][:16]}...)"
                )
            )
