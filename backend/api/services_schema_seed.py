import logging
import math
import os
from datetime import date, timedelta

logger = logging.getLogger(__name__)
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from django.utils.dateparse import parse_date
from .models import (
    SystemSetting, GlobalSettings, Role, UserProfile, SizeDef, Supplier, Workshop,
    Fabric, FabricColor, FabricTransaction,
    AccessoryType, Accessory, AccessoryTransaction,
    ModelItem, ModelRequirement, ModelAccessory, ModelTimeline,
    CuttingRecord, QCRecord, PrintDispatch,
    SewingDispatch, AppNotification, InternalMessage, AuditLog,
    COMPOSITION_TO_PARTS, DEFAULT_GARMENT_COMPOSITION,
    PackagingRequirement, FinishingRecord, FinishingDailyProductionEntry, AssemblyStageRecord,
    AssemblyDailyProductionEntry,
    PackagingMaterialRule, PackagingMaterialSizeRule, PackagingMaterialTransaction,
    PACKAGING_MATERIAL_LABELS, PACKAGING_MATERIAL_EMOJI,
    PACKAGING_STEP_ORDER, PACKAGING_STEP_LABELS, ASSEMBLY_STAGE_LABELS,
    PART_STAGE_ORDER, PART_STAGE_LABELS, PART_STAGE_TO_STATUS,
)
from .serializers import resolve_by_id


# ---------------------------------------------------------------------------
# Garment part helpers (تيشرت / بنطلون / جاكيت / قطعة واحدة)
# 'shirt' is the canonical key for تيشرت (legacy code already uses it).
# ---------------------------------------------------------------------------
PART_ORDER = ['shirt', 'pants', 'jacket', 'single']
PART_LABELS = {
    'shirt': 'تيشرت',
    'pants': 'بنطلون',
    'jacket': 'جاكيت',
    'single': 'قطعة واحدة',
}
PART_ALIASES = {
    'tshirt': 'shirt', 't-shirt': 'shirt', 'tee': 'shirt', 'shirt': 'shirt',
    'قميص': 'shirt', 'تيشرت': 'shirt', 'تيشيرت': 'shirt', 'تي شيرت': 'shirt',
    'pants': 'pants', 'pant': 'pants', 'trouser': 'pants', 'trousers': 'pants',
    'بنطلون': 'pants', 'بنطال': 'pants',
    'jacket': 'jacket', 'جاكيت': 'jacket', 'معطف': 'jacket',
    'single': 'single', 'كامل': 'single', 'قطعة واحدة': 'single', 'قطعه واحده': 'single',
}
REAL_PARTS = ('shirt', 'pants', 'jacket')
QC_STAGE_RANK = {'before_print': 1, 'after_print': 2, 'after_sewing': 3}

# المراحل التي تُعتبر "بعد المكن": عندها يُعتمد عدد الفحص النهائي (QC after sewing)
# في حساب الأطقم التامة بدلاً من عدد القص فقط.
FINISHED_PART_STAGES = (
    'qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dest', 'completed',
)
FINISHED_STATUSES = {
    'العد بعد المكن',
    'في التشطيب',
    'في المكواة',
    'في التعبئة والتغليف',
    'جاهز للدَست',
    'مخزن الإنتاج التام',
    'مكتمل الإنتاج',
}



from .services_pipeline import *
from .services_pipeline import _stage_index, _model_reached_finished_stage

_SCHEMA_ENSURED = False


