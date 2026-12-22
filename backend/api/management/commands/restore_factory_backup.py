"""Verify and restore a Joneer ERP factory database dump or full `.tar.gz` bundle.

Usage::

    python manage.py restore_factory_backup --db-file /path/to/joneer_db_....dump --dry-run
    python manage.py restore_factory_backup --db-file /path/to/joneer_db_....dump --yes
    python manage.py restore_factory_backup --bundle-file /path/to/joneer_full_backup_....tar.gz --restore-media --yes

Safety Guarantees:
1. Always verifies file existence, SHA-256 sidecar checksum (when present), and archive readability first.
2. Automatically creates a mandatory `pre_restore_safety` snapshot under `BACKUP_ROOT/pre_restore_safety/`
   BEFORE modifying live database or media files (unless `--skip-pre-backup` is explicitly passed).
3. Non-destructive media restore: differing local files in `MEDIA_ROOT` are moved to
   `MEDIA_ROOT/_trash/pre_restore_<timestamp>/<rel>` instead of deleted.
"""

from django.core.management.base import BaseCommand, CommandError

from api.services_backup import restore_factory_backup


class Command(BaseCommand):
    help = (
        'يتحقق من سلامة نسخة احتياطية (قاعدة بيانات أو حزمة شاملة) ويسترجعها بأمان '
        'بعد إنشاء نسخة أمان تلقائية للبيانات الحالية دون حذف أي ملفات وسائط.'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--db-file',
            type=str,
            default=None,
            help='مسار ملف نسخة قاعدة البيانات (.dump أو .json.gz).',
        )
        parser.add_argument(
            '--bundle-file',
            type=str,
            default=None,
            help='مسار ملف الحزمة الشاملة (.tar.gz).',
        )
        parser.add_argument(
            '--restore-media',
            action='store_true',
            default=False,
            help='استرجاع مجلد الوسائط media/ من الحزمة الشاملة (مع أرشفة الملفات المختلفة في _trash/).',
        )
        parser.add_argument(
            '--dry-run',
            action='store_true',
            default=False,
            help='التحقق من السلامة والـ SHA-256 وقابلية القراءة فقط دون تعديل أي بيانات.',
        )
        parser.add_argument(
            '--yes',
            action='store_true',
            default=False,
            help='تأكيد صريح مطلوب لتنفيذ الاسترجاع الفعلي (غير مطلوب مع --dry-run).',
        )
        parser.add_argument(
            '--skip-pre-backup',
            action='store_true',
            default=False,
            help='تخطي نسخة الأمان التلقائية قبل الاسترجاع (لحالات الطوارئ على قاعدة بيانات فارغة فقط).',
        )

    def handle(self, *args, **options):
        db_file = options.get('db_file') or None
        bundle_file = options.get('bundle_file') or None
        restore_media = bool(options.get('restore_media'))
        dry_run = bool(options.get('dry_run'))
        confirmed = bool(options.get('yes'))
        skip_pre_backup = bool(options.get('skip_pre_backup'))

        if bool(db_file) == bool(bundle_file):
            raise CommandError('يجب تحديد أحد الخيارين فقط: --db-file أو --bundle-file.')

        if restore_media and not bundle_file:
            raise CommandError('خيار --restore-media يُستخدم فقط مع --bundle-file.')

        if not dry_run and not confirmed:
            raise CommandError(
                'الاسترجاع الفعلي يتطلب تمرير --yes للتأكيد الصريح '
                '(أو استخدم --dry-run للتحقق من سلامة الملف أولاً دون تعديل).'
            )

        try:
            result = restore_factory_backup(
                db_file=db_file,
                bundle_file=bundle_file,
                restore_media=restore_media,
                dry_run=dry_run,
                skip_pre_backup=skip_pre_backup,
            )
        except Exception as exc:
            raise CommandError(f'تعذر إتمام الاسترجاع: {exc}') from exc

        ver = result['verification']
        self.stdout.write(
            self.style.SUCCESS(
                f"[Verified] {ver['filename']} ({ver['format']} | {ver['size_bytes']} bytes | "
                f"sha256={ver['sha256'][:16]}... | sidecar_verified={ver['sidecar_verified']})"
            )
        )

        if dry_run:
            if ver.get('bundle_db_member'):
                self.stdout.write(
                    f"  Bundle DB: {ver['bundle_db_member']} | "
                    f"Media files: {ver.get('bundle_media_files_count', 0)}"
                )
            elif ver.get('json_records_count') is not None:
                self.stdout.write(f"  JSON records: {ver['json_records_count']}")
            elif ver.get('pg_toc_entries') is not None:
                self.stdout.write(f"  PostgreSQL TOC entries: {ver['pg_toc_entries']}")
            self.stdout.write(self.style.SUCCESS('DRY-RUN complete: لم يتم تعديل أي بيانات.'))
            return

        safety = result.get('safety_backup')
        if safety:
            self.stdout.write(
                self.style.WARNING(
                    f"[Pre-Restore Safety Snapshot] {safety['path']} (sha256={safety['sha256'][:16]}...)"
                )
            )

        db_res = result.get('db_result') or {}
        self.stdout.write(
            self.style.SUCCESS(
                f"[Database Restored] format={db_res.get('restored_format')} | "
                f"rows={db_res.get('row_counts_after')}"
            )
        )

        media_res = result.get('media_result')
        if media_res:
            self.stdout.write(
                self.style.SUCCESS(
                    f"[Media Restored] restored={media_res['restored_count']}, "
                    f"skipped_identical={media_res['skipped_identical_count']}, "
                    f"archived_to_trash={media_res['archived_to_trash_count']}"
                )
            )
            if media_res.get('trash_folder'):
                self.stdout.write(f"  Archived differing files folder: {media_res['trash_folder']}")
