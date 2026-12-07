"""Audit & migrate Base64 image blobs out of PostgreSQL into Cloudflare R2 and strip them from AuditLog.

Usage::

    python manage.py audit_and_migrate_base64_to_r2 --dry-run
    python manage.py audit_and_migrate_base64_to_r2 --apply
    python manage.py audit_and_migrate_base64_to_r2 --dry-run --clean-stock-placeholders
    python manage.py audit_and_migrate_base64_to_r2 --apply --clean-stock-placeholders

Safety:
- Defaults to ``--dry-run`` unless ``--apply`` is explicitly provided.
- Scans ModelItem, Accessory, ModelAccessory, FactoryBrand, HREmployee,
  UserProfile, Fabric, GlobalSettings, PurchaseRequest, ModelChatterNote,
  and AuditLog.
- Uploads real Base64 images to R2 at 100% original resolution + generates a
  fast sibling WebP thumbnail (420px), updates DB pointers in-place via bulk
  ``.update()``, and replaces any Base64 blobs in AuditLog JSON/text with
  ``"[image_omitted]"``.
"""

import json

from django.core.management.base import BaseCommand

from api import models
from api.audit_utils import IMAGE_OMITTED_TOKEN, strip_base64_images
from api.storage_r2 import (
    is_embedded_image,
    is_stock_placeholder_url,
    r2_is_configured,
    upload_embedded_image,
)

IMAGE_TARGETS = (
    ('ModelItem', 'image', 'models', 'صورة الموديل'),
    ('Accessory', 'image', 'accessories', 'صورة الإكسسوار'),
    ('ModelAccessory', 'image', 'model-accessories', 'صورة إكسسوار الموديل'),
    ('FactoryBrand', 'logo_url', 'factories', 'شعار المصنع/البراند'),
    ('HREmployee', 'photo', 'hr', 'صورة الموظف'),
    ('UserProfile', 'avatar', 'avatars', 'الصورة الشخصية للمستخدم'),
    ('Fabric', 'image', 'fabrics', 'صورة الخامة'),
    ('GlobalSettings', 'logo', 'settings', 'شعار الموقع'),
    ('PurchaseRequest', 'image', 'purchase-requests', 'صورة طلب الشراء'),
    ('ModelChatterNote', 'attachment_url', 'models', 'مرفق ملاحظة الموديل'),
)


def human_size(num_bytes: int) -> str:
    size = float(num_bytes)
    for unit in ('B', 'KB', 'MB', 'GB'):
        if size < 1024 or unit == 'GB':
            return f'{size:.1f} {unit}'
        size /= 1024.0
    return f'{size:.1f} GB'


def _audit_entry_has_base64(log_obj) -> bool:
    details = log_obj.details or ''
    if is_embedded_image(details) or ('data:image/' in details.lower() and ';base64,' in details.lower()):
        return True
    changes = log_obj.changes
    if changes:
        try:
            serialized = json.dumps(changes, ensure_ascii=False, default=str)
        except Exception:
            serialized = str(changes)
        if 'data:image/' in serialized.lower() and ';base64,' in serialized.lower():
            return True
        if strip_base64_images(changes) != changes:
            return True
    return False