def ensure_schema_columns():
    """
    Self-healing schema check: ensures newly added columns and tables for Cutting Spreads
    exist in the database even if a migration file was not uploaded or not yet applied on Render.

    Runs at most once per worker process (see ``_SCHEMA_ENSURED``) instead of on every
    request, which was a significant per-request overhead.
    """
    global _SCHEMA_ENSURED
    if _SCHEMA_ENSURED:
        return
    from django.db import connection
    try:
        with connection.cursor() as cursor:
            table_names = connection.introspection.table_names(cursor)
            if 'api_modelitem' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_modelitem')]
                if 'spreader_name' not in cols:
                    cursor.execute('ALTER TABLE api_modelitem ADD COLUMN spreader_name varchar(150) NULL;')
                if 'garment_parts' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute("ALTER TABLE api_modelitem ADD COLUMN garment_parts jsonb NOT NULL DEFAULT '[]'::jsonb;")
                    else:
                        cursor.execute("ALTER TABLE api_modelitem ADD COLUMN garment_parts text NOT NULL DEFAULT '[]';")
                if 'garment_composition' not in cols:
                    cursor.execute("ALTER TABLE api_modelitem ADD COLUMN garment_composition varchar(30) NOT NULL DEFAULT 'two_pieces';")
                for part_col in ('cut_shirt_pieces', 'cut_pants_pieces', 'cut_jacket_pieces',
                                 'qc_shirt_pieces', 'qc_pants_pieces', 'qc_jacket_pieces'):
                    if part_col not in cols:
                        cursor.execute(f'ALTER TABLE api_modelitem ADD COLUMN {part_col} integer NOT NULL DEFAULT 0;')
                # ملاحظات تشغيل القطعة الثالثة (الجاكيت) — ترقية آمنة لقواعد البيانات القائمة.
                if 'notes_jacket' not in cols:
                    cursor.execute("ALTER TABLE api_modelitem ADD COLUMN notes_jacket text NOT NULL DEFAULT '';")
                # نظام خط سير الموديل الديناميكي — الموديلات القائمة تبقى على 'legacy' دون أي تأثير.
                if 'routing_mode' not in cols:
                    cursor.execute("ALTER TABLE api_modelitem ADD COLUMN routing_mode varchar(20) NOT NULL DEFAULT 'legacy';")
                # Manual Accessories Readiness Confirmation & Sewing Entry Soft-Gate (0066)
                dt_col_type = 'timestamp with time zone' if connection.vendor == 'postgresql' else 'datetime'
                if 'accessories_ready_for_sewing' not in cols:
                    cursor.execute('ALTER TABLE api_modelitem ADD COLUMN accessories_ready_for_sewing boolean NOT NULL DEFAULT false;')
                if 'accessories_ready_confirmed_by' not in cols:
                    cursor.execute("ALTER TABLE api_modelitem ADD COLUMN accessories_ready_confirmed_by varchar(150) NOT NULL DEFAULT '';")
                if 'accessories_ready_confirmed_at' not in cols:
                    cursor.execute(f'ALTER TABLE api_modelitem ADD COLUMN accessories_ready_confirmed_at {dt_col_type} NULL;')
                if 'entered_sewing_without_accessories_confirmation' not in cols:
                    cursor.execute('ALTER TABLE api_modelitem ADD COLUMN entered_sewing_without_accessories_confirmation boolean NOT NULL DEFAULT false;')
                if 'sewing_accessories_override_by' not in cols:
                    cursor.execute("ALTER TABLE api_modelitem ADD COLUMN sewing_accessories_override_by varchar(150) NOT NULL DEFAULT '';")
                if 'sewing_accessories_override_at' not in cols:
                    cursor.execute(f'ALTER TABLE api_modelitem ADD COLUMN sewing_accessories_override_at {dt_col_type} NULL;')
                if 'sewing_accessories_override_reason' not in cols:
                    cursor.execute("ALTER TABLE api_modelitem ADD COLUMN sewing_accessories_override_reason text NOT NULL DEFAULT '';")

            if 'api_cuttingrecord' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_cuttingrecord')]
                if 'spread_number' not in cols:
                    cursor.execute('ALTER TABLE api_cuttingrecord ADD COLUMN spread_number integer NOT NULL DEFAULT 1;')
                if 'spreader_name' not in cols:
                    cursor.execute("ALTER TABLE api_cuttingrecord ADD COLUMN spreader_name varchar(150) NOT NULL DEFAULT '';")
                if 'pieces_per_layer' not in cols:
                    cursor.execute('ALTER TABLE api_cuttingrecord ADD COLUMN pieces_per_layer integer NOT NULL DEFAULT 0;')
                if 'part_type' not in cols:
                    cursor.execute("ALTER TABLE api_cuttingrecord ADD COLUMN part_type varchar(20) NOT NULL DEFAULT 'shirt';")
                # فرشات "القصة / الجزء الفرعي" — ترقية آمنة لقواعد البيانات القائمة.
                if 'is_sub_cut' not in cols:
                    cursor.execute('ALTER TABLE api_cuttingrecord ADD COLUMN is_sub_cut boolean NOT NULL DEFAULT false;')
                if 'sub_cut_label' not in cols:
                    cursor.execute("ALTER TABLE api_cuttingrecord ADD COLUMN sub_cut_label varchar(150) NOT NULL DEFAULT '';")

            if 'api_qcrecord' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_qcrecord')]
                if 'part_type' not in cols:
                    cursor.execute("ALTER TABLE api_qcrecord ADD COLUMN part_type varchar(20) NOT NULL DEFAULT 'shirt';")

            # Photography sample quantities + dynamic packaging-material icon.
            if 'api_packagingrequirement' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_packagingrequirement')]
                if 'photography_sent_qty' not in cols:
                    cursor.execute('ALTER TABLE api_packagingrequirement ADD COLUMN photography_sent_qty integer NOT NULL DEFAULT 0;')
                if 'photography_received_qty' not in cols:
                    cursor.execute('ALTER TABLE api_packagingrequirement ADD COLUMN photography_received_qty integer NOT NULL DEFAULT 0;')

            if 'api_packagingmaterialrule' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_packagingmaterialrule')]
                if 'icon' not in cols:
                    cursor.execute("ALTER TABLE api_packagingmaterialrule ADD COLUMN icon varchar(20) NOT NULL DEFAULT '';")

            # ------------------------------------------------------------------
            # Independent per-department prices/costs (ترحيل ذاتي آمن للإنتاج).
            # ------------------------------------------------------------------
            if 'api_role' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_role')]
                # Rename the legacy printing-costs booleans to the canonical prices names.
                for legacy_col, new_col in (
                    ('can_view_printing_costs', 'can_view_printing_prices'),
                    ('can_edit_printing_costs', 'can_edit_printing_prices'),
                ):
                    if legacy_col in cols and new_col not in cols:
                        cursor.execute(f'ALTER TABLE api_role RENAME COLUMN {legacy_col} TO {new_col};')
                        cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_role')]
                for price_col in (
                    'can_view_printing_prices', 'can_edit_printing_prices',
                    'can_view_sewing_prices', 'can_edit_sewing_prices',
                    'can_view_assembly_prices', 'can_edit_assembly_prices',
                    'can_purchase_requests',
                    'accessory_cycle_count',
                    'tasks_require_approval',
                ):
                    if price_col not in cols:
                        cursor.execute(f'ALTER TABLE api_role ADD COLUMN {price_col} boolean NOT NULL DEFAULT false;')

            for partial_receipt_table in ('api_sewingdispatch', 'api_printdispatch'):
                if partial_receipt_table not in table_names:
                    continue
                cols = [col.name for col in connection.introspection.get_table_description(cursor, partial_receipt_table)]
                if 'received_pieces' not in cols:
                    cursor.execute(
                        f'ALTER TABLE {partial_receipt_table} ADD COLUMN received_pieces integer NOT NULL DEFAULT 0;'
                    )
                if 'receive_history' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute(
                            f"ALTER TABLE {partial_receipt_table} ADD COLUMN receive_history jsonb NOT NULL DEFAULT '[]'::jsonb;"
                        )
                    else:
                        cursor.execute(
                            f"ALTER TABLE {partial_receipt_table} ADD COLUMN receive_history text NOT NULL DEFAULT '[]';"
                        )

            for cost_table in ('api_sewingdispatch', 'api_finishingrecord', 'api_assemblystagerecord'):
                if cost_table not in table_names:
                    continue
                cols = [col.name for col in connection.introspection.get_table_description(cursor, cost_table)]
                if 'cost_per_piece' not in cols:
                    cursor.execute(f'ALTER TABLE {cost_table} ADD COLUMN cost_per_piece numeric(12,2) NOT NULL DEFAULT 0;')
                if 'total_cost' not in cols:
                    cursor.execute(f'ALTER TABLE {cost_table} ADD COLUMN total_cost numeric(14,2) NOT NULL DEFAULT 0;')

            for price_table in ('api_packagingmaterialsizerule', 'api_packagingmaterialtransaction'):
                if price_table not in table_names:
                    continue
                cols = [col.name for col in connection.introspection.get_table_description(cursor, price_table)]
                if 'price_per_unit' not in cols:
                    cursor.execute(f'ALTER TABLE {price_table} ADD COLUMN price_per_unit numeric(12,2) NOT NULL DEFAULT 0;')

            # ------------------------------------------------------------------
            # Historical unit-price snapshots + optional supplier/workshop links
            # (foundation for the future accounting section / قسم الحسابات).
            # ------------------------------------------------------------------
            for snapshot_table in (
                'api_fabrictransaction', 'api_accessorytransaction',
                'api_modelrequirement', 'api_modelaccessory',
            ):
                if snapshot_table not in table_names:
                    continue
                cols = [col.name for col in connection.introspection.get_table_description(cursor, snapshot_table)]
                if 'unit_price_snapshot' not in cols:
                    cursor.execute(
                        f'ALTER TABLE {snapshot_table} ADD COLUMN unit_price_snapshot numeric(12,2) NOT NULL DEFAULT 0;'
                    )

            # معرف المورد FK اختياري على حركات المخزن (الموردون موجودون مسبقاً في api_supplier).
            fk_id_type = 'bigint' if connection.vendor == 'postgresql' else 'integer'
            if 'api_supplier' in table_names:
                for supplier_table in ('api_fabrictransaction', 'api_accessorytransaction'):
                    if supplier_table not in table_names:
                        continue
                    cols = [col.name for col in connection.introspection.get_table_description(cursor, supplier_table)]
                    if 'supplier_id' not in cols:
                        cursor.execute(
                            f'ALTER TABLE {supplier_table} ADD COLUMN supplier_id {fk_id_type} NULL '
                            'REFERENCES api_supplier(id) ON DELETE SET NULL;'
                        )

            # معرف الورشة FK اختياري على إرساليات المطابع/المكن وسجلات التشطيب والأسمبلي.
            if 'api_workshop' in table_names:
                for workshop_table in (
                    'api_printdispatch', 'api_sewingdispatch',
                    'api_finishingrecord', 'api_assemblystagerecord',
                ):
                    if workshop_table not in table_names:
                        continue
                    cols = [col.name for col in connection.introspection.get_table_description(cursor, workshop_table)]
                    if 'workshop_id' not in cols:
                        cursor.execute(
                            f'ALTER TABLE {workshop_table} ADD COLUMN workshop_id {fk_id_type} NULL '
                            'REFERENCES api_workshop(id) ON DELETE SET NULL;'
                        )


            # ------------------------------------------------------------------
            # دورة صرف الإكسسوار: حقول تتبع الصرف الفعلي من مخزن الإكسسوارات
            # (ترحيل ذاتي آمن لقواعد البيانات القائمة على Render).
            # ------------------------------------------------------------------
            if 'api_modelaccessory' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_modelaccessory')]
                if 'is_issued' not in cols:
                    cursor.execute('ALTER TABLE api_modelaccessory ADD COLUMN is_issued boolean NOT NULL DEFAULT false;')
                if 'issued_quantity' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute('ALTER TABLE api_modelaccessory ADD COLUMN issued_quantity double precision NOT NULL DEFAULT 0.0;')
                    else:
                        cursor.execute('ALTER TABLE api_modelaccessory ADD COLUMN issued_quantity real NOT NULL DEFAULT 0.0;')
                if 'issued_to' not in cols:
                    cursor.execute("ALTER TABLE api_modelaccessory ADD COLUMN issued_to varchar(150) NOT NULL DEFAULT '';")
                if 'issued_at' not in cols:
                    cursor.execute("ALTER TABLE api_modelaccessory ADD COLUMN issued_at varchar(100) NOT NULL DEFAULT '';")
                if 'issued_by' not in cols:
                    cursor.execute("ALTER TABLE api_modelaccessory ADD COLUMN issued_by varchar(150) NOT NULL DEFAULT '';")
                if 'source_group_id' not in cols:
                    cursor.execute("ALTER TABLE api_modelaccessory ADD COLUMN source_group_id varchar(120) NOT NULL DEFAULT '';")
                if 'source_group_name' not in cols:
                    cursor.execute("ALTER TABLE api_modelaccessory ADD COLUMN source_group_name varchar(200) NOT NULL DEFAULT '';")
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_modelaccessory_source_group_id_idx '
                    'ON api_modelaccessory (source_group_id);'
                )

            if 'api_appnotification' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_appnotification')]
                if 'is_dismissed' not in cols:
                    cursor.execute('ALTER TABLE api_appnotification ADD COLUMN is_dismissed boolean NOT NULL DEFAULT false;')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_appnotification_is_dismissed_idx '
                    'ON api_appnotification (is_dismissed);'
                )


            if 'api_cuttingspreadlayer' not in table_names:
                if connection.vendor == 'postgresql':
                    cursor.execute('''
                        CREATE TABLE IF NOT EXISTS api_cuttingspreadlayer (
                            id bigserial PRIMARY KEY,
                            client_id varchar(100) NULL,
                            color_name varchar(150) NOT NULL,
                            layers_count integer NOT NULL DEFAULT 0,
                            layer_weight double precision NOT NULL DEFAULT 0.0,
                            pieces_count integer NOT NULL DEFAULT 0,
                            shade_degree varchar(100) NOT NULL DEFAULT '',
                            notes text NOT NULL DEFAULT '',
                            spread_id bigint NOT NULL REFERENCES api_cuttingrecord(id) ON DELETE CASCADE
                        );
                    ''')
                else:
                    cursor.execute('''
                        CREATE TABLE IF NOT EXISTS api_cuttingspreadlayer (
                            id integer PRIMARY KEY AUTOINCREMENT,
                            client_id varchar(100) NULL,
                            color_name varchar(150) NOT NULL,
                            layers_count integer NOT NULL DEFAULT 0,
                            layer_weight real NOT NULL DEFAULT 0.0,
                            pieces_count integer NOT NULL DEFAULT 0,
                            shade_degree varchar(100) NOT NULL DEFAULT '',
                            notes text NOT NULL DEFAULT '',
                            spread_id bigint NOT NULL REFERENCES api_cuttingrecord(id) ON DELETE CASCADE
                        );
                    ''')

            # Strict hierarchical ranks: self-heal the rank_level columns.
            for rank_table in ('api_role', 'api_userprofile', 'api_hremployee'):
                if rank_table not in table_names:
                    continue
                cols = [col.name for col in connection.introspection.get_table_description(cursor, rank_table)]
                if 'rank_level' not in cols:
                    cursor.execute(
                        f'ALTER TABLE {rank_table} ADD COLUMN rank_level integer NOT NULL DEFAULT 3;'
                    )
                    if rank_table == 'api_userprofile':
                        cursor.execute(
                            "UPDATE api_userprofile SET rank_level = 0 "
                            "WHERE is_sudo = true OR LOWER(username) = 'sudo';"
                        )

            # الصورة الشخصية وتفضيلات الواجهة والتنقل لحسابات المستخدمين — ترقية ذاتية آمنة لقواعد البيانات القائمة.
            if 'api_userprofile' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_userprofile')]
                if 'avatar' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute("ALTER TABLE api_userprofile ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT '';")
                    else:
                        cursor.execute("ALTER TABLE api_userprofile ADD COLUMN avatar TEXT DEFAULT '';")
                if 'ui_preferences' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute(
                            "ALTER TABLE api_userprofile ADD COLUMN IF NOT EXISTS ui_preferences JSONB NOT NULL DEFAULT '{}'::jsonb;"
                        )
                    else:
                        cursor.execute(
                            "ALTER TABLE api_userprofile ADD COLUMN ui_preferences TEXT NOT NULL DEFAULT '{}';"
                        )

            # حقول الموارد البشرية الجديدة: تاريخ التعيين والترك، قرار الغياب الثلاثي، والخصم اليدوي،
            # والوردية المخصصة، ورصيد السماح، وتقسيط السلف، والمكافآت الفورية والدورية.
            if 'api_hremployee' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_hremployee')]
                if 'hire_date' not in cols:
                    cursor.execute('ALTER TABLE api_hremployee ADD COLUMN hire_date date NULL;')
                if 'termination_date' not in cols:
                    cursor.execute('ALTER TABLE api_hremployee ADD COLUMN termination_date date NULL;')
                if 'shift_start_time' not in cols:
                    cursor.execute('ALTER TABLE api_hremployee ADD COLUMN shift_start_time time NULL;')
                if 'shift_end_time' not in cols:
                    cursor.execute('ALTER TABLE api_hremployee ADD COLUMN shift_end_time time NULL;')
                if 'late_grace_minutes' not in cols:
                    cursor.execute('ALTER TABLE api_hremployee ADD COLUMN late_grace_minutes integer NULL;')
                if 'late_grace_period_months' not in cols:
                    cursor.execute('ALTER TABLE api_hremployee ADD COLUMN late_grace_period_months integer NULL;')
                if 'skip_incomplete_review' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hremployee ADD COLUMN skip_incomplete_review boolean NOT NULL DEFAULT false;'
                    )
                if connection.vendor == 'postgresql':
                    try:
                        cursor.execute('ALTER TABLE api_hremployee ALTER COLUMN job_id DROP NOT NULL;')
                    except Exception:
                        pass
                    try:
                        cursor.execute('ALTER TABLE api_hremployee ALTER COLUMN employee_code DROP NOT NULL;')
                    except Exception:
                        pass

            if 'api_hrattendancesettings' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_hrattendancesettings')]
                for dec_col, default_v in (
                    ('weekly_off_partial_hour_multiplier', '1.00'),
                    ('overtime_regular_multiplier', '1.00'),
                    ('overtime_night_multiplier', '1.00'),
                    ('overtime_holiday_multiplier', '2.00'),
                ):
                    if dec_col not in cols:
                        cursor.execute(
                            f'ALTER TABLE api_hrattendancesettings ADD COLUMN {dec_col} numeric(5,2) NOT NULL DEFAULT {default_v};'
                        )
                if 'monthly_late_grace_minutes' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hrattendancesettings ADD COLUMN monthly_late_grace_minutes integer NOT NULL DEFAULT 0;'
                    )
                if 'monthly_late_grace_period_months' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hrattendancesettings ADD COLUMN monthly_late_grace_period_months integer NOT NULL DEFAULT 1;'
                    )

            if 'api_hrattendancerecord' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_hrattendancerecord')]
                if 'absence_decision' not in cols:
                    cursor.execute(
                        "ALTER TABLE api_hrattendancerecord ADD COLUMN absence_decision varchar(20) NOT NULL DEFAULT '';"
                    )
                if 'manual_deduction' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hrattendancerecord ADD COLUMN manual_deduction boolean NOT NULL DEFAULT false;'
                    )
                if 'weekly_off_worked_hours' not in cols:
                    float_type = 'double precision' if connection.vendor == 'postgresql' else 'real'
                    cursor.execute(
                        f'ALTER TABLE api_hrattendancerecord ADD COLUMN weekly_off_worked_hours {float_type} NULL;'
                    )
                if 'weekly_off_hour_multiplier_override' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hrattendancerecord ADD COLUMN weekly_off_hour_multiplier_override numeric(5,2) NULL;'
                    )

            if 'api_hrloan' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_hrloan')]
                if 'loan_kind' not in cols:
                    cursor.execute(
                        "ALTER TABLE api_hrloan ADD COLUMN loan_kind varchar(20) NOT NULL DEFAULT 'standard';"
                    )
                if 'parent_loan_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_hrloan ADD COLUMN parent_loan_id {fk_id_type} NULL REFERENCES api_hrloan(id) ON DELETE CASCADE;'
                    )
                if 'total_amount' not in cols:
                    float_type = 'double precision' if connection.vendor == 'postgresql' else 'real'
                    cursor.execute(
                        f'ALTER TABLE api_hrloan ADD COLUMN total_amount {float_type} NULL;'
                    )
                if 'installments_count' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hrloan ADD COLUMN installments_count integer NOT NULL DEFAULT 1;'
                    )
                if 'installment_number' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_hrloan ADD COLUMN installment_number integer NOT NULL DEFAULT 1;'
                    )
                if 'source_month' not in cols:
                    cursor.execute(
                        "ALTER TABLE api_hrloan ADD COLUMN source_month varchar(7) NOT NULL DEFAULT '';"
                    )

            # المرحلة 1: المصانع/البراندات، تصنيع الدست، ومخزن الإنتاج التام
            is_pg = connection.vendor == 'postgresql'
            pk_def = 'bigserial PRIMARY KEY' if is_pg else 'integer PRIMARY KEY AUTOINCREMENT'
            fk_type = 'bigint' if is_pg else 'integer'
            dt_type = 'timestamp with time zone' if is_pg else 'datetime'
            bool_true = 'true' if is_pg else '1'
            bool_false = 'false' if is_pg else '0'

            if 'api_factorybrand' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_factorybrand (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        name varchar(150) NOT NULL UNIQUE,
                        logo_url text NOT NULL DEFAULT '',
                        is_active boolean NOT NULL DEFAULT {bool_true},
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_factorybrand')

            if 'api_modelitem' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_modelitem')]
                if 'factory_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_modelitem ADD COLUMN factory_id {fk_type} NULL REFERENCES api_factorybrand(id) ON DELETE SET NULL;'
                    )

            if 'api_dozenproductionrun' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_dozenproductionrun (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        model_id {fk_type} NOT NULL UNIQUE REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        started_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        started_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        actual_pieces integer NOT NULL DEFAULT 0,
                        is_temporarily_shelved boolean NOT NULL DEFAULT {bool_false},
                        shelved_at {dt_type} NULL,
                        shelved_note text NOT NULL DEFAULT '',
                        completed_at {dt_type} NULL,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_dozenproductionrun')

            if 'api_dozenproductionlog' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_dozenproductionlog (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        run_id {fk_type} NOT NULL REFERENCES api_dozenproductionrun(id) ON DELETE CASCADE,
                        dozens_count integer NOT NULL DEFAULT 0,
                        extra_pieces integer NOT NULL DEFAULT 0,
                        total_pieces integer NOT NULL DEFAULT 0,
                        recorded_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        recorded_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        notes text NOT NULL DEFAULT ''
                    );
                ''')
                table_names.append('api_dozenproductionlog')

            if 'api_finishedgoodsstock' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_finishedgoodsstock (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        model_id {fk_type} NOT NULL UNIQUE REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        description varchar(255) NOT NULL DEFAULT '',
                        total_received_pieces integer NOT NULL DEFAULT 0,
                        total_sold_pieces integer NOT NULL DEFAULT 0,
                        unit_price numeric(12,2) NOT NULL DEFAULT 0.00,
                        farsha_number varchar(50) NOT NULL DEFAULT '',
                        farsha_assigned_at {dt_type} NULL,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_finishedgoodsstock')

            # المرحلة 2: قسم الحسابات (العملاء + الفواتير + بنود الفواتير)
            if 'api_customer' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_customer (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        name varchar(255) NOT NULL,
                        discount_percentage numeric(5,2) NOT NULL DEFAULT 0.00,
                        phone varchar(50) NOT NULL DEFAULT '',
                        address text NOT NULL DEFAULT '',
                        is_active boolean NOT NULL DEFAULT {bool_true},
                        created_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_customer')

            if 'api_invoice' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_invoice (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        invoice_number integer NOT NULL UNIQUE,
                        customer_id {fk_type} NOT NULL REFERENCES api_customer(id) ON DELETE RESTRICT,
                        factory_id {fk_type} NULL REFERENCES api_factorybrand(id) ON DELETE SET NULL,
                        invoice_date date NOT NULL,
                        subtotal numeric(14,2) NOT NULL DEFAULT 0.00,
                        discount_percentage numeric(5,2) NOT NULL DEFAULT 0.00,
                        discount_amount numeric(14,2) NOT NULL DEFAULT 0.00,
                        total_amount numeric(14,2) NOT NULL DEFAULT 0.00,
                        total_items_count integer NOT NULL DEFAULT 0,
                        total_pieces_count integer NOT NULL DEFAULT 0,
                        status varchar(20) NOT NULL DEFAULT 'active',
                        cancelled_at {dt_type} NULL,
                        cancelled_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        cancel_reason text NOT NULL DEFAULT '',
                        notes text NOT NULL DEFAULT '',
                        created_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_invoice')

            if 'api_invoiceitem' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_invoiceitem (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        invoice_id {fk_type} NOT NULL REFERENCES api_invoice(id) ON DELETE CASCADE,
                        line_number integer NOT NULL DEFAULT 1,
                        model_item_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE RESTRICT,
                        model_code varchar(100) NOT NULL,
                        description varchar(255) NOT NULL DEFAULT '',
                        quantity_pieces integer NOT NULL DEFAULT 1,
                        unit_price numeric(12,2) NOT NULL DEFAULT 0.00,
                        line_total numeric(14,2) NOT NULL DEFAULT 0.00
                    );
                ''')
                table_names.append('api_invoiceitem')

            # المرحلة 3 (تطوير قسم الحسابات): دفعات العملاء + فواتير مرتجع المبيعات
            if 'api_customerpayment' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_customerpayment (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        payment_number integer NOT NULL UNIQUE,
                        customer_id {fk_type} NOT NULL REFERENCES api_customer(id) ON DELETE RESTRICT,
                        payment_date date NOT NULL,
                        amount numeric(14,2) NOT NULL DEFAULT 0.00,
                        payment_method varchar(30) NOT NULL DEFAULT 'cash',
                        reference_number varchar(100) NOT NULL DEFAULT '',
                        cheque_due_date date NULL,
                        notes text NOT NULL DEFAULT '',
                        status varchar(20) NOT NULL DEFAULT 'active',
                        cancelled_at {dt_type} NULL,
                        cancelled_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        cancel_reason text NOT NULL DEFAULT '',
                        created_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_customerpayment')

            if 'api_salesreturninvoice' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_salesreturninvoice (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        return_number integer NOT NULL UNIQUE,
                        customer_id {fk_type} NOT NULL REFERENCES api_customer(id) ON DELETE RESTRICT,
                        factory_id {fk_type} NULL REFERENCES api_factorybrand(id) ON DELETE SET NULL,
                        return_date date NOT NULL,
                        subtotal numeric(14,2) NOT NULL DEFAULT 0.00,
                        discount_percentage numeric(5,2) NOT NULL DEFAULT 0.00,
                        discount_amount numeric(14,2) NOT NULL DEFAULT 0.00,
                        total_amount numeric(14,2) NOT NULL DEFAULT 0.00,
                        total_items_count integer NOT NULL DEFAULT 0,
                        total_pieces_count integer NOT NULL DEFAULT 0,
                        status varchar(20) NOT NULL DEFAULT 'active',
                        reason text NOT NULL DEFAULT '',
                        notes text NOT NULL DEFAULT '',
                        cancelled_at {dt_type} NULL,
                        cancelled_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        cancel_reason text NOT NULL DEFAULT '',
                        created_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_salesreturninvoice')

            if 'api_salesreturnitem' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_salesreturnitem (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        sales_return_id {fk_type} NOT NULL REFERENCES api_salesreturninvoice(id) ON DELETE CASCADE,
                        line_number integer NOT NULL DEFAULT 1,
                        model_item_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE RESTRICT,
                        model_code varchar(100) NOT NULL,
                        description varchar(255) NOT NULL DEFAULT '',
                        quantity_pieces integer NOT NULL DEFAULT 1,
                        unit_price numeric(12,2) NOT NULL DEFAULT 0.00,
                        line_total numeric(14,2) NOT NULL DEFAULT 0.00
                    );
                ''')
                table_names.append('api_salesreturnitem')

            # لوحة المتابعة الصباحية للإدارة: جدول حالات التنبيهات (تجاهل / تذكير / استكمال)
            if 'api_dashboardalertstate' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_dashboardalertstate (
                        id {pk_def},
                        alert_key varchar(180) NOT NULL UNIQUE,
                        category varchar(40) NOT NULL DEFAULT 'shortage',
                        status varchar(20) NOT NULL DEFAULT 'active',
                        snooze_until {dt_type} NULL,
                        action_note text NOT NULL DEFAULT '',
                        updated_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        updated_by_name varchar(150) NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_dashboardalertstate')

            json_col_type = 'jsonb' if is_pg else 'text'
            json_list_default = "'[]'::jsonb" if is_pg else "'[]'"
            json_dict_default = "'{}'::jsonb" if is_pg else "'{}'"

            # نظام الرسائل والشات الداخلي المتكامل للمصنع (جروبات + وسائط + رنة + حضور حي)
            if 'api_chatconversation' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatconversation (
                        id {pk_def},
                        conversation_type varchar(16) NOT NULL DEFAULT 'direct',
                        title varchar(150) NOT NULL DEFAULT '',
                        direct_key varchar(180) NULL UNIQUE,
                        created_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        created_by_key varchar(120) NOT NULL DEFAULT '',
                        created_by_name varchar(150) NOT NULL DEFAULT '',
                        auto_alert_topics {json_col_type} NOT NULL DEFAULT {json_list_default},
                        last_message_at {dt_type} NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_chatconversation')
            else:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_chatconversation')]
                if 'auto_alert_topics' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_chatconversation ADD COLUMN auto_alert_topics {json_col_type} NOT NULL DEFAULT {json_list_default};'
                    )

            if 'api_chatmembership' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatmembership (
                        id {pk_def},
                        conversation_id {fk_type} NOT NULL REFERENCES api_chatconversation(id) ON DELETE CASCADE,
                        user_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE CASCADE,
                        user_key varchar(120) NOT NULL,
                        user_name varchar(150) NOT NULL DEFAULT '',
                        is_admin boolean NOT NULL DEFAULT {bool_false},
                        is_muted boolean NOT NULL DEFAULT {bool_false},
                        joined_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        last_read_at {dt_type} NULL,
                        UNIQUE (conversation_id, user_key)
                    );
                ''')
                table_names.append('api_chatmembership')
            else:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_chatmembership')]
                if 'is_muted' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_chatmembership ADD COLUMN is_muted boolean NOT NULL DEFAULT {bool_false};'
                    )

            if 'api_chatmessage' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatmessage (
                        id {pk_def},
                        conversation_id {fk_type} NOT NULL REFERENCES api_chatconversation(id) ON DELETE CASCADE,
                        sender_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        sender_key varchar(120) NOT NULL,
                        sender_name varchar(150) NOT NULL DEFAULT '',
                        message_type varchar(16) NOT NULL DEFAULT 'text',
                        content text NOT NULL DEFAULT '',
                        media_url text NOT NULL DEFAULT '',
                        media_storage_key varchar(255) NOT NULL DEFAULT '',
                        audio_duration_seconds integer NULL,
                        attached_model_id varchar(120) NOT NULL DEFAULT '',
                        attached_model_snapshot {json_col_type} NULL,
                        reply_to_id {fk_type} NULL REFERENCES api_chatmessage(id) ON DELETE SET NULL,
                        is_forwarded boolean NOT NULL DEFAULT {bool_false},
                        mentioned_user_keys {json_col_type} NOT NULL DEFAULT {json_list_default},
                        mentions_all boolean NOT NULL DEFAULT {bool_false},
                        is_pinned boolean NOT NULL DEFAULT {bool_false},
                        pinned_at {dt_type} NULL,
                        pinned_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        pinned_by_key varchar(120) NOT NULL DEFAULT '',
                        pinned_by_name varchar(150) NOT NULL DEFAULT '',
                        require_ack boolean NOT NULL DEFAULT {bool_false},
                        is_deleted boolean NOT NULL DEFAULT {bool_false},
                        deleted_at {dt_type} NULL,
                        deleted_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        deleted_by_key varchar(120) NOT NULL DEFAULT '',
                        deleted_by_name varchar(150) NOT NULL DEFAULT '',
                        purge_after {dt_type} NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_chatmessage')
            else:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_chatmessage')]
                if 'attached_model_id' not in cols:
                    cursor.execute("ALTER TABLE api_chatmessage ADD COLUMN attached_model_id varchar(120) NOT NULL DEFAULT '';")
                if 'attached_model_snapshot' not in cols:
                    cursor.execute(f'ALTER TABLE api_chatmessage ADD COLUMN attached_model_snapshot {json_col_type} NULL;')
                if 'reply_to_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_chatmessage ADD COLUMN reply_to_id {fk_type} NULL REFERENCES api_chatmessage(id) ON DELETE SET NULL;'
                    )
                if 'is_forwarded' not in cols:
                    cursor.execute(f'ALTER TABLE api_chatmessage ADD COLUMN is_forwarded boolean NOT NULL DEFAULT {bool_false};')
                if 'mentioned_user_keys' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_chatmessage ADD COLUMN mentioned_user_keys {json_col_type} NOT NULL DEFAULT {json_list_default};'
                    )
                if 'mentions_all' not in cols:
                    cursor.execute(f'ALTER TABLE api_chatmessage ADD COLUMN mentions_all boolean NOT NULL DEFAULT {bool_false};')
                if 'is_pinned' not in cols:
                    cursor.execute(f'ALTER TABLE api_chatmessage ADD COLUMN is_pinned boolean NOT NULL DEFAULT {bool_false};')
                if 'pinned_at' not in cols:
                    cursor.execute(f'ALTER TABLE api_chatmessage ADD COLUMN pinned_at {dt_type} NULL;')
                if 'pinned_by_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_chatmessage ADD COLUMN pinned_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL;'
                    )
                if 'pinned_by_key' not in cols:
                    cursor.execute("ALTER TABLE api_chatmessage ADD COLUMN pinned_by_key varchar(120) NOT NULL DEFAULT '';")
                if 'pinned_by_name' not in cols:
                    cursor.execute("ALTER TABLE api_chatmessage ADD COLUMN pinned_by_name varchar(150) NOT NULL DEFAULT '';")
                if 'require_ack' not in cols:
                    cursor.execute(f'ALTER TABLE api_chatmessage ADD COLUMN require_ack boolean NOT NULL DEFAULT {bool_false};')

            if 'api_chatmessagereaction' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatmessagereaction (
                        id {pk_def},
                        message_id {fk_type} NOT NULL REFERENCES api_chatmessage(id) ON DELETE CASCADE,
                        user_key varchar(120) NOT NULL,
                        user_name varchar(150) NOT NULL DEFAULT '',
                        emoji varchar(16) NOT NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE (message_id, user_key, emoji)
                    );
                ''')
                table_names.append('api_chatmessagereaction')

            if 'api_chatmessageack' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatmessageack (
                        id {pk_def},
                        message_id {fk_type} NOT NULL REFERENCES api_chatmessage(id) ON DELETE CASCADE,
                        user_key varchar(120) NOT NULL,
                        user_name varchar(150) NOT NULL DEFAULT '',
                        acknowledged_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE (message_id, user_key)
                    );
                ''')
                table_names.append('api_chatmessageack')

            if 'api_chatsavedmessage' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatsavedmessage (
                        id {pk_def},
                        user_key varchar(120) NOT NULL,
                        message_id {fk_type} NOT NULL REFERENCES api_chatmessage(id) ON DELETE CASCADE,
                        saved_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE (user_key, message_id)
                    );
                ''')
                table_names.append('api_chatsavedmessage')

            if 'api_chatring' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_chatring (
                        id {pk_def},
                        conversation_id {fk_type} NULL REFERENCES api_chatconversation(id) ON DELETE CASCADE,
                        sender_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        sender_key varchar(120) NOT NULL,
                        sender_name varchar(150) NOT NULL DEFAULT '',
                        target_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        target_key varchar(120) NOT NULL,
                        target_name varchar(150) NOT NULL DEFAULT '',
                        is_dismissed boolean NOT NULL DEFAULT false,
                        dismissed_at {dt_type} NULL,
                        expires_at {dt_type} NOT NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_chatring')

            if 'api_userpresence' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_userpresence (
                        id {pk_def},
                        user_key varchar(120) NOT NULL UNIQUE,
                        user_profile_id {fk_type} NULL UNIQUE REFERENCES api_userprofile(id) ON DELETE CASCADE,
                        user_name varchar(150) NOT NULL DEFAULT '',
                        last_seen_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        typing_conversation_id {fk_type} NULL,
                        typing_mode varchar(16) NOT NULL DEFAULT '',
                        typing_updated_at {dt_type} NULL
                    );
                ''')
                table_names.append('api_userpresence')

            # حزمة A: ملاحظات الموديل (Odoo Chatter) ومعايير تقييم الورش المخصصة
            if 'api_modelchatternote' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_modelchatternote (
                        id {pk_def},
                        client_id varchar(100) NULL,
                        model_item_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        author_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        author_name varchar(150) NOT NULL DEFAULT '',
                        body text NOT NULL DEFAULT '',
                        mentioned_user_keys {json_col_type} NOT NULL DEFAULT {json_list_default},
                        attachment_url text NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_modelchatternote')

            if 'api_workshopevaluation' in table_names:
                eval_cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_workshopevaluation')]
                if 'criteria_scores' not in eval_cols:
                    cursor.execute(
                        f'ALTER TABLE api_workshopevaluation ADD COLUMN criteria_scores {json_col_type} NOT NULL DEFAULT {json_dict_default};'
                    )

            # نظام خط سير الموديل الديناميكي (الجزء 1): المجموعات، القطع، والخطوات المترجمة
            if 'api_modelroutinggroup' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_modelroutinggroup (
                        id {pk_def},
                        model_item_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        name varchar(100) NOT NULL,
                        garment_type varchar(40) NOT NULL DEFAULT 'custom',
                        sort_order integer NOT NULL DEFAULT 0
                    );
                ''')
                table_names.append('api_modelroutinggroup')

            if 'api_modelroutingpiece' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_modelroutingpiece (
                        id {pk_def},
                        model_item_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        group_id {fk_type} NULL REFERENCES api_modelroutinggroup(id) ON DELETE SET NULL,
                        name varchar(100) NOT NULL,
                        sort_order integer NOT NULL DEFAULT 0,
                        current_step_index integer NOT NULL DEFAULT 1,
                        canvas_layout {json_col_type} NOT NULL DEFAULT {json_dict_default}
                    );
                ''')
                table_names.append('api_modelroutingpiece')

            if 'api_modelroutingstep' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_modelroutingstep (
                        id {pk_def},
                        piece_id {fk_type} NOT NULL REFERENCES api_modelroutingpiece(id) ON DELETE CASCADE,
                        step_index integer NOT NULL,
                        stage_key varchar(40) NOT NULL,
                        cycle_number integer NOT NULL DEFAULT 1,
                        source_node_id varchar(64) NOT NULL DEFAULT '',
                        label varchar(120) NOT NULL DEFAULT '',
                        UNIQUE (piece_id, step_index)
                    );
                ''')
                table_names.append('api_modelroutingstep')

            # نظام خط سير الموديل الديناميكي (الجزء 2): ربط القص والفرز والمطابع بخط السير
            if 'api_cuttingrecord' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_cuttingrecord')]
                if 'routing_group_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_cuttingrecord ADD COLUMN routing_group_id {fk_type} NULL REFERENCES api_modelroutinggroup(id) ON DELETE SET NULL;'
                    )
                if 'routing_piece_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_cuttingrecord ADD COLUMN routing_piece_id {fk_type} NULL REFERENCES api_modelroutingpiece(id) ON DELETE SET NULL;'
                    )
                if connection.vendor == 'postgresql':
                    cursor.execute('ALTER TABLE api_cuttingrecord ALTER COLUMN part_type TYPE varchar(100);')

            if 'api_qcrecord' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_qcrecord')]
                if 'routing_piece_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_qcrecord ADD COLUMN routing_piece_id {fk_type} NULL REFERENCES api_modelroutingpiece(id) ON DELETE SET NULL;'
                    )
                if 'routing_step_index' not in cols:
                    cursor.execute('ALTER TABLE api_qcrecord ADD COLUMN routing_step_index integer NULL;')
                if 'cycle_number' not in cols:
                    cursor.execute('ALTER TABLE api_qcrecord ADD COLUMN cycle_number integer NOT NULL DEFAULT 1;')

            if 'api_printdispatch' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_printdispatch')]
                if 'routing_piece_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_printdispatch ADD COLUMN routing_piece_id {fk_type} NULL REFERENCES api_modelroutingpiece(id) ON DELETE SET NULL;'
                    )
                if 'routing_step_index' not in cols:
                    cursor.execute('ALTER TABLE api_printdispatch ADD COLUMN routing_step_index integer NULL;')
                if 'cycle_number' not in cols:
                    cursor.execute('ALTER TABLE api_printdispatch ADD COLUMN cycle_number integer NOT NULL DEFAULT 1;')
                if connection.vendor == 'postgresql':
                    cursor.execute('ALTER TABLE api_printdispatch ALTER COLUMN piece_label TYPE varchar(100);')

            # نظام خط سير الموديل الديناميكي (الجزء 3): ربط قسم المكن بالمجموعات والقطع المنفردة
            if 'api_sewingdispatch' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_sewingdispatch')]
                if 'routing_group_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_sewingdispatch ADD COLUMN routing_group_id {fk_type} NULL REFERENCES api_modelroutinggroup(id) ON DELETE SET NULL;'
                    )
                if 'routing_piece_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_sewingdispatch ADD COLUMN routing_piece_id {fk_type} NULL REFERENCES api_modelroutingpiece(id) ON DELETE SET NULL;'
                    )
                if connection.vendor == 'postgresql':
                    cursor.execute('ALTER TABLE api_sewingdispatch ALTER COLUMN piece_type TYPE varchar(100);')
                    cursor.execute('ALTER TABLE api_sewingdispatch ALTER COLUMN piece_label TYPE varchar(100);')

            # مراقبات الإنتاج والسرعة المثبّتة في التقارير (ReportVelocityMonitor)
            if 'api_reportvelocitymonitor' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_reportvelocitymonitor (
                        id {pk_def},
                        owner_key varchar(64) NOT NULL,
                        title varchar(120) NOT NULL DEFAULT '',
                        department varchar(24) NOT NULL DEFAULT 'cutting',
                        unit varchar(20) NOT NULL DEFAULT 'pieces',
                        period varchar(20) NOT NULL DEFAULT '30d',
                        granularity varchar(16) NOT NULL DEFAULT 'daily',
                        brand_id {fk_type} NULL REFERENCES api_factorybrand(id) ON DELETE SET NULL,
                        custom_date_from date NULL,
                        custom_date_to date NULL,
                        sort_order integer NOT NULL DEFAULT 0,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_reportvelocitymonitor_owner_key_idx '
                    'ON api_reportvelocitymonitor (owner_key);'
                )
                table_names.append('api_reportvelocitymonitor')

            # قائمة المهام الموحدة (المهام الشخصية + المهام الموكلة + بوابة توقيف الموديل عند مرحلة)
            if 'api_personaltask' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_personaltask (
                        id {pk_def},
                        owner_key varchar(120) NOT NULL,
                        title varchar(255) NOT NULL,
                        notes text NOT NULL DEFAULT '',
                        due_at {dt_type} NULL,
                        reminded_at {dt_type} NULL,
                        is_completed boolean NOT NULL DEFAULT {bool_false},
                        completed_at {dt_type} NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_personaltask_owner_key_idx '
                    'ON api_personaltask (owner_key);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_personaltask_reminded_at_idx '
                    'ON api_personaltask (reminded_at);'
                )
                table_names.append('api_personaltask')
            else:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_personaltask')]
                if 'reminded_at' not in cols:
                    if is_pg:
                        cursor.execute(
                            f'ALTER TABLE api_personaltask ADD COLUMN IF NOT EXISTS reminded_at {dt_type} NULL;'
                        )
                    else:
                        cursor.execute(
                            f'ALTER TABLE api_personaltask ADD COLUMN reminded_at {dt_type} NULL;'
                        )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_personaltask_reminded_at_idx '
                    'ON api_personaltask (reminded_at);'
                )

            if 'api_delegatedtask' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_delegatedtask (
                        id {pk_def},
                        title varchar(255) NOT NULL,
                        description text NOT NULL DEFAULT '',
                        created_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        created_by_key varchar(120) NOT NULL DEFAULT '',
                        created_by_name varchar(150) NOT NULL DEFAULT '',
                        assignee_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        assignee_key varchar(120) NOT NULL DEFAULT '',
                        assignee_name varchar(150) NOT NULL DEFAULT '',
                        assignees_meta {json_col_type} NOT NULL DEFAULT {json_list_default},
                        urgency_mode varchar(20) NOT NULL DEFAULT 'not_urgent',
                        due_date date NULL,
                        requires_ack boolean NOT NULL DEFAULT {bool_false},
                        acknowledged_at {dt_type} NULL,
                        status varchar(24) NOT NULL DEFAULT 'open',
                        completion_note text NOT NULL DEFAULT '',
                        completed_at {dt_type} NULL,
                        requires_manager_approval boolean NOT NULL DEFAULT {bool_false},
                        approved_by_name varchar(150) NOT NULL DEFAULT '',
                        approved_at {dt_type} NULL,
                        rejection_note text NOT NULL DEFAULT '',
                        closed_by_key varchar(100) NOT NULL DEFAULT '',
                        closed_by_name varchar(150) NOT NULL DEFAULT '',
                        closed_mode varchar(30) NOT NULL DEFAULT '',
                        linked_model_id {fk_type} NULL REFERENCES api_modelitem(id) ON DELETE SET NULL,
                        blocks_model_progression boolean NOT NULL DEFAULT {bool_false},
                        blocked_stage_code varchar(40) NOT NULL DEFAULT '',
                        blocked_routing_step_id {fk_type} NULL REFERENCES api_modelroutingstep(id) ON DELETE SET NULL,
                        gate_overridden_at {dt_type} NULL,
                        gate_overridden_by_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        gate_overridden_by_name varchar(150) NOT NULL DEFAULT '',
                        gate_override_reason text NOT NULL DEFAULT '',
                        image_url text NOT NULL DEFAULT '',
                        image_key varchar(255) NOT NULL DEFAULT '',
                        audio_url text NOT NULL DEFAULT '',
                        audio_key varchar(255) NOT NULL DEFAULT '',
                        audio_duration_sec integer NULL,
                        escalated_at {dt_type} NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtask_assignee_key_idx '
                    'ON api_delegatedtask (assignee_key);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtask_created_by_key_idx '
                    'ON api_delegatedtask (created_by_key);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtask_gate_idx '
                    'ON api_delegatedtask (linked_model_id, blocks_model_progression, status);'
                )
                table_names.append('api_delegatedtask')
            else:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_delegatedtask')]
                if 'assignees_meta' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_delegatedtask ADD COLUMN assignees_meta {json_col_type} NOT NULL DEFAULT {json_list_default};'
                    )
                if 'closed_by_key' not in cols:
                    cursor.execute("ALTER TABLE api_delegatedtask ADD COLUMN closed_by_key varchar(100) NOT NULL DEFAULT '';")
                if 'closed_by_name' not in cols:
                    cursor.execute("ALTER TABLE api_delegatedtask ADD COLUMN closed_by_name varchar(150) NOT NULL DEFAULT '';")
                if 'closed_mode' not in cols:
                    cursor.execute("ALTER TABLE api_delegatedtask ADD COLUMN closed_mode varchar(30) NOT NULL DEFAULT '';")

            # 0069: تعدد الموظفين الموكل إليهم وتعدد الموديلات المرتبطة بالمهمة الموكلة
            if 'api_delegatedtaskassignee' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_delegatedtaskassignee (
                        id {pk_def},
                        task_id {fk_type} NOT NULL REFERENCES api_delegatedtask(id) ON DELETE CASCADE,
                        user_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        user_key varchar(100) NOT NULL,
                        user_name varchar(150) NOT NULL DEFAULT '',
                        acknowledged_at {dt_type} NULL,
                        UNIQUE (task_id, user_key)
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtaskassignee_user_key_idx '
                    'ON api_delegatedtaskassignee (user_key);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtaskassignee_task_id_idx '
                    'ON api_delegatedtaskassignee (task_id);'
                )
                table_names.append('api_delegatedtaskassignee')

            if 'api_delegatedtaskmodellink' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_delegatedtaskmodellink (
                        id {pk_def},
                        task_id {fk_type} NOT NULL REFERENCES api_delegatedtask(id) ON DELETE CASCADE,
                        model_item_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        sort_order integer NOT NULL DEFAULT 0,
                        UNIQUE (task_id, model_item_id)
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtaskmodellink_task_id_idx '
                    'ON api_delegatedtaskmodellink (task_id);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_delegatedtaskmodellink_model_item_id_idx '
                    'ON api_delegatedtaskmodellink (model_item_id);'
                )
                table_names.append('api_delegatedtaskmodellink')

            # إشعارات الدفع (Web Push VAPID) وتفضيلات الأصوات والإشعارات لكل مستخدم (بما في ذلك Sudo)
            if 'api_webpushconfig' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_webpushconfig (
                        id {pk_def},
                        public_key text NOT NULL DEFAULT '',
                        private_key text NOT NULL DEFAULT '',
                        claims_email varchar(255) NOT NULL DEFAULT 'mailto:admin@joneer.app',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_webpushconfig')

            if 'api_webpushsubscription' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_webpushsubscription (
                        id {pk_def},
                        owner_key varchar(120) NOT NULL,
                        user_id {fk_type} NULL REFERENCES api_userprofile(id) ON DELETE SET NULL,
                        endpoint text NOT NULL UNIQUE,
                        p256dh varchar(255) NOT NULL,
                        auth varchar(255) NOT NULL,
                        user_agent varchar(255) NOT NULL DEFAULT '',
                        is_active boolean NOT NULL DEFAULT {bool_true},
                        last_used_at {dt_type} NULL,
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_webpushsubscription_owner_key_idx '
                    'ON api_webpushsubscription (owner_key);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_webpushsubscription_is_active_idx '
                    'ON api_webpushsubscription (is_active);'
                )
                table_names.append('api_webpushsubscription')

            if 'api_usernotificationpreference' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_usernotificationpreference (
                        id {pk_def},
                        owner_key varchar(120) NOT NULL UNIQUE,
                        chat_sound varchar(40) NOT NULL DEFAULT 'double_ping',
                        task_sound varchar(40) NOT NULL DEFAULT 'crystal_chime',
                        buzz_sound varchar(40) NOT NULL DEFAULT 'classic_ring',
                        volume smallint NOT NULL DEFAULT 85,
                        show_in_app_toasts boolean NOT NULL DEFAULT {bool_true},
                        push_enabled boolean NOT NULL DEFAULT {bool_true},
                        include_automated_in_task_badge boolean NOT NULL DEFAULT {bool_false},
                        custom_short_sound_key varchar(255) NOT NULL DEFAULT '',
                        custom_short_sound_name varchar(120) NOT NULL DEFAULT '',
                        custom_ring_sound_key varchar(255) NOT NULL DEFAULT '',
                        custom_ring_sound_name varchar(120) NOT NULL DEFAULT '',
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_usernotificationpreference')
            else:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_usernotificationpreference')]
                if 'include_automated_in_task_badge' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_usernotificationpreference ADD COLUMN include_automated_in_task_badge boolean NOT NULL DEFAULT {bool_false};'
                    )
                for col_name, col_len in (
                    ('custom_short_sound_key', 255),
                    ('custom_short_sound_name', 120),
                    ('custom_ring_sound_key', 255),
                    ('custom_ring_sound_name', 120),
                ):
                    if col_name not in cols:
                        cursor.execute(
                            f"ALTER TABLE api_usernotificationpreference ADD COLUMN {col_name} varchar({col_len}) NOT NULL DEFAULT '';"
                        )

            if 'api_customuiicon' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_customuiicon (
                        id {pk_def},
                        icon_key varchar(80) NOT NULL UNIQUE,
                        svg_content text NOT NULL DEFAULT '',
                        use_current_color boolean NOT NULL DEFAULT {bool_true},
                        updated_by_name varchar(150) NOT NULL DEFAULT '',
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_customuiicon_icon_key_idx '
                    'ON api_customuiicon (icon_key);'
                )
                table_names.append('api_customuiicon')

            if 'api_globalsettings' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_globalsettings')]
                if 'company_name' not in cols:
                    cursor.execute("ALTER TABLE api_globalsettings ADD COLUMN company_name varchar(120) NOT NULL DEFAULT 'Joneer';")
                if 'company_subtitle' not in cols:
                    cursor.execute("ALTER TABLE api_globalsettings ADD COLUMN company_subtitle varchar(160) NOT NULL DEFAULT '';")
                if 'company_logo' not in cols:
                    cursor.execute("ALTER TABLE api_globalsettings ADD COLUMN company_logo text NOT NULL DEFAULT '';")
                if 'company_logo_dark' not in cols:
                    cursor.execute("ALTER TABLE api_globalsettings ADD COLUMN company_logo_dark text NOT NULL DEFAULT '';")
                if 'company_phone' not in cols:
                    cursor.execute("ALTER TABLE api_globalsettings ADD COLUMN company_phone varchar(60) NOT NULL DEFAULT '';")
                if 'company_address' not in cols:
                    cursor.execute("ALTER TABLE api_globalsettings ADD COLUMN company_address varchar(240) NOT NULL DEFAULT '';")

            if 'api_factorybrand' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_factorybrand')]
                if 'subtitle' not in cols:
                    cursor.execute("ALTER TABLE api_factorybrand ADD COLUMN subtitle varchar(160) NOT NULL DEFAULT '';")
                if 'phone' not in cols:
                    cursor.execute("ALTER TABLE api_factorybrand ADD COLUMN phone varchar(60) NOT NULL DEFAULT '';")
                if 'address' not in cols:
                    cursor.execute("ALTER TABLE api_factorybrand ADD COLUMN address varchar(240) NOT NULL DEFAULT '';")
                if 'invoice_note' not in cols:
                    cursor.execute("ALTER TABLE api_factorybrand ADD COLUMN invoice_note varchar(240) NOT NULL DEFAULT '';")

            if 'api_dismissednotificationkey' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_dismissednotificationkey (
                        id {pk_def},
                        owner_key varchar(120) NOT NULL,
                        notification_key varchar(255) NOT NULL,
                        dismissed_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE (owner_key, notification_key)
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_dismissednotificationkey_owner_key_idx '
                    'ON api_dismissednotificationkey (owner_key);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_dismissednotificationkey_notif_key_idx '
                    'ON api_dismissednotificationkey (notification_key);'
                )
                table_names.append('api_dismissednotificationkey')

            if 'api_materialanomalyevent' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_materialanomalyevent (
                        id {pk_def},
                        anomaly_type varchar(50) NOT NULL,
                        severity varchar(20) NOT NULL DEFAULT 'high',
                        status varchar(20) NOT NULL DEFAULT 'open',
                        model_item_id {fk_type} NULL REFERENCES api_modelitem(id) ON DELETE SET NULL,
                        model_code_snapshot varchar(120) NOT NULL DEFAULT '',
                        model_name_snapshot varchar(200) NOT NULL DEFAULT '',
                        material_type varchar(20) NOT NULL DEFAULT 'fabric',
                        material_id_snapshot varchar(120) NOT NULL DEFAULT '',
                        material_name_snapshot varchar(255) NOT NULL DEFAULT '',
                        before_payload {json_col_type} NOT NULL DEFAULT {json_dict_default},
                        after_payload {json_col_type} NOT NULL DEFAULT {json_dict_default},
                        stock_delta numeric(12,3) NOT NULL DEFAULT 0.000,
                        actor_name varchar(200) NOT NULL DEFAULT '',
                        actor_user_id integer NULL,
                        occurred_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        resolved_by_name varchar(200) NOT NULL DEFAULT '',
                        resolved_at {dt_type} NULL,
                        resolution_note text NOT NULL DEFAULT '',
                        corrected_value numeric(12,3) NULL
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_materialanomalyevent_status_idx '
                    'ON api_materialanomalyevent (status);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_materialanomalyevent_type_idx '
                    'ON api_materialanomalyevent (anomaly_type);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_materialanomalyevent_occurred_idx '
                    'ON api_materialanomalyevent (occurred_at);'
                )
                table_names.append('api_materialanomalyevent')

            # 0067: إقفال متبقي القص (CuttingFabricDisposition) والجرد الفعلي للميزان (FabricCycleCount)
            if 'api_cuttingfabricdisposition' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_cuttingfabricdisposition (
                        id {pk_def},
                        model_id {fk_type} NOT NULL REFERENCES api_modelitem(id) ON DELETE CASCADE,
                        fabric_color_id {fk_type} NOT NULL REFERENCES api_fabriccolor(id) ON DELETE RESTRICT,
                        disposition_type varchar(32) NOT NULL,
                        weight_kg numeric(10,3) NOT NULL DEFAULT 0.000,
                        note text NOT NULL DEFAULT '',
                        created_by varchar(150) NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_cuttingfabricdisposition_model_idx '
                    'ON api_cuttingfabricdisposition (model_id);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_cuttingfabricdisposition_color_idx '
                    'ON api_cuttingfabricdisposition (fabric_color_id);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_cuttingfabricdisposition_type_idx '
                    'ON api_cuttingfabricdisposition (disposition_type);'
                )
                table_names.append('api_cuttingfabricdisposition')

            if 'api_fabriccyclecountsession' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_fabriccyclecountsession (
                        id {pk_def},
                        title varchar(200) NOT NULL,
                        note text NOT NULL DEFAULT '',
                        total_items_counted integer NOT NULL DEFAULT 0,
                        items_with_variance integer NOT NULL DEFAULT 0,
                        total_shortage_kg numeric(12,3) NOT NULL DEFAULT 0.000,
                        total_surplus_kg numeric(12,3) NOT NULL DEFAULT 0.000,
                        created_by varchar(150) NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_fabriccyclecountsession')

            if 'api_fabriccyclecountitem' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_fabriccyclecountitem (
                        id {pk_def},
                        session_id {fk_type} NOT NULL REFERENCES api_fabriccyclecountsession(id) ON DELETE CASCADE,
                        fabric_color_id {fk_type} NOT NULL REFERENCES api_fabriccolor(id) ON DELETE RESTRICT,
                        fabric_label varchar(200) NOT NULL,
                        system_kg_before numeric(12,3) NOT NULL DEFAULT 0.000,
                        actual_scale_kg numeric(12,3) NOT NULL DEFAULT 0.000,
                        variance_kg numeric(12,3) NOT NULL DEFAULT 0.000,
                        variance_pct numeric(8,2) NOT NULL DEFAULT 0.00,
                        note text NOT NULL DEFAULT ''
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_fabriccyclecountitem_session_idx '
                    'ON api_fabriccyclecountitem (session_id);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_fabriccyclecountitem_color_idx '
                    'ON api_fabriccyclecountitem (fabric_color_id);'
                )
                table_names.append('api_fabriccyclecountitem')

            # 0068: الجرد الفعلي لمخزن الإكسسوارات (AccessoryCycleCount)
            if 'api_accessorycyclecountsession' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_accessorycyclecountsession (
                        id {pk_def},
                        title varchar(200) NOT NULL,
                        note text NOT NULL DEFAULT '',
                        total_items_counted integer NOT NULL DEFAULT 0,
                        items_with_variance integer NOT NULL DEFAULT 0,
                        total_shortage_qty numeric(12,3) NOT NULL DEFAULT 0.000,
                        total_surplus_qty numeric(12,3) NOT NULL DEFAULT 0.000,
                        created_by varchar(150) NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                table_names.append('api_accessorycyclecountsession')

            if 'api_accessorycyclecountitem' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_accessorycyclecountitem (
                        id {pk_def},
                        session_id {fk_type} NOT NULL REFERENCES api_accessorycyclecountsession(id) ON DELETE CASCADE,
                        accessory_id {fk_type} NOT NULL REFERENCES api_accessory(id) ON DELETE RESTRICT,
                        accessory_label varchar(200) NOT NULL DEFAULT '',
                        unit varchar(50) NOT NULL DEFAULT 'قطعة',
                        system_qty_before numeric(12,3) NOT NULL DEFAULT 0.000,
                        actual_counted_qty numeric(12,3) NOT NULL DEFAULT 0.000,
                        variance_qty numeric(12,3) NOT NULL DEFAULT 0.000,
                        variance_pct numeric(8,2) NOT NULL DEFAULT 0.00,
                        note text NOT NULL DEFAULT ''
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_accessorycyclecountitem_session_idx '
                    'ON api_accessorycyclecountitem (session_id);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_accessorycyclecountitem_accessory_idx '
                    'ON api_accessorycyclecountitem (accessory_id);'
                )
                table_names.append('api_accessorycyclecountitem')

            # 0070: ترقية قسم التشطيب (FinishingRecord) + سجل إنتاج العمال اليومي (FinishingDailyProductionEntry)
            if 'api_finishingrecord' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_finishingrecord')]
                if 'routing_group_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_finishingrecord ADD COLUMN routing_group_id {fk_type} NULL REFERENCES api_modelroutinggroup(id) ON DELETE SET NULL;'
                    )
                if 'routing_piece_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_finishingrecord ADD COLUMN routing_piece_id {fk_type} NULL REFERENCES api_modelroutingpiece(id) ON DELETE SET NULL;'
                    )
                if 'pieces_count' not in cols:
                    cursor.execute('ALTER TABLE api_finishingrecord ADD COLUMN pieces_count integer NOT NULL DEFAULT 0;')
                if 'daily_log_reminder_enabled' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_finishingrecord ADD COLUMN daily_log_reminder_enabled boolean NOT NULL DEFAULT {bool_true};'
                    )
                if connection.vendor == 'postgresql':
                    cursor.execute('ALTER TABLE api_finishingrecord ALTER COLUMN part_type TYPE varchar(100);')
                    cursor.execute('ALTER TABLE api_finishingrecord ALTER COLUMN piece_label TYPE varchar(100);')

            if 'api_finishingdailyproductionentry' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_finishingdailyproductionentry (
                        id {pk_def},
                        finishing_record_id {fk_type} NOT NULL REFERENCES api_finishingrecord(id) ON DELETE CASCADE,
                        work_date date NOT NULL,
                        employee_id {fk_type} NULL REFERENCES api_hremployee(id) ON DELETE SET NULL,
                        worker_name varchar(150) NOT NULL,
                        color_name varchar(120) NOT NULL DEFAULT '',
                        size_name varchar(60) NOT NULL DEFAULT '',
                        stage_task varchar(160) NOT NULL DEFAULT '',
                        notes text NOT NULL DEFAULT '',
                        sort_order integer NOT NULL DEFAULT 0,
                        updated_by varchar(150) NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS fin_daily_rec_date_idx '
                    'ON api_finishingdailyproductionentry (finishing_record_id, work_date);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_finishingdailyproductionentry_work_date_idx '
                    'ON api_finishingdailyproductionentry (work_date);'
                )
                table_names.append('api_finishingdailyproductionentry')

            # 0071: صلاحيات الإشعارات التفصيلية للأدوار والموظفين + الأصناف الاستهلاكية العامة للمخزن
            if 'api_role' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_role')]
                if 'notification_permissions' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute(
                            "ALTER TABLE api_role ADD COLUMN notification_permissions jsonb NOT NULL DEFAULT '{}'::jsonb;"
                        )
                    else:
                        cursor.execute(
                            "ALTER TABLE api_role ADD COLUMN notification_permissions text NOT NULL DEFAULT '{}';"
                        )
            if 'api_userprofile' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_userprofile')]
                if 'custom_notification_permissions' not in cols:
                    if connection.vendor == 'postgresql':
                        cursor.execute(
                            'ALTER TABLE api_userprofile ADD COLUMN custom_notification_permissions jsonb NULL;'
                        )
                    else:
                        cursor.execute(
                            'ALTER TABLE api_userprofile ADD COLUMN custom_notification_permissions text NULL;'
                        )
            if 'api_accessory' in table_names:
                cols = [col.name for col in connection.introspection.get_table_description(cursor, 'api_accessory')]
                if 'is_general_consumable' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_accessory ADD COLUMN is_general_consumable boolean NOT NULL DEFAULT {bool_false};'
                    )

            # 0072: العدد التلقائي/اليدوي في الإنتاج اليومي + توحيد المكواة والتعبئة والتغليف + تقييم الورش
            if 'api_finishingdailyproductionentry' in table_names:
                cols = [
                    col.name
                    for col in connection.introspection.get_table_description(cursor, 'api_finishingdailyproductionentry')
                ]
                if 'quantity' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_finishingdailyproductionentry ADD COLUMN quantity integer NOT NULL DEFAULT 0;'
                    )
                if 'is_quantity_manual' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_finishingdailyproductionentry ADD COLUMN is_quantity_manual boolean NOT NULL DEFAULT {bool_false};'
                    )

            if 'api_assemblystagerecord' in table_names:
                cols = [
                    col.name
                    for col in connection.introspection.get_table_description(cursor, 'api_assemblystagerecord')
                ]
                if 'piece_label' not in cols:
                    cursor.execute(
                        "ALTER TABLE api_assemblystagerecord ADD COLUMN piece_label varchar(100) NOT NULL DEFAULT '';"
                    )
                if 'routing_group_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_assemblystagerecord ADD COLUMN routing_group_id {fk_type} NULL REFERENCES api_modelroutinggroup(id) ON DELETE SET NULL;'
                    )
                if 'routing_piece_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_assemblystagerecord ADD COLUMN routing_piece_id {fk_type} NULL REFERENCES api_modelroutingpiece(id) ON DELETE SET NULL;'
                    )
                if 'pieces_count' not in cols:
                    cursor.execute(
                        'ALTER TABLE api_assemblystagerecord ADD COLUMN pieces_count integer NOT NULL DEFAULT 0;'
                    )
                if 'daily_log_reminder_enabled' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_assemblystagerecord ADD COLUMN daily_log_reminder_enabled boolean NOT NULL DEFAULT {bool_true};'
                    )
                if connection.vendor == 'postgresql':
                    cursor.execute('ALTER TABLE api_assemblystagerecord ALTER COLUMN part_type TYPE varchar(100);')
                    # إزالة أي قيد فريد قديم على (model_id, stage) فقط ليسمح بسجلات متعددة لكل قطعة/مجموعة في المكواة
                    cursor.execute(
                        '''
                        DO $$
                        DECLARE
                            con_rec RECORD;
                        BEGIN
                            FOR con_rec IN
                                SELECT con.conname
                                FROM pg_constraint con
                                JOIN pg_class rel ON rel.oid = con.conrelid
                                WHERE rel.relname = 'api_assemblystagerecord'
                                  AND con.contype = 'u'
                                  AND array_length(con.conkey, 1) = 2
                                  AND (
                                    SELECT array_agg(att.attname::text ORDER BY att.attname::text)
                                    FROM unnest(con.conkey) AS k(attnum)
                                    JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
                                  ) = ARRAY['model_id', 'stage']
                            LOOP
                                EXECUTE format('ALTER TABLE api_assemblystagerecord DROP CONSTRAINT IF EXISTS %I', con_rec.conname);
                            END LOOP;
                        END $$;
                        '''
                    )

            if 'api_assemblydailyproductionentry' not in table_names:
                cursor.execute(f'''
                    CREATE TABLE IF NOT EXISTS api_assemblydailyproductionentry (
                        id {pk_def},
                        assembly_record_id {fk_type} NOT NULL REFERENCES api_assemblystagerecord(id) ON DELETE CASCADE,
                        work_date date NOT NULL,
                        employee_id {fk_type} NULL REFERENCES api_hremployee(id) ON DELETE SET NULL,
                        worker_name varchar(150) NOT NULL,
                        color_name varchar(120) NOT NULL DEFAULT '',
                        size_name varchar(60) NOT NULL DEFAULT '',
                        quantity integer NOT NULL DEFAULT 0,
                        is_quantity_manual boolean NOT NULL DEFAULT {bool_false},
                        stage_task varchar(160) NOT NULL DEFAULT '',
                        notes text NOT NULL DEFAULT '',
                        sort_order integer NOT NULL DEFAULT 0,
                        updated_by varchar(150) NOT NULL DEFAULT '',
                        created_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at {dt_type} NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                ''')
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS asm_daily_rec_date_idx '
                    'ON api_assemblydailyproductionentry (assembly_record_id, work_date);'
                )
                cursor.execute(
                    'CREATE INDEX IF NOT EXISTS api_assemblydailyproductionentry_work_date_idx '
                    'ON api_assemblydailyproductionentry (work_date);'
                )
                table_names.append('api_assemblydailyproductionentry')

            if 'api_workshopevaluation' in table_names:
                cols = [
                    col.name
                    for col in connection.introspection.get_table_description(cursor, 'api_workshopevaluation')
                ]
                if 'assembly_stage_record_id' not in cols:
                    cursor.execute(
                        f'ALTER TABLE api_workshopevaluation ADD COLUMN assembly_stage_record_id {fk_type} NULL REFERENCES api_assemblystagerecord(id) ON DELETE SET NULL;'
                    )
        # Safe one-time backfill for any legacy Role rows still having empty notification_permissions
        try:
            from .models_auth import (
                NOTIFICATION_PERMISSION_KEY_SET,
                Role,
                derive_default_notifications_from_role_perms,
            )
            for role_row in Role.objects.all():
                raw_notifs = role_row.notification_permissions
                if not isinstance(raw_notifs, dict) or not any(
                    k in NOTIFICATION_PERMISSION_KEY_SET for k in raw_notifs
                ):
                    role_row.notification_permissions = derive_default_notifications_from_role_perms(
                        role_row.get_permissions_dict()
                    )
                    role_row.save(update_fields=['notification_permissions'])
        except Exception:
            logger.debug('Role notification_permissions backfill skipped safely', exc_info=True)
        # Safe idempotent backfill for FinishingDailyProductionEntry.quantity == 0
        try:
            backfill_finishing_daily_entry_quantities()
        except Exception:
            logger.debug('FinishingDailyProductionEntry quantity backfill skipped safely', exc_info=True)
        # Only mark as done after a fully successful pass so transient failures retry.
        _SCHEMA_ENSURED = True
    except Exception:
        logger.warning('ensure_schema_columns failed; will retry on next seed call', exc_info=True)


# ---------------------------------------------------------------------------
# Packaging & Operating Materials MRP (خامات التشغيل والأمبالاج)
# ---------------------------------------------------------------------------
PACKAGING_MATERIAL_SEED = [
    ('bags', 'أكياس البلاستيك', 'قطعة'),
    ('cartons', 'الكرتون', 'قطعة'),
    ('hangers', 'الشماعات', 'قطعة'),
    ('newborn_bags', 'أكياس حديثي الولادة', 'قطعة'),
    ('dozen_bags', 'أكياس الدست', 'دستة'),
]


def ensure_packaging_material_categories():
    """
    Seeds the five default packaging-material categories **only once**.

    Earlier deployments re-created the fixed categories on every state sync, which made
    them impossible to delete. A ``SystemSetting`` flag now marks the initial seed, so
    categories deleted from the UI are never recreated (same idea as ``initial_seed_v1``).
    """
    seeded = SystemSetting.objects.filter(key='packaging_material_seed_v1').exists()
    if not seeded:
        for key, name, unit in PACKAGING_MATERIAL_SEED:
            rule, created = PackagingMaterialRule.objects.get_or_create(
                material_key=key,
                defaults={
                    'name': name or PACKAGING_MATERIAL_LABELS.get(key, key),
                    'unit': unit,
                    'icon': PACKAGING_MATERIAL_EMOJI.get(key, '📦'),
                },
            )
            if not created and not rule.icon:
                rule.icon = PACKAGING_MATERIAL_EMOJI.get(key, '📦')
                rule.save(update_fields=['icon'])
        SystemSetting.objects.create(
            key='packaging_material_seed_v1', value={'seeded': True}
        )

    # Backfill icons for rows created before the icon column existed (never re-creates
    # categories deleted from the UI, so deletions remain permanent).
    for rule in PackagingMaterialRule.objects.filter(icon=''):
        rule.icon = PACKAGING_MATERIAL_EMOJI.get(rule.material_key, '📦')
        rule.save(update_fields=['icon'])


def resolve_cost_values(cost_per_piece, total_cost=None, pieces_count=None):
    """
    يحسم (سعر القطعة، الإجمالي) من مدخلات الواجهة بأمان.

    * ``cost_per_piece`` سالب أو غير رقمي → 0.
    * عند وجود ``cost_per_piece > 0`` و ``pieces_count > 0`` يُحسب الإجمالي دائماً
      على الباك إند (السعر × عدد القطع مقرباً لمنزلتين) ولا يسمح لـ ``0`` من الواجهة بتصفيره.
    * إن لم يوجد سعر للقطعة ولكن مُرِّر ``total_cost > 0`` صريحاً يُستخدم كما هو.
    """
    try:
        cost = max(0.0, float(cost_per_piece or 0))
    except (TypeError, ValueError):
        cost = 0.0
    try:
        count = max(0.0, float(pieces_count or 0))
    except (TypeError, ValueError):
        count = 0.0
    explicit_total = None
    if total_cost not in (None, ''):
        try:
            parsed_total = max(0.0, float(total_cost or 0))
            if parsed_total > 0:
                explicit_total = parsed_total
        except (TypeError, ValueError):
            explicit_total = None

    if cost > 0:
        total = round(cost * count, 2) if count > 0 else (
            round(explicit_total, 2) if explicit_total is not None else 0.0
        )
    elif explicit_total is not None:
        total = round(explicit_total, 2)
    else:
        total = 0.0
    return round(cost, 2), round(total, 2)


def apply_packaging_material_transaction(size_rule, operation, amount, notes='', timestamp='',
                                         price_per_unit=0.0, client_id=None, model=None,
                                         model_code_ref=''):
    """
    Applies an add / deduct / adjust movement to a packaging-material size row
    and records it in the ledger. Supports idempotency via ``client_id``.
    Returns the created (or existing idempotent) transaction.
    """
    try:
        amount = float(amount if amount not in (None, '') else 0)
    except (TypeError, ValueError):
        raise ValueError('الكمية يجب أن تكون رقماً صالحاً')
    if not math.isfinite(amount):
        raise ValueError('الكمية تحتوي على قيمة رقمية غير صالحة')
    if amount < 0:
        raise ValueError('الكمية لا يمكن أن تكون سالبة')
    if operation in ('add', 'deduct') and amount <= 0:
        raise ValueError('الكمية يجب أن تكون أكبر من صفر')
    try:
        unit_price = float(price_per_unit or 0)
        if not math.isfinite(unit_price) or unit_price < 0:
            unit_price = 0.0
    except (TypeError, ValueError):
        unit_price = 0.0

    clean_client_id = str(client_id).strip() if client_id else None

    with transaction.atomic():
        # اقفل صف الرصيد لمنع تضارب الأرصدة عند الصرف المتزامن، واقرأ أحدث قيمة
        # من قاعدة البيانات بدلاً من الاعتماد على نسخة قديمة في الذاكرة.
        locked_rule = PackagingMaterialSizeRule.objects.select_for_update().get(pk=size_rule.pk)
        if clean_client_id:
            existing_txn = PackagingMaterialTransaction.objects.filter(client_id=clean_client_id).first()
            if existing_txn:
                size_rule.current_stock = locked_rule.current_stock
                size_rule.updated_at = locked_rule.updated_at
                existing_txn._idempotent_hit = True
                return existing_txn
        current = round(float(locked_rule.current_stock or 0), 3)
        if operation == 'add':
            new_stock = round(current + amount, 3)
        elif operation == 'deduct':
            if amount > current + 1e-6:
                raise ValueError(
                    f'الرصيد المتاح لخامة التشغيل ({current:g}) لا يكفي لصرف ({amount:g})'
                )
            new_stock = round(max(0.0, current - amount), 3)
        else:
            operation = 'adjust'
            new_stock = round(max(0.0, amount), 3)

        locked_rule.current_stock = new_stock
        locked_rule.save(update_fields=['current_stock', 'updated_at'])
        txn = PackagingMaterialTransaction.objects.create(
            client_id=clean_client_id,
            size_rule=locked_rule,
            operation=operation,
            amount=round(amount, 3),
            price_per_unit=round(unit_price, 2),
            model=model,
            model_code_ref=(model.model_code if model else (model_code_ref or '')),
            notes=notes or '',
            timestamp=timestamp or '',
        )

    # حدّث النسخة التي يملكها المستدعي حتى تعكسها استجابة الـ API مباشرة.
    size_rule.current_stock = locked_rule.current_stock
    size_rule.updated_at = locked_rule.updated_at
    return txn


def backfill_issued_accessories_once():
    """ترحيل لمرة واحدة: تعلّم إكسسوارات الموديلات القديمة التي صُرفت فعلياً قبل إضافة
    حقل ``is_issued`` كـ«مصروفة» حتى لا يُعاد حجزها أو خصمها مرة أخرى.

    الشرط الوحيد: وجود حركة خصم فعلية (``AccessoryTransaction`` operation='deduct') لنفس
    الموديل ونفس الإكسسوار. هذا يجعل الترحيل آمناً للتكرار ولا يمس موديلات دورة الصرف
    الجديدة (لأنها تُعلَّم مباشرة عند تأكيد الصرف من مخزن الإكسسوارات).
    """
    if SystemSetting.objects.filter(key='accessory_issue_backfill_v1').exists():
        return
    try:
        pending = (
            ModelAccessory.objects.select_related('model')
            .filter(is_issued=False, model__is_deleted=False)
            .exclude(model__status__in=('مرحلة التصميم', 'تصميم'))
            .exclude(accessory_id_ref__isnull=True)
            .exclude(accessory_id_ref='')
        )
        for m_acc in pending:
            model_code = (m_acc.model.model_code or '').strip()
            if not model_code:
                continue
            acc_item = resolve_by_id(Accessory, m_acc.accessory_id_ref)
            if not acc_item:
                continue
            already_deducted = AccessoryTransaction.objects.filter(
                accessory=acc_item,
                operation='deduct',
                model_code_ref__iexact=model_code,
            ).exists()
            if not already_deducted:
                continue
            m_acc.is_issued = True
            m_acc.issued_quantity = float(m_acc.planned_quantity or 0)
            m_acc.save(update_fields=['is_issued', 'issued_quantity'])
    except Exception:
        # فشل الترحيل لا يجب أن يمنع تشغيل النظام؛ يُعاد المحاولة في الإقلاع التالي.
        return
    SystemSetting.objects.create(key='accessory_issue_backfill_v1', value={'seeded': True})


def backfill_delegated_task_relations_once():
    """ترحيل ذاتي آمن لمرة واحدة لمزامنة الموظفين والموديلات المرتبطة بالمهام الموكلة القائمة."""
    if SystemSetting.objects.filter(key='delegated_task_relations_backfill_v1').exists():
        return
    try:
        from .models_tasks import (
            DelegatedTask,
            DelegatedTaskAssignee,
            DelegatedTaskModelLink,
            task_user_key,
        )
        from .serializers import get_ext_id

        tasks = list(
            DelegatedTask.objects.select_related('assignee', 'assignee__role', 'linked_model')
            .prefetch_related('task_assignees', 'model_links')
        )
        for task in tasks:
            existing_keys = {ta.user_key for ta in task.task_assignees.all()}
            key = (task.assignee_key or (task_user_key(task.assignee) if task.assignee_id else '')).strip()
            if key and key not in existing_keys:
                DelegatedTaskAssignee.objects.get_or_create(
                    task=task,
                    user_key=key,
                    defaults={
                        'user': task.assignee,
                        'user_name': task.assignee_name or (task.assignee.real_name if task.assignee else ''),
                        'acknowledged_at': task.acknowledged_at,
                    },
                )
            if key and not task.assignees_meta:
                u = task.assignee
                meta_entry = {
                    'id': get_ext_id(u) if u is not None else key,
                    'key': key,
                    'username': u.username if u is not None else '',
                    'real_name': task.assignee_name or (u.real_name if u is not None else ''),
                    'role': (u.role_title or (u.role.name if u.role else '')) if u is not None else '',
                    'avatar': (u.avatar or '') if u is not None else '',
                }
                DelegatedTask.objects.filter(pk=task.pk).update(assignees_meta=[meta_entry])

            if task.linked_model_id:
                existing_model_ids = {ml.model_item_id for ml in task.model_links.all()}
                if task.linked_model_id not in existing_model_ids:
                    DelegatedTaskModelLink.objects.get_or_create(
                        task=task,
                        model_item_id=task.linked_model_id,
                        defaults={'sort_order': 0},
                    )
    except Exception:
        logger.warning('backfill_delegated_task_relations_once failed; will retry', exc_info=True)
        return
    SystemSetting.objects.get_or_create(
        key='delegated_task_relations_backfill_v1',
        defaults={'value': {'done': True}},
    )


def rescue_stuck_model_435_task_once():
    """إنقاذ لمرة واحدة لمهام إيقاف الموديل 435 العالقة على الإنتاج دون المساس بأي مهام أخرى."""
    if SystemSetting.objects.filter(key='rescue_stuck_model_435_task_v1').exists():
        return
    rescued_ids = []
    try:
        from django.db.models import Q
        from .cache_version import bump_cache_version
        from .models_tasks import (
            DelegatedTask,
            TASK_CLOSED_MODE_ADMIN,
            TASK_STATUS_CANCELLED,
            TASK_STATUS_COMPLETED,
        )

        model_435_ids = list(
            ModelItem.objects.filter(model_code='435').values_list('id', flat=True)
        )
        if model_435_ids:
            now = timezone.now()
            stuck_tasks = list(
                DelegatedTask.objects.filter(
                    Q(linked_model_id__in=model_435_ids)
                    | Q(model_links__model_item_id__in=model_435_ids),
                    blocks_model_progression=True,
                )
                .exclude(status__in=(TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED))
                .distinct()
            )
            for task in stuck_tasks:
                task.status = TASK_STATUS_COMPLETED
                task.completed_at = task.completed_at or now
                task.approved_at = now
                task.approved_by_name = task.approved_by_name or 'الإدارة العليا'
                task.closed_mode = TASK_CLOSED_MODE_ADMIN
                task.closed_by_key = 'user-sudo'
                task.closed_by_name = 'الإدارة العليا'
                task.save(
                    update_fields=[
                        'status',
                        'completed_at',
                        'approved_at',
                        'approved_by_name',
                        'closed_mode',
                        'closed_by_key',
                        'closed_by_name',
                        'updated_at',
                    ]
                )
                rescued_ids.append(task.pk)
            if rescued_ids:
                bump_cache_version('state', 'tasks', 'notifications')
    except Exception:
        logger.warning('rescue_stuck_model_435_task_once failed; will retry', exc_info=True)
        return
    SystemSetting.objects.get_or_create(
        key='rescue_stuck_model_435_task_v1',
        defaults={'value': {'done': True, 'rescued_ids': rescued_ids}},
    )


def ensure_initial_seed():
    """
    Ensures the Sudo emergency superuser account, GlobalSettings, and initial roles/catalog exist.
    Once seeded, SystemSetting('initial_seed_v1') is stored so any user/account
    or model deletions performed by the admin are permanently respected across all browsers.
    Always guarantees that the 'sudo' emergency account exists and is immutable.
    """
    ensure_schema_columns()
    # Ensure GlobalSettings singleton exists
    GlobalSettings.get_solo()
    # ترحيل لمرة واحدة لإكسسوارات الموديلات القديمة التي صُرفت قبل إضافة حقل is_issued.
    backfill_issued_accessories_once()
    # ترحيل لمرة واحدة لمزامنة علاقات تعدد الموظفين وتعدد الموديلات بالمهام الموكلة.
    backfill_delegated_task_relations_once()
    # إنقاذ مستهدف لمرة واحدة للموديل 435 العالق على الإنتاج.
    rescue_stuck_model_435_task_once()

    # 1. Always ensure Sudo role & Sudo emergency account exist so admin is never locked out
    sudo_role = Role.objects.filter(client_id='role-1').first() or Role.objects.filter(name='مدير عام المصنع').first()
    if not sudo_role:
        sudo_role_data = DEFAULT_ROLES_SEED[0]
        sudo_role = Role(
            client_id=sudo_role_data['client_id'],
            name=sudo_role_data['name'],
            description=sudo_role_data['description'],
            permissions_json=sudo_role_data['permissions'],
        )
        sudo_role.save()

    sudo_user = UserProfile.objects.filter(username__iexact='sudo').first()
    sudo_initial_password = os.environ.get('SUDO_INITIAL_PASSWORD', '').strip()
    if not sudo_user:
        sudo_user = UserProfile(
            client_id='user-sudo',
            username='sudo',
            real_name='حساب الطوارئ المطلق (Sudo)',
            phone='01000000000',
            role=sudo_role,
            role_title='حساب طوارئ مطلق',
            is_sudo=True,
            is_active=True,
            custom_permissions={},
            last_active=timezone.now(),
        )
        # لا تُخزَّن كلمة مرور ثابتة داخل الكود: تُقرأ من متغير البيئة
        # SUDO_INITIAL_PASSWORD، وإن لم يُضبط يبقى الحساب بلا كلمة مرور (لا يمكن
        # تسجيل الدخول به) حتى يضبطها المسؤول عبر متغير البيئة ثم إعادة التشغيل.
        if sudo_initial_password:
            sudo_user.set_password(sudo_initial_password)
        sudo_user.save()
    else:
        changed = False
        if not sudo_user.password_hash and sudo_initial_password:
            sudo_user.set_password(sudo_initial_password)
            changed = True
        if not sudo_user.is_sudo or not sudo_user.is_active or sudo_user.client_id != 'user-sudo':
            sudo_user.is_sudo = True
            sudo_user.is_active = True
            sudo_user.client_id = 'user-sudo'
            changed = True
        if changed:
            sudo_user.save()

    # Check if one-time seed has already run
    if SystemSetting.objects.filter(key='initial_seed_v1').exists():
        return

    # Seed default roles if missing
    for r_data in DEFAULT_ROLES_SEED:
        if not Role.objects.filter(name=r_data['name']).exists():
            role_obj = Role(
                client_id=r_data['client_id'],
                name=r_data['name'],
                description=r_data['description'],
                permissions_json=r_data['permissions'],
            )
            role_obj.save()

    # Seed default size definitions if empty
    if not SizeDef.objects.exists():
        for cid, name, vals in [
            ('size-1', 'بيبي', '1, 2, 3'),
            ('size-2', 'أطفال / وسط', '4, 6, 8, 10, 12'),
            ('size-3', 'شبابي', '14, 16, 18'),
            ('size-4', 'رجالي', 'S, M, L, XL, 2XL, 3XL'),
        ]:
            SizeDef.objects.create(client_id=cid, name=name, values=vals)

    # Seed default suppliers if empty
    if not Supplier.objects.exists():
        for cid, name, phone in [
            ('sup-1', 'شركة النسيج الحديث للمحلة', '01002345678'),
            ('sup-2', 'مؤسسة الأهرام للغزول والصباغة', '01129876543'),
            ('sup-3', 'مستودع إكسسوارات الفهد', '01234567890'),
        ]:
            Supplier.objects.create(client_id=cid, name=name, phone=phone)

    # Seed default accessory types if empty
    if not AccessoryType.objects.exists():
        for cid, name, icon, desc in [
            ('type-1', 'بادج', 'Shield', 'بادجات تطريز وسيليكون وليزر للأكمام والصدور والجيوب'),
            ('type-2', 'لعبة', 'Sparkles', 'ألعاب ملابس أطفال وميداليات وحليات قماشية'),
            ('type-3', 'ورد', 'Flower2', 'ورود شيفون وستان وفيونكات للأطواق والفساتين'),
            ('type-4', 'دانتيل وتطريز', 'Feather', 'شرايط دانتيل قطني وجبير وتطريزات جاهزة'),
            ('type-5', 'تيكت وعلامات', 'Tag', 'تيكت رقبة قطني منسوج وكروت مقاس وعناية'),
            ('type-6', 'سوست ومستلزمات', 'Minimize2', 'سوست عظم ومعدن وجرارات وإكسسوارات سحاب'),
        ]:
            AccessoryType.objects.create(client_id=cid, name=name, icon=icon, description=desc)

    if not AuditLog.objects.exists():
        AuditLog.objects.create(
            client_id='log-1',
            user_id_ref='system',
            user_name='إدارة النظام',
            action='تهيئة النظام',
            details='تشغيل نظام إدارة المصنع وربط قاعدة البيانات المركزية بنجاح',
            ip_address='127.0.0.1',
            timestamp=timezone.now().strftime('%Y-%m-%d %H:%M'),
        )

    SystemSetting.objects.create(key='initial_seed_v1', value={'seeded': True})


def get_accessory_deficits():
    """
    Computes stock deficits and model-specific deficits separately.
    """
    accessories = Accessory.objects.all()
    stock_deficits = []
    model_deficits = []

    for item in accessories:
        ext_id = item.client_id or str(item.id)
        # بضاعة الرصيد السابق / المرحّل لا تدخل قائمة النواقص أو التنبيهات أبداً.
        if item.usage_type == 'carryover':
            continue
        if item.usage_type == 'custom_model':
            if item.withdrawn_for_model:
                continue
            deficit = round(max(0.0, float(item.target_quantity or 0) - float(item.delivered_quantity or 0)), 3)
            if deficit > 0:
                model_deficits.append({
                    'id': ext_id,
                    'code': item.code or item.custom_model_code or 'خاص',
                    'name': item.name,
                    'usage_type': 'custom_model',
                    'custom_model_code': item.custom_model_code,
                    'current_stock': float(item.current_stock or 0),
                    'delivered_quantity': float(item.delivered_quantity or 0),
                    'target_quantity': float(item.target_quantity or 0),
                    'deficit': deficit,
                    'unit': item.unit,
                    'supplier': item.supplier
                })
        else:
            # حد تنبيه صفر (أو أقل) يعني أن التنبيهات معطّلة لهذا الصنف.
            min_thr = float(item.min_threshold or 0)
            cur_stk = float(item.current_stock or 0)
            reserved = float(item.reserved_quantity or 0)
            available = round(max(0.0, cur_stk - reserved), 3)
            if min_thr <= 0:
                continue
            if available < min_thr:
                deficit = round(max(0.0, min_thr - available), 3)
                stock_deficits.append({
                    'id': ext_id,
                    'code': item.code or f"ACC-{item.id}",
                    'name': item.name,
                    'usage_type': 'stock',
                    'current_stock': cur_stk,
                    'available': available,
                    'min_threshold': min_thr,
                    'deficit': deficit,
                    'unit': item.unit,
                    'supplier': item.supplier
                })

    return {
        'stock_deficits': stock_deficits,
        'model_deficits': model_deficits,
        'total_count': len(stock_deficits) + len(model_deficits)
    }


# ---------------------------------------------------------------------------
# In-App notifications: ربط كل مرحلة بمفتاح القسم المطلوب لعرض التنبيه.
# نفس الخريطة موجودة في الواجهة (AppContext.NOTIFICATION_STAGE_PERMISSION) حتى
# يظل السلوك متطابقاً بين الباك إند والشاشات.
# ---------------------------------------------------------------------------
NOTIFICATION_STAGE_PERMISSION = {
    'design': 'design',
    'cutting': 'cutting',
    'qc': 'qc',
    'printing': 'printing',
    'sewing': 'sewing',
    'finishing': 'assembly_packaging',
    'ironing': 'assembly_packaging',
    'packaging': 'assembly_packaging',
    'dest': 'dozens_packing',
    'dozens': 'dozens_packing',
    'materials': 'assembly_packaging',
    'fabric_warehouse': 'fabric_warehouse',
    'warehouse': 'fabric_warehouse',
    'accessories_warehouse': 'accessories_warehouse',
    'production_warehouse': 'production_warehouse',
    'finished_goods': 'finished_goods_warehouse',
    'purchase_requests': 'purchase_requests',
    'hr': 'hr',
    'accounting': 'accounting',
    'executive': 'executive_dashboard',
    'tasks': 'tasks',
    'material_anomaly': 'material_anomaly_alerts',
    'accessories_readiness': 'confirm_accessories_ready',
    'fabric_cycle_count': 'fabric_cycle_count',
    'accessory_cycle_count': 'accessory_cycle_count',
}


NOTIFICATION_STAGE_CHANNEL = {
    'printing': 'notif_delay_printing',
    'sewing': 'notif_delay_sewing',
    'finishing': 'notif_delay_finishing',
    'ironing': 'notif_delay_ironing',
    'packaging': 'notif_delay_packaging',
    'dest': 'notif_delay_packaging',
    'dozens': 'notif_delay_packaging',
    'fabric_warehouse': 'notif_stock_fabric',
    'warehouse': 'notif_stock_fabric',
    'accessories_warehouse': 'notif_stock_accessories',
    'purchase_requests': 'notif_stock_accessories',
    'materials': 'notif_stock_packaging',
    'daily_production_log': 'notif_daily_production_log',
    'stage_readiness': 'notif_stage_readiness',
    'secondary_requirements': 'notif_secondary_requirements',
    'material_anomaly': 'notif_material_anomalies',
    'accessories_readiness': 'notif_accessory_gate_override',
    'tasks': 'notif_delegated_tasks',
}


def resolve_notification_channel(notification: dict) -> str:
    """Resolves the canonical 14-key notification channel for a notification payload."""
    if not isinstance(notification, dict):
        return ''
    explicit = str(notification.get('notification_channel') or '').strip()
    if explicit:
        return explicit
    nid = str(notification.get('id') or notification.get('notification_key') or '').strip()
    kind = str(notification.get('kind') or '').strip()
    stage = str(notification.get('stage') or '').strip()
    if (
        kind == 'daily_production_log'
        or nid.startswith('finishing-missing-log-')
        or nid.startswith('assembly-missing-log-')
    ):
        return 'notif_daily_production_log'
    if kind == 'material_anomaly' or stage == 'material_anomaly':
        return 'notif_material_anomalies'
    if kind == 'accessories_readiness' or stage == 'accessories_readiness':
        return 'notif_accessory_gate_override'
    if kind == 'task' or stage == 'tasks':
        return 'notif_delegated_tasks'
    if kind == 'material' or stage == 'materials':
        return 'notif_stock_packaging'
    return NOTIFICATION_STAGE_CHANNEL.get(stage, '')


def attach_notification_permission_keys(notifications):
    """Adds ``permission_key`` and ``notification_channel`` to every notification."""
    for notification in notifications:
        if not notification.get('permission_key'):
            notification['permission_key'] = NOTIFICATION_STAGE_PERMISSION.get(
                notification.get('stage'), ''
            )
        if not notification.get('notification_channel'):
            notification['notification_channel'] = resolve_notification_channel(notification)
    return notifications


def _profile_has_notification_permission(profile, permission_key: str, stage: str = '') -> bool:
    """
    تحقق صارم (Fail-Closed) من صلاحية القسم/المرحلة قبل إظهار أي تنبيه تلقائي أو تشغيلي:
    - حساب Sudo يرى كل شيء.
    - أي مستخدم عادي لا يرى إلا تنبيهات الأقسام التي يملك صلاحيتها الفعلية فقط.
    """
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True

    key = str(permission_key or NOTIFICATION_STAGE_PERMISSION.get(stage, '') or '').strip()
    if not key:
        return False

    from .permissions import (
        can_access_any_tasks,
        can_access_dozens_packing,
        can_access_executive_dashboard,
        can_access_finished_goods_warehouse,
        can_confirm_accessories_ready,
        can_perform_accessory_cycle_count,
        can_perform_fabric_cycle_count,
        can_view_material_anomalies,
        user_has_accounting_access,
        user_has_hr_access,
    )

    if key in ('material_anomaly', 'material_anomaly_alerts', 'material_anomaly_resolve'):
        return can_view_material_anomalies(profile)
    if key in ('accessories_readiness', 'confirm_accessories_ready'):
        return can_confirm_accessories_ready(profile)
    if key == 'fabric_cycle_count':
        return can_perform_fabric_cycle_count(profile)
    if key == 'accessory_cycle_count':
        return can_perform_accessory_cycle_count(profile)
    if key == 'tasks':
        return can_access_any_tasks(profile)
    if key == 'hr':
        return user_has_hr_access(profile)
    if key == 'accounting':
        return user_has_accounting_access(profile)
    if key == 'dozens_packing':
        return bool(
            can_access_dozens_packing(profile)
            or profile.has_perm('assembly_packaging_view')
            or profile.has_perm('assembly_packaging_edit')
        )
    if key == 'finished_goods_warehouse':
        return can_access_finished_goods_warehouse(profile)
    if key == 'executive_dashboard':
        return can_access_executive_dashboard(profile)
    if key == 'assembly_packaging':
        return bool(
            profile.has_perm('assembly_packaging_view')
            or profile.has_perm('assembly_packaging_edit')
        )
    return bool(
        profile.has_perm(f'{key}_view')
        or profile.has_perm(f'{key}_edit')
        or profile.has_perm(key)
    )


def filter_notifications_by_permission(notifications, profile=None):
    """
    Filters server notifications using the user's granular 14-channel notification
    subscriptions (`can_receive_notification`), decoupled from page access permissions.

    - Sudo always receives all notifications.
    - For notifications mapped to one of the 14 canonical channels, `can_receive_notification`
      is authoritative (so disabling `notif_delay_printing` on a role/user hides printing
      delay alerts even if the user has `printing_edit`, while enabling it on a coordinator
      delivers them cleanly).
    - Security-sensitive channels (`material_anomaly`, `accessories_readiness`) also retain
      their dedicated governance permission check.
    """
    from .models_auth import can_receive_notification

    notifications = list(notifications)
    if profile is None:
        return []
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '')).lower() == 'sudo':
        return notifications
    allowed = []
    for notification in notifications:
        channel_key = resolve_notification_channel(notification)
        permission_key = notification.get('permission_key') or NOTIFICATION_STAGE_PERMISSION.get(
            notification.get('stage'), ''
        )
        stage = str(notification.get('stage') or '')
        if channel_key:
            if not can_receive_notification(profile, channel_key):
                continue
            # Extra defense-in-depth for restricted governance screens
            if channel_key in ('notif_material_anomalies', 'notif_accessory_gate_override'):
                if not _profile_has_notification_permission(profile, permission_key, stage=stage):
                    continue
            allowed.append(notification)
        elif _profile_has_notification_permission(profile, permission_key, stage=stage):
            allowed.append(notification)
    return allowed


def generate_smart_delivery_notifications():
    """
    Computes delivery date notifications for PrintDispatches and SewingDispatches:
    - 1 day before: Tomorrow notification
    - On date: Today notification
    - Past date without receipt: Overdue (stays active until received)
    """
    today = date.today()
    tomorrow = today + timedelta(days=1)
    notifications = []

    # 1. Print Dispatches
    active_prints = PrintDispatch.objects.filter(
        model__is_deleted=False
    ).exclude(status__in=['تم الاستلام', 'تم الاستلام بالمصنع']).select_related('model')
    for disp in active_prints:
        if not disp.expected_delivery_date:
            continue
        exp = disp.expected_delivery_date
        code = disp.model.model_code
        m_ext_id = disp.model.client_id or str(disp.model_id)
        d_ext_id = disp.client_id or str(disp.id)
        if exp < today:
            days = (today - exp).days
            notifications.append({
                'id': f"notif-print-{d_ext_id}-{exp.isoformat()}",
                'title': f'🚨 تأخر استلام من المطبعة ({code})',
                'urgency': 'overdue',
                'stage': 'printing',
                'model_code': code,
                'model_id': m_ext_id,
                'source_name': disp.print_house,
                'target_name': disp.print_house,
                'expected_date': exp.isoformat(),
                'days_diff': -days,
                'message': f"تخطى موعد استلام الموديل {code} من مطبعة {disp.print_house} بمقدار {days} يوم، ولم يتم تسجيل الاستلام بعد!"
            })
        elif exp == today:
            notifications.append({
                'id': f"notif-print-{d_ext_id}-{exp.isoformat()}",
                'title': f'⏰ موعد استلام اليوم ({code})',
                'urgency': 'today',
                'stage': 'printing',
                'model_code': code,
                'model_id': m_ext_id,
                'source_name': disp.print_house,
                'target_name': disp.print_house,
                'expected_date': exp.isoformat(),
                'days_diff': 0,
                'message': f"اليوم هو موعد استلام تشغيلة الموديل {code} من مطبعة {disp.print_house} ({disp.pieces_count} قطعة)."
            })
        elif exp == tomorrow:
            notifications.append({
                'id': f"notif-print-{d_ext_id}-{exp.isoformat()}",
                'title': f'📅 موعد استلام غداً ({code})',
                'urgency': 'tomorrow',
                'stage': 'printing',
                'model_code': code,
                'model_id': m_ext_id,
                'source_name': disp.print_house,
                'target_name': disp.print_house,
                'expected_date': exp.isoformat(),
                'days_diff': 1,
                'message': f"غداً موعد استلام الموديل {code} من مطبعة {disp.print_house}."
            })

    # 2. Sewing Dispatches
    active_sewing = SewingDispatch.objects.filter(
        model__is_deleted=False
    ).exclude(status='تم الاستلام').select_related('model')
    for disp in active_sewing:
        if not disp.expected_delivery_date:
            continue
        exp = disp.expected_delivery_date
        code = disp.model.model_code
        m_ext_id = disp.model.client_id or str(disp.model_id)
        d_ext_id = disp.client_id or str(disp.id)
        piece_suffix = f" [{disp.piece_label or PART_LABELS.get(disp.piece_type, 'قطعة')}]"

        if exp < today:
            days = (today - exp).days
            notifications.append({
                'id': f"notif-sew-{d_ext_id}-{exp.isoformat()}",
                'title': f"🚨 تأخر استلام من ورشة المكن{piece_suffix} ({code})",
                'urgency': 'overdue',
                'stage': 'sewing',
                'model_code': code,
                'model_id': m_ext_id,
                'source_name': disp.workshop_name,
                'target_name': disp.workshop_name,
                'expected_date': exp.isoformat(),
                'days_diff': -days,
                'message': f"تخطى موعد استلام {code}{piece_suffix} من ورشة {disp.workshop_name} بمقدار {days} يوم، ولم يتم تسجيل الاستلام بعد!"
            })
        elif exp == today:
            notifications.append({
                'id': f"notif-sew-{d_ext_id}-{exp.isoformat()}",
                'title': f"⏰ موعد استلام اليوم{piece_suffix} ({code})",
                'urgency': 'today',
                'stage': 'sewing',
                'model_code': code,
                'model_id': m_ext_id,
                'source_name': disp.workshop_name,
                'target_name': disp.workshop_name,
                'expected_date': exp.isoformat(),
                'days_diff': 0,
                'message': f"اليوم هو موعد استلام تشغيلة الموديل {code}{piece_suffix} من ورشة المكن ({disp.workshop_name}) - عدد {disp.pieces_count} قطعة."
            })
        elif exp == tomorrow:
            notifications.append({
                'id': f"notif-sew-{d_ext_id}-{exp.isoformat()}",
                'title': f"📅 موعد استلام غداً{piece_suffix} ({code})",
                'urgency': 'tomorrow',
                'stage': 'sewing',
                'model_code': code,
                'model_id': m_ext_id,
                'source_name': disp.workshop_name,
                'target_name': disp.workshop_name,
                'expected_date': exp.isoformat(),
                'days_diff': 1,
                'message': f"غداً موعد استلام الموديل {code}{piece_suffix} من ورشة الخياطة ({disp.workshop_name})."
            })

    urgency_weights = {'overdue': 0, 'today': 1, 'tomorrow': 2}
    notifications.sort(key=lambda n: urgency_weights.get(n['urgency'], 3))
    return attach_notification_permission_keys(notifications)


# ---------------------------------------------------------------------------
# Assembly & Packaging (الأسمبلي والأمبالاج)
# ---------------------------------------------------------------------------

def _notification_urgency(exp, today, tomorrow):
    """Returns (urgency, days_diff) for an expected date, or (None, 0) when out of range."""
    if not exp:
        return None, 0
    if exp < today:
        return 'overdue', -(today - exp).days
    if exp == today:
        return 'today', 0
    if exp == tomorrow:
        return 'tomorrow', 1
    return None, 0


def _notifications_for_assembly_stage(stage_key, label, records, today, tomorrow):
    """Builds delivery notifications for AssemblyStageRecord rows of a single stage."""
    out = []
    for rec in records:
        urgency, days_diff = _notification_urgency(rec.expected_exit_date, today, tomorrow)
        if not urgency:
            continue
        exp = rec.expected_exit_date
        code = rec.model.model_code
        m_ext_id = rec.model.client_id or str(rec.model_id)
        r_ext_id = rec.client_id or str(rec.id)
        # For ironing this includes the garment part (e.g. «قسم المكواة - تيشرت»).
        stage_label = rec.stage_label or label
        prefix = {'overdue': '🚨', 'today': '⏰', 'tomorrow': '📅'}[urgency]
        if urgency == 'overdue':
            msg = (
                f"تخطى موعد خروج الموديل {code} من {stage_label} بمقدار {abs(days_diff)} يوم، "
                f"ولم يتم تسجيل الاستلام بعد!"
            )
        elif urgency == 'today':
            msg = f"اليوم هو موعد استلام الموديل {code} من {stage_label}."
        else:
            msg = f"غداً موعد استلام الموديل {code} من {stage_label}."
        out.append({
            'id': f"notif-asm-{stage_key}-{r_ext_id}-{exp.isoformat()}",
            'title': f"{prefix} {'تأخر استلام' if urgency == 'overdue' else ('موعد استلام اليوم' if urgency == 'today' else 'موعد استلام غداً')} ({code})",
            'urgency': urgency,
            'stage': stage_key,
            'model_code': code,
            'model_id': m_ext_id,
            'source_name': stage_label,
            'target_name': stage_label,
            'expected_date': exp.isoformat(),
            'days_diff': days_diff,
            'message': msg,
        })
    return out


def generate_assembly_delivery_notifications():
    """
    Delivery date notifications for the post-sewing life cycle:
    finishing (per part) + ironing / packaging / dest stages.
    """
    today = date.today()
    tomorrow = today + timedelta(days=1)
    notifications = []

    active_finishing = FinishingRecord.objects.filter(
        actual_exit_date__isnull=True,
        model__is_deleted=False,
    ).select_related('model')
    for rec in active_finishing:
        urgency, days_diff = _notification_urgency(rec.expected_exit_date, today, tomorrow)
        if not urgency:
            continue
        exp = rec.expected_exit_date
        code = rec.model.model_code
        m_ext_id = rec.model.client_id or str(rec.model_id)
        r_ext_id = rec.client_id or str(rec.id)
        label = rec.piece_label or ('تيشرت' if rec.part_type == 'shirt' else 'بنطلون')
        prefix = {'overdue': '🚨', 'today': '⏰', 'tomorrow': '📅'}[urgency]
        if urgency == 'overdue':
            msg = (
                f"تخطى موعد خروج [{label}] موديل {code} من التشطيب بمقدار {abs(days_diff)} يوم، "
                f"ولم يتم تسجيل الاستلام بعد!"
            )
            title = f"🚨 تأخر استلام من التشطيب [{label}] ({code})"
        elif urgency == 'today':
            msg = f"اليوم هو موعد استلام [{label}] موديل {code} من التشطيب."
            title = f"⏰ موعد استلام اليوم [{label}] ({code})"
        else:
            msg = f"غداً موعد استلام [{label}] موديل {code} من التشطيب."
            title = f"📅 موعد استلام غداً [{label}] ({code})"
        notifications.append({
            'id': f"notif-finish-{r_ext_id}-{exp.isoformat()}",
            'title': title,
            'urgency': urgency,
            'stage': 'finishing',
            'model_code': code,
            'model_id': m_ext_id,
            'source_name': 'قسم التشطيب',
            'target_name': 'قسم التشطيب',
            'expected_date': exp.isoformat(),
            'days_diff': days_diff,
            'message': msg,
        })

    for stage_key in ('ironing', 'packaging', 'dest'):
        records = AssemblyStageRecord.objects.filter(
            stage=stage_key,
            actual_exit_date__isnull=True,
            model__is_deleted=False,
        ).select_related('model')
        notifications.extend(
            _notifications_for_assembly_stage(
                stage_key, ASSEMBLY_STAGE_LABELS.get(stage_key, stage_key), records, today, tomorrow
            )
        )

    notifications.extend(generate_finishing_missing_log_notifications())

    urgency_weights = {'overdue': 0, 'today': 1, 'tomorrow': 2}
    notifications.sort(key=lambda n: urgency_weights.get(n['urgency'], 3))
    return attach_notification_permission_keys(notifications)


def backfill_finishing_daily_entry_quantities():
    """تعبئة تلقائية آمنة وقابلة للتكرار لحقل quantity في سجلات إنتاج التشطيب القديمة التي تحمل 0."""
    try:
        from .services_stages import build_model_piece_color_size_matrix, resolve_auto_quantity
        zero_entries = list(
            FinishingDailyProductionEntry.objects.filter(quantity=0, is_quantity_manual=False)
            .select_related('finishing_record', 'finishing_record__model')
        )
        if not zero_entries:
            return 0
        matrix_cache = {}
        to_update = []
        for entry in zero_entries:
            rec = entry.finishing_record
            if rec is None or rec.model_id is None:
                continue
            cache_key = rec.pk
            if cache_key not in matrix_cache:
                matrix_cache[cache_key] = build_model_piece_color_size_matrix(
                    rec.model,
                    part_type=rec.part_type or '',
                    routing_group_id=rec.routing_group_id,
                    routing_piece_id=rec.routing_piece_id,
                    batch_pieces_count=int(rec.pieces_count or 0),
                )
            qty = resolve_auto_quantity(matrix_cache[cache_key], entry.color_name, entry.size_name)
            if qty > 0:
                entry.quantity = qty
                to_update.append(entry)
        if to_update:
            FinishingDailyProductionEntry.objects.bulk_update(to_update, ['quantity'])
        return len(to_update)
    except Exception:
        return 0


def generate_finishing_missing_log_notifications():
    """
    تذكير تسجيل الإنتاج اليومي لأقسام التشطيب والمكواة والتعبئة والتغليف:
    يفحص السجلات المفتوحة (التي دخلت أمس أو قبله و daily_log_reminder_enabled=True)
    ولم يُسجل لها أي صف إنتاج للعمال عن يوم أمس — باستعلامات مجمّعة بدون N+1،
    مع مراعاة يوم الإجازة الأسبوعية في HRAttendanceSettings.
    """
    from django.db.models import Exists, OuterRef
    from .models_hr import HRAttendanceSettings
    from .hr_attendance_io import weekly_off_weekday

    today = timezone.localdate()
    yesterday = today - timedelta(days=1)

    try:
        hr_settings = HRAttendanceSettings.objects.only('weekly_off_day').first()
        off_weekday = weekly_off_weekday(hr_settings) if hr_settings is not None else 6
    except Exception:
        off_weekday = 6  # Sunday default
    is_yesterday_off = (yesterday.weekday() == off_weekday)

    has_yesterday_log = FinishingDailyProductionEntry.objects.filter(
        finishing_record_id=OuterRef('pk'),
        work_date=yesterday,
    )
    missing_qs = (
        FinishingRecord.objects.filter(
            actual_exit_date__isnull=True,
            model__is_deleted=False,
            daily_log_reminder_enabled=True,
            entry_date__lte=yesterday,
        )
        .annotate(_has_yesterday_log=Exists(has_yesterday_log))
        .filter(_has_yesterday_log=False)
        .select_related('model')
    )
    if is_yesterday_off:
        missing_qs = missing_qs.filter(entry_date=yesterday)

    y_iso = yesterday.isoformat()
    notifications = []
    for rec in missing_qs:
        code = rec.model.model_code
        m_ext_id = rec.model.client_id or str(rec.model_id)
        r_ext_id = rec.client_id or str(rec.id)
        label = rec.piece_label or rec.get_part_type_display() or rec.part_type or 'قطعة'
        notif_key = f"finishing-missing-log-{r_ext_id}-{y_iso}"
        notifications.append({
            'id': notif_key,
            'notification_key': notif_key,
            'title': f"📝 تذكير تسجيل إنتاج التشطيب ({code})",
            'urgency': 'today',
            'stage': 'finishing',
            'kind': 'daily_production_log',
            'notification_channel': 'notif_daily_production_log',
            'model_code': code,
            'model_id': m_ext_id,
            'finishing_record_id': r_ext_id,
            'source_name': 'قسم التشطيب',
            'target_name': 'قسم التشطيب',
            'expected_date': y_iso,
            'days_diff': 0,
            'message': f"لم يتم تسجيل إنتاج عمال التشطيب ليوم أمس ({y_iso}) للموديل {code} [{label}].",
        })

    # تذكير تسجيل الإنتاج اليومي لسجلات المكواة والتعبئة والتغليف النشطة
    has_asm_yesterday_log = AssemblyDailyProductionEntry.objects.filter(
        assembly_record_id=OuterRef('pk'),
        work_date=yesterday,
    )
    missing_asm_qs = (
        AssemblyStageRecord.objects.filter(
            stage__in=['ironing', 'packaging'],
            actual_exit_date__isnull=True,
            model__is_deleted=False,
            daily_log_reminder_enabled=True,
            entry_date__lte=yesterday,
        )
        .annotate(_has_yesterday_log=Exists(has_asm_yesterday_log))
        .filter(_has_yesterday_log=False)
        .select_related('model')
    )
    if is_yesterday_off:
        missing_asm_qs = missing_asm_qs.filter(entry_date=yesterday)

    for rec in missing_asm_qs:
        code = rec.model.model_code
        m_ext_id = rec.model.client_id or str(rec.model_id)
        r_ext_id = rec.client_id or str(rec.id)
        is_ironing = rec.stage == 'ironing'
        dept_label = 'قسم المكواة' if is_ironing else 'قسم التعبئة والتغليف'
        short_dept = 'المكواة' if is_ironing else 'التعبئة والتغليف'
        piece_lbl = (
            (rec.piece_label or rec.get_part_type_display() or rec.part_type or 'قطعة')
            if is_ironing
            else 'الموديل بالكامل'
        )
        notif_key = f"assembly-missing-log-{r_ext_id}-{y_iso}"
        notifications.append({
            'id': notif_key,
            'notification_key': notif_key,
            'title': f"📝 تذكير تسجيل إنتاج {short_dept} ({code})",
            'urgency': 'today',
            'stage': 'ironing' if is_ironing else 'packaging',
            'kind': 'daily_production_log',
            'notification_channel': 'notif_daily_production_log',
            'model_code': code,
            'model_id': m_ext_id,
            'assembly_record_id': r_ext_id,
            'source_name': dept_label,
            'target_name': dept_label,
            'expected_date': y_iso,
            'days_diff': 0,
            'message': f"لم يتم تسجيل إنتاج عمال {short_dept} ليوم أمس ({y_iso}) للموديل {code} [{piece_lbl}].",
        })

    return attach_notification_permission_keys(notifications)


