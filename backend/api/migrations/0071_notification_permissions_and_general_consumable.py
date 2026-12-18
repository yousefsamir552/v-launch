# Generated manually for Joneer ERP — Granular Notification Permissions & General Consumable Accessories

from django.db import migrations, models


def backfill_role_notification_permissions(apps, schema_editor):
    from api.models_auth import (
        ALL_NOTIFICATION_PERMISSION_KEYS,
        derive_default_notifications_from_role_perms,
    )

    Role = apps.get_model('api', 'Role')
    key_set = set(ALL_NOTIFICATION_PERMISSION_KEYS)

    for role in Role.objects.all():
        current = role.notification_permissions
        if isinstance(current, dict) and any(k in key_set for k in current):
            continue
        perms = dict(role.permissions_json) if isinstance(role.permissions_json, dict) else {}
        # Fold legacy boolean columns as fallback if permissions_json was empty
        if not perms:
            perms = {
                'fabric_warehouse_view': bool(getattr(role, 'can_fabric_warehouse', False)),
                'accessories_warehouse_view': bool(getattr(role, 'can_accessories_warehouse', False)),
                'purchase_requests_view': bool(getattr(role, 'can_purchase_requests', False)),
                'printing_view': bool(getattr(role, 'can_printing', False)),
                'sewing_view': bool(getattr(role, 'can_sewing', False)),
                'assembly_packaging_view': bool(getattr(role, 'can_assembly_packaging', False)),
            }
        role.notification_permissions = derive_default_notifications_from_role_perms(perms)
        role.save(update_fields=['notification_permissions'])


class Migration(migrations.Migration):

    dependencies = [
        ('api', '0070_finishing_upgrade_and_daily_production'),
    ]

    operations = [
        migrations.AddField(
            model_name='role',
            name='notification_permissions',
            field=models.JSONField(blank=True, default=dict, verbose_name='صلاحيات الإشعارات'),
        ),
        migrations.AddField(
            model_name='userprofile',
            name='custom_notification_permissions',
            field=models.JSONField(blank=True, null=True, verbose_name='تخصيص الإشعارات للموظف'),
        ),
        migrations.AddField(
            model_name='accessory',
            name='is_general_consumable',
            field=models.BooleanField(
                default=False,
                verbose_name='صنف استهلاكي عام (لا يشترط ربطه بموديل عند الصرف)',
            ),
        ),
        migrations.RunPython(backfill_role_notification_permissions, migrations.RunPython.noop),
    ]