class Command(BaseCommand):
    help = (
        'يفحص قاعدة البيانات وسجل التدقيق بحثاً عن صور Base64، يرفع الصور الحقيقية '
        'إلى Cloudflare R2 (الأصل 100% + مصغّرة سريعة)، وينظّف AuditLog.'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='وضع الفحص فقط بدون أي تعديل أو رفع (الوضع الافتراضي عند عدم تمرير --apply).',
        )
        parser.add_argument(
            '--apply',
            action='store_true',
            help='تنفيذ الرفع الفعلي إلى R2 وتنظيف قاعدة البيانات و AuditLog.',
        )
        parser.add_argument(
            '--batch-size',
            type=int,
            default=100,
            help='حجم دفعة القراءة من قاعدة البيانات (افتراضي 100).',
        )
        parser.add_argument(
            '--clean-stock-placeholders',
            action='store_true',
            help='تنظيف روابط الصور الافتراضية القديمة (Unsplash) المخزنة في قاعدة البيانات.',
        )

    def handle(self, *args, **options):
        apply_changes = bool(options.get('apply')) and not bool(options.get('dry_run'))
        batch_size = max(1, int(options.get('batch_size') or 100))
        clean_placeholders = bool(options.get('clean_stock_placeholders'))
        mode_label = 'APPLY' if apply_changes else 'DRY-RUN'

        self.stdout.write(f'=== Base64 & Media Audit [{mode_label}] ===')

        total_base64_fields = 0
        total_base64_bytes = 0
        total_migrated = 0
        total_failed = 0
        total_stock_placeholders = 0
        total_placeholders_cleaned = 0

        for model_name, field_name, folder, label in IMAGE_TARGETS:
            model_cls = getattr(models, model_name, None)
            if model_cls is None:
                continue

            qs = (
                model_cls.objects
                .exclude(**{f'{field_name}__isnull': True})
                .exclude(**{field_name: ''})
                .only('pk', field_name)
            )

            found = 0
            found_bytes = 0
            migrated = 0
            failed = 0
            stock_found = 0

            for obj in qs.iterator(chunk_size=batch_size):
                val = getattr(obj, field_name, '') or ''
                if is_stock_placeholder_url(val):
                    stock_found += 1
                    total_stock_placeholders += 1
                    if apply_changes and clean_placeholders:
                        model_cls.objects.filter(pk=obj.pk).update(**{field_name: ''})
                        total_placeholders_cleaned += 1
                    continue

                if not is_embedded_image(val):
                    continue

                found += 1
                found_bytes += len(val)
                total_base64_fields += 1
                total_base64_bytes += len(val)

                if not apply_changes:
                    continue

                if not r2_is_configured():
                    failed += 1
                    total_failed += 1
                    continue

                try:
                    uploaded = upload_embedded_image(val, folder=folder)
                    model_cls.objects.filter(pk=obj.pk).update(**{field_name: uploaded['url']})
                    migrated += 1
                    total_migrated += 1
                except Exception as exc:  # noqa: BLE001
                    failed += 1
                    total_failed += 1
                    self.stderr.write(self.style.WARNING(
                        f'[{model_name}.{field_name}] #{obj.pk} ({label}): {exc}'
                    ))

            self.stdout.write(
                f'  - {model_name}.{field_name}: {found} Base64 ({human_size(found_bytes)})'
                + (f' | {stock_found} legacy stock URLs' if stock_found else '')
                + (f' | migrated={migrated}, failed={failed}' if apply_changes else '')
            )

        # Scan AuditLog for Base64 bloat
        audit_found = 0
        audit_bytes_saved = 0
        audit_cleaned = 0

        audit_qs = models.AuditLog.objects.only('pk', 'details', 'changes')
        for entry in audit_qs.iterator(chunk_size=batch_size):
            if not _audit_entry_has_base64(entry):
                continue
            audit_found += 1
            old_details = entry.details or ''
            old_changes = entry.changes
            new_details = strip_base64_images(old_details)
            new_changes = strip_base64_images(old_changes) if old_changes else old_changes

            before_len = len(old_details) + len(json.dumps(old_changes, ensure_ascii=False, default=str))
            after_len = len(new_details) + len(json.dumps(new_changes, ensure_ascii=False, default=str))
            audit_bytes_saved += max(0, before_len - after_len)

            if apply_changes:
                models.AuditLog.objects.filter(pk=entry.pk).update(
                    details=new_details,
                    changes=new_changes,
                )
                audit_cleaned += 1

        self.stdout.write(
            f'  - AuditLog (details/changes): {audit_found} entries with Base64 '
            f'(reclaimable ~{human_size(audit_bytes_saved)})'
            + (f' | cleaned={audit_cleaned}' if apply_changes else '')
        )

        if apply_changes and total_base64_fields > 0 and not r2_is_configured():
            self.stderr.write(self.style.ERROR(
                'R2 غير مهيأ: لم يتم رفع صور النماذج. اضبط متغيرات R2 ثم أعد التشغيل بـ --apply.'
            ))

        self.stdout.write(self.style.SUCCESS(
            f'Summary [{mode_label}]: model_base64={total_base64_fields} ({human_size(total_base64_bytes)}), '
            f'audit_base64={audit_found} (~{human_size(audit_bytes_saved)}), '
            f'stock_placeholders={total_stock_placeholders}, '
            f'migrated={total_migrated}, audit_cleaned={audit_cleaned}, '
            f'placeholders_cleaned={total_placeholders_cleaned}, failed={total_failed}, '
            f'token={IMAGE_OMITTED_TOKEN}'
        ))
