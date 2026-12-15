"""
Fabric Ledger & Discrepancy Reconciliation Service (Single Source of Truth).

Computes per-(model_id, fabric_color_id) fabric ledger metrics in bulk (zero N+1):
- planned_kg: sum of ModelRequirement.planned_quantity for (model, color)
- actual_net_issued_kg: max(0, sum(deduct) - sum(add) - sum(defect)) from FabricTransaction
- actual_cut_kg: sum(layers_count * layer_weight) across CuttingRecord / CuttingSpreadLayer
- returnable_surplus_kg: max(0, actual_net_issued_kg - actual_cut_kg)
- discrepancy_kg: planned_kg - actual_net_issued_kg
- cut_minus_issued_kg: actual_cut_kg - actual_net_issued_kg

All numeric math uses Decimal quantized to 3 decimal places (0.001 kg).
All warehouse mutations run inside transaction.atomic() with select_for_update(of=('self',)).
"""
from collections import defaultdict
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import re

from django.db import transaction
from django.db.models import Q
from django.db.models.functions import Lower
from django.utils import timezone

from .audit_utils import log_action
from .cache_version import bump_cache_version
from .models_production import (
    CUTTING_DISPOSITION_TYPE_LABELS,
    CuttingFabricDisposition,
    CuttingRecord,
    ModelItem,
    ModelRequirement,
    ModelTimeline,
)
from .models_warehouse import FabricColor, FabricTransaction, Supplier

DESIGN_STAGES = ('مرحلة التصميم', 'تصميم')
_TRAILING_LAYERS_RE = re.compile(r'\s*\(\s*\d+\s*راق(?:ات)?\s*\)\s*$')
_DASH_SPLIT_RE = re.compile(r'\s*[-–—]\s*')


def to_dec(value, default: Decimal = Decimal('0'), places: int = 3) -> Decimal:
    if value is None or value == '':
        return default
    try:
        d = Decimal(str(value).strip())
        if not d.is_finite():
            return default
        q = Decimal('10') ** (-places)
        return d.quantize(q, rounding=ROUND_HALF_UP)
    except (InvalidOperation, TypeError, ValueError):
        return default


def fmt_dec(value) -> str:
    """Format a Decimal/number with clean Latin digits and no trailing fractional zeros."""
    d = to_dec(value, Decimal('0'), places=3)
    s = format(d.normalize(), 'f')
    if '.' in s:
        s = s.rstrip('0').rstrip('.')
    return s or '0'


def color_matches_label(color_code: str, color_name: str, label: str) -> bool:
    """
    Strict exact matching between a FabricColor (color_code, color_name) and a
    cutting spread / layer color label. Never uses blind substring matching so
    e.g. 'SM1' never collides with 'SM12'.
    """
    raw = str(label or '').strip()
    if not raw:
        return False
    cleaned = _TRAILING_LAYERS_RE.sub('', raw).strip()
    if not cleaned:
        return False

    code = str(color_code or '').strip()
    name = str(color_name or '').strip()
    canonical = f'{code} - {name}' if (code and name) else code
    paren_form = f'{code} ({name})' if (code and name) else ''

    code_norm = code.lower()
    name_norm = name.lower()
    canonical_norm = canonical.lower()
    paren_norm = paren_form.lower()
    val_norm = cleaned.lower()

    if canonical_norm and val_norm == canonical_norm:
        return True
    if paren_norm and val_norm == paren_norm:
        return True
    if code_norm and val_norm == code_norm:
        return True
    if name_norm and val_norm == name_norm:
        return True

    dash_parts = _DASH_SPLIT_RE.split(val_norm)
    if len(dash_parts) >= 2:
        part_code = dash_parts[0].strip()
        part_name = ' - '.join(p.strip() for p in dash_parts[1:] if p.strip())
        if code_norm and part_code == code_norm:
            if not name_norm or not part_name or part_name == name_norm:
                return True
        # Support "FABRIC - CODE - NAME" or "FABRIC - CODE"
        if len(dash_parts) >= 2 and code_norm and dash_parts[1].strip() == code_norm:
            rest = ' - '.join(p.strip() for p in dash_parts[2:] if p.strip())
            if not name_norm or not rest or rest == name_norm:
                return True
    return False


def _empty_ledger_entry(model_id: int, color_id: int) -> dict:
    return {
        'model_id': model_id,
        'color_id': color_id,
        'planned_kg': Decimal('0.000'),
        'actual_net_issued_kg': Decimal('0.000'),
        'raw_net_issued_kg': Decimal('0.000'),
        'total_deducted_kg': Decimal('0.000'),
        'total_returned_kg': Decimal('0.000'),
        'total_defect_kg': Decimal('0.000'),
        'actual_cut_kg': Decimal('0.000'),
        'trims_details_kg': Decimal('0.000'),
        'cutting_waste_kg': Decimal('0.000'),
        'closed_disposition_kg': Decimal('0.000'),
        'dispositions': [],
        'has_cutting_spreads': False,
        'returnable_surplus_kg': Decimal('0.000'),
        'discrepancy_kg': Decimal('0.000'),
        'cut_minus_issued_kg': Decimal('0.000'),
    }


def compute_fabric_ledger_for_models(
    model_ids,
    *,
    models_by_id: dict = None,
) -> dict:
    """
    Bulk-computes fabric ledger metrics for all requested model IDs with zero N+1 queries.
    Returns dict keyed by (model_id: int, color_id: int).
    """
    clean_ids = sorted({int(mid) for mid in (model_ids or []) if mid})
    if not clean_ids:
        return {}

    if models_by_id is None:
        models_by_id = {
            m.pk: m
            for m in ModelItem.objects.filter(pk__in=clean_ids).only('id', 'model_code', 'status')
        }
    else:
        missing = [mid for mid in clean_ids if mid not in models_by_id]
        if missing:
            for m in ModelItem.objects.filter(pk__in=missing).only('id', 'model_code', 'status'):
                models_by_id[m.pk] = m

    code_to_model_id = {}
    for mid in clean_ids:
        m = models_by_id.get(mid)
        if m and m.model_code:
            code_to_model_id[str(m.model_code).strip().lower()] = mid

    # 1) Bulk query: ModelRequirement rows for these models
    planned_by_key = defaultdict(lambda: Decimal('0.000'))
    colors_by_model = defaultdict(dict)  # model_id -> {color_id: (code, name)}
    all_color_ids = set()

    for row in (
        ModelRequirement.objects.filter(model_id__in=clean_ids)
        .values('model_id', 'color_id', 'planned_quantity', 'color__color_code', 'color__color_name')
    ):
        mid = row['model_id']
        cid = row['color_id']
        if not mid or not cid:
            continue
        planned_by_key[(mid, cid)] = (
            planned_by_key[(mid, cid)] + to_dec(row['planned_quantity'], Decimal('0'), places=3)
        ).quantize(Decimal('0.001'))
        colors_by_model[mid][cid] = (row['color__color_code'] or '', row['color__color_name'] or '')
        all_color_ids.add(cid)

    # 2) Bulk query: FabricTransaction rows linked by model_id OR legacy model_code_ref
    txn_q = Q(model_id__in=clean_ids)
    if code_to_model_id:
        txn_q |= Q(model__isnull=True, _code_lower__in=list(code_to_model_id.keys()))

    deducted_by_key = defaultdict(lambda: Decimal('0.000'))
    returned_by_key = defaultdict(lambda: Decimal('0.000'))
    defect_by_key = defaultdict(lambda: Decimal('0.000'))
    missing_color_meta_ids = set()

    txn_qs = (
        FabricTransaction.objects.annotate(_code_lower=Lower('model_code_ref'))
        .filter(txn_q)
        .values('model_id', '_code_lower', 'color_id', 'operation', 'amount')
    )
    for row in txn_qs:
        mid = row['model_id'] or code_to_model_id.get((row['_code_lower'] or '').strip())
        cid = row['color_id']
        if not mid or not cid or mid not in models_by_id:
            continue
        amt = to_dec(row['amount'], Decimal('0'), places=3)
        if amt < 0:
            amt = Decimal('0')
        op = str(row['operation'] or '').strip().lower()
        if op == 'deduct':
            deducted_by_key[(mid, cid)] = (deducted_by_key[(mid, cid)] + amt).quantize(Decimal('0.001'))
        elif op == 'add':
            returned_by_key[(mid, cid)] = (returned_by_key[(mid, cid)] + amt).quantize(Decimal('0.001'))
        elif op == 'defect':
            defect_by_key[(mid, cid)] = (defect_by_key[(mid, cid)] + amt).quantize(Decimal('0.001'))

        if cid not in colors_by_model[mid]:
            missing_color_meta_ids.add(cid)
            colors_by_model[mid][cid] = None
        all_color_ids.add(cid)

    if missing_color_meta_ids:
        color_meta = {
            c['id']: (c['color_code'] or '', c['color_name'] or '')
            for c in FabricColor.objects.filter(pk__in=missing_color_meta_ids).values(
                'id', 'color_code', 'color_name'
            )
        }
        for mid, cmap in colors_by_model.items():
            for cid, val in list(cmap.items()):
                if val is None:
                    cmap[cid] = color_meta.get(cid, ('', ''))

    # 3) Bulk query: CuttingRecord + CuttingSpreadLayer for these models
    cut_by_key = defaultdict(lambda: Decimal('0.000'))
    spread_hits_by_key = defaultdict(int)

    spreads_qs = (
        CuttingRecord.objects.filter(model_id__in=clean_ids)
        .only('id', 'model_id', 'fabric_color', 'layers_count', 'layer_weight')
        .prefetch_related('color_layers')
    )
    for spread in spreads_qs:
        mid = spread.model_id
        model_colors = colors_by_model.get(mid)
        if not model_colors:
            continue
        spread_weight = to_dec(spread.layer_weight, Decimal('0'), places=3)
        layers = list(spread.color_layers.all())
        if layers:
            for layer in layers:
                l_count = Decimal(int(layer.layers_count or 0))
                if l_count <= 0:
                    continue
                l_weight = to_dec(layer.layer_weight, Decimal('0'), places=3)
                # Canonical CuttingRecord.layer_weight is the spread-level single source of truth
                # edited in Cutting & Anomaly Monitor; fall back to child layer_weight only when
                # spread.layer_weight is 0 (legacy/API spreads that set weight per layer).
                eff_weight = spread_weight if spread_weight > 0 else l_weight
                cut_kg = (l_count * eff_weight).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
                label = layer.color_name or ''
                for cid, (c_code, c_name) in model_colors.items():
                    if color_matches_label(c_code, c_name, label):
                        cut_by_key[(mid, cid)] = (cut_by_key[(mid, cid)] + cut_kg).quantize(Decimal('0.001'))
                        spread_hits_by_key[(mid, cid)] += 1
                        break
        else:
            # Legacy spread without child CuttingSpreadLayer rows
            l_count = Decimal(int(spread.layers_count or 0))
            if l_count <= 0 and spread_weight <= 0:
                continue
            cut_kg = (l_count * spread_weight).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
            raw_fc = str(spread.fabric_color or '').strip()
            parts = [p.strip() for p in raw_fc.split('+') if p.strip()] if '+' in raw_fc else [raw_fc]
            for label in parts:
                for cid, (c_code, c_name) in model_colors.items():
                    if color_matches_label(c_code, c_name, label):
                        cut_by_key[(mid, cid)] = (cut_by_key[(mid, cid)] + cut_kg).quantize(Decimal('0.001'))
                        spread_hits_by_key[(mid, cid)] += 1
                        break

    # 3.5) Bulk query: CuttingFabricDisposition rows (ONE batched query, zero N+1)
    trims_by_key = defaultdict(lambda: Decimal('0.000'))
    waste_by_key = defaultdict(lambda: Decimal('0.000'))
    dispositions_by_key = defaultdict(list)

    disp_qs = (
        CuttingFabricDisposition.objects.filter(model_id__in=clean_ids)
        .order_by('-created_at', '-id')
        .values(
            'id',
            'model_id',
            'fabric_color_id',
            'fabric_color__client_id',
            'disposition_type',
            'weight_kg',
            'note',
            'created_by',
            'created_at',
        )
    )
    for row in disp_qs:
        mid = row['model_id']
        cid = row['fabric_color_id']
        if not mid or not cid:
            continue
        w = max(Decimal('0.000'), to_dec(row['weight_kg'], Decimal('0'), places=3))
        dtype = str(row['disposition_type'] or '').strip()
        if dtype == 'trims_details':
            trims_by_key[(mid, cid)] = (trims_by_key[(mid, cid)] + w).quantize(Decimal('0.001'))
        elif dtype == 'cutting_waste':
            waste_by_key[(mid, cid)] = (waste_by_key[(mid, cid)] + w).quantize(Decimal('0.001'))
        dispositions_by_key[(mid, cid)].append({
            'id': row['id'],
            'model_id': mid,
            'fabric_color_id': row['fabric_color__client_id'] or str(cid),
            'fabric_color_pk': cid,
            'disposition_type': dtype,
            'disposition_type_label': CUTTING_DISPOSITION_TYPE_LABELS.get(dtype, dtype),
            'weight_kg': float(w),
            'note': row['note'] or '',
            'created_by': row['created_by'] or '',
            'created_at': row['created_at'].isoformat() if row['created_at'] else '',
        })

    # 4) Assemble final ledger dictionary
    all_keys = (
        set(planned_by_key.keys())
        | set(deducted_by_key.keys())
        | set(returned_by_key.keys())
        | set(defect_by_key.keys())
        | set(cut_by_key.keys())
        | set(dispositions_by_key.keys())
    )
    result = {}
    for key in all_keys:
        mid, cid = key
        planned = planned_by_key.get(key, Decimal('0.000'))
        deducted = deducted_by_key.get(key, Decimal('0.000'))
        returned = returned_by_key.get(key, Decimal('0.000'))
        defect = defect_by_key.get(key, Decimal('0.000'))
        raw_net = (deducted - returned - defect).quantize(Decimal('0.001'))
        actual_issued = max(Decimal('0.000'), raw_net).quantize(Decimal('0.001'))
        actual_cut = cut_by_key.get(key, Decimal('0.000'))
        trims_details = trims_by_key.get(key, Decimal('0.000'))
        cutting_waste = waste_by_key.get(key, Decimal('0.000'))
        closed_disposition = (trims_details + cutting_waste).quantize(Decimal('0.001'))
        returnable_surplus = max(
            Decimal('0.000'),
            actual_issued - actual_cut - closed_disposition,
        ).quantize(Decimal('0.001'))
        discrepancy = (planned - actual_issued).quantize(Decimal('0.001'))
        cut_minus_issued = (actual_cut - actual_issued).quantize(Decimal('0.001'))

        result[key] = {
            'model_id': mid,
            'color_id': cid,
            'planned_kg': planned,
            'actual_net_issued_kg': actual_issued,
            'raw_net_issued_kg': raw_net,
            'total_deducted_kg': deducted,
            'total_returned_kg': returned,
            'total_defect_kg': defect,
            'actual_cut_kg': actual_cut,
            'trims_details_kg': trims_details,
            'cutting_waste_kg': cutting_waste,
            'closed_disposition_kg': closed_disposition,
            'dispositions': list(dispositions_by_key.get(key, [])),
            'has_cutting_spreads': spread_hits_by_key.get(key, 0) > 0,
            'returnable_surplus_kg': returnable_surplus,
            'discrepancy_kg': discrepancy,
            'cut_minus_issued_kg': cut_minus_issued,
        }
    return result


def get_model_color_fabric_ledger(model: ModelItem, color_id: int) -> dict:
    """Returns ledger dict for a single (model, color_id) pair."""
    if not getattr(model, 'pk', None) or not color_id:
        return _empty_ledger_entry(getattr(model, 'pk', 0) or 0, int(color_id or 0))
    ledger = compute_fabric_ledger_for_models([model.pk], models_by_id={model.pk: model})
    return ledger.get((model.pk, int(color_id)), _empty_ledger_entry(model.pk, int(color_id)))


def _resolve_supplier_for_fabric(fabric):
    if fabric is None:
        return None
    supplier_id_ref = getattr(fabric, 'supplier_id_ref', None)
    if supplier_id_ref:
        from .serializers import resolve_by_id
        found = resolve_by_id(Supplier, supplier_id_ref)
        if found:
            return found
    supplier_name = str(getattr(fabric, 'supplier', None) or '').strip()
    if supplier_name:
        return Supplier.objects.filter(name__iexact=supplier_name).first()
    return None


def scan_historical_fabric_discrepancies() -> dict:
    """
    Scans all non-deleted models where fabrics have been issued to Cutting
    (status not in DESIGN_STAGES) and identifies every (model, fabric_color) row
    where abs(planned_kg - actual_issued_kg) >= 0.01 OR actual_cut_kg > actual_issued_kg + 0.01.
    Zero N+1 queries.
    """
    from .serializers import get_ext_id

    issued_models = list(
        ModelItem.objects.filter(is_deleted=False)
        .exclude(status__in=DESIGN_STAGES)
        .only('id', 'client_id', 'model_code', 'model_type', 'status')
    )
    if not issued_models:
        return {
            'rows': [],
            'summary': {
                'affected_models_count': 0,
                'affected_rows_count': 0,
                'total_under_deducted_kg': 0.0,
                'total_over_deducted_kg': 0.0,
                'design_mismatch_rows_count': 0,
                'cutting_mismatch_rows_count': 0,
                'design_under_deducted_kg': 0.0,
                'design_over_deducted_kg': 0.0,
                'cutting_over_issued_kg': 0.0,
            },
        }

    models_by_id = {m.pk: m for m in issued_models}
    ledger = compute_fabric_ledger_for_models(list(models_by_id.keys()), models_by_id=models_by_id)

    threshold = Decimal('0.01')
    matched_entries = []
    needed_color_ids = set()
    for (mid, cid), entry in ledger.items():
        disc = entry['discrepancy_kg']
        cut_gap = entry['cut_minus_issued_kg']
        if abs(disc) >= threshold or cut_gap > threshold:
            matched_entries.append(entry)
            needed_color_ids.add(cid)

    colors_by_id = {
        c.pk: c
        for c in FabricColor.objects.filter(pk__in=needed_color_ids).select_related('fabric')
    }

    rows = []
    affected_model_ids = set()
    total_under = Decimal('0.000')
    total_over = Decimal('0.000')
    design_mismatch_rows_count = 0
    cutting_mismatch_rows_count = 0
    design_under = Decimal('0.000')
    design_over = Decimal('0.000')
    cutting_over_issued = Decimal('0.000')

    for entry in matched_entries:
        mid = entry['model_id']
        cid = entry['color_id']
        model = models_by_id.get(mid)
        color = colors_by_id.get(cid)
        if not model or not color:
            continue
        affected_model_ids.add(mid)
        disc = entry['discrepancy_kg']
        cut_gap = entry['cut_minus_issued_kg']
        has_design_mismatch = abs(disc) >= threshold
        has_cutting_mismatch = cut_gap > threshold
        discrepancy_sources = []
        if has_design_mismatch:
            discrepancy_sources.append('design')
            design_mismatch_rows_count += 1
            if disc > Decimal('0'):
                design_under += disc
            elif disc < Decimal('0'):
                design_over += abs(disc)
        if has_cutting_mismatch:
            discrepancy_sources.append('cutting')
            cutting_mismatch_rows_count += 1
            cutting_over_issued += cut_gap

        if disc > Decimal('0'):
            total_under += disc
        elif disc < Decimal('0'):
            total_over += abs(disc)
        elif cut_gap > Decimal('0'):
            total_under += cut_gap

        fabric = color.fabric
        remaining_kg = to_dec(color.quantity, Decimal('0'), places=3)
        planned_kg = entry['planned_kg']
        actual_issued_kg = entry['actual_net_issued_kg']
        actual_cut_kg = entry['actual_cut_kg']

        rows.append({
            'model_id': get_ext_id(model),
            'model_pk': model.pk,
            'model_code': model.model_code or '',
            'model_type': model.model_type or '',
            'model_status': model.status or '',
            'fabric_color_id': get_ext_id(color),
            'fabric_color_pk': color.pk,
            'fabric_name': fabric.name if fabric else '',
            'color_code': color.color_code or '',
            'color_name': color.color_name or '',
            'hex_code': color.hex_code or '#64748b',
            'unit': (fabric.unit if fabric and fabric.unit else 'كجم'),
            'fabric_remaining_kg': float(remaining_kg),
            'planned_kg': float(planned_kg),
            'actual_issued_kg': float(actual_issued_kg),
            'actual_cut_kg': float(actual_cut_kg),
            # Explicit discrepancy breakdown:
            # - discrepancy_kg / design_vs_issued_diff_kg = planned_kg - actual_issued_kg
            # - cut_minus_issued_kg / cut_vs_issued_diff_kg = actual_cut_kg - actual_issued_kg
            'discrepancy_kg': float(disc),
            'design_vs_issued_diff_kg': float(disc),
            'cut_minus_issued_kg': float(cut_gap),
            'cut_vs_issued_diff_kg': float(cut_gap),
            'has_design_mismatch': has_design_mismatch,
            'has_cutting_mismatch': has_cutting_mismatch,
            'discrepancy_sources': discrepancy_sources,
            'returnable_surplus_kg': float(entry['returnable_surplus_kg']),
            'can_sync_to_actual_cut': actual_cut_kg > Decimal('0'),
            'sync_to_planned_delta_kg': float((planned_kg - actual_issued_kg).quantize(Decimal('0.001'))),
            'sync_to_actual_cut_delta_kg': (
                float((actual_cut_kg - actual_issued_kg).quantize(Decimal('0.001')))
                if actual_cut_kg > Decimal('0')
                else 0.0
            ),
            '_sort_magnitude': float(max(abs(disc), max(Decimal('0'), cut_gap))),
        })

    rows.sort(key=lambda r: (-r['_sort_magnitude'], r['model_code'], r['color_code']))
    for r in rows:
        r.pop('_sort_magnitude', None)

    return {
        'rows': rows,
        'summary': {
            'affected_models_count': len(affected_model_ids),
            'affected_rows_count': len(rows),
            'total_under_deducted_kg': float(total_under.quantize(Decimal('0.001'))),
            'total_over_deducted_kg': float(total_over.quantize(Decimal('0.001'))),
            'design_mismatch_rows_count': design_mismatch_rows_count,
            'cutting_mismatch_rows_count': cutting_mismatch_rows_count,
            'design_under_deducted_kg': float(design_under.quantize(Decimal('0.001'))),
            'design_over_deducted_kg': float(design_over.quantize(Decimal('0.001'))),
            'cutting_over_issued_kg': float(cutting_over_issued.quantize(Decimal('0.001'))),
        },
    }


def _format_fabric_color_label(color) -> str:
    if color is None:
        return ''
    fabric = getattr(color, 'fabric', None)
    fabric_name = str(getattr(fabric, 'name', '') or '').strip()
    color_code = str(getattr(color, 'color_code', '') or '').strip()
    color_name = str(getattr(color, 'color_name', '') or '').strip()
    base = f'{fabric_name} - {color_code}' if (fabric_name and color_code) else (fabric_name or color_code)
    return f'{base} ({color_name})' if color_name else base


def reconcile_historical_fabric_discrepancy(
    *,
    model_ref,
    fabric_color_ref,
    mode: str,
    note: str = '',
    profile=None,
    request=None,
    bump_cache: bool = True,
) -> dict:
    """
    Atomically reconciles a historical discrepancy for (model, fabric_color):
    - mode == 'sync_to_planned': keeps planned_kg as-is, creates FabricTransaction for
      delta = planned_kg - actual_issued_kg, adjusts FabricColor.quantity.
    - mode == 'sync_to_actual_cut': requires actual_cut_kg > 0, updates ModelRequirement
      planned weights so total == actual_cut_kg AND creates FabricTransaction for
      delta = actual_cut_kg - actual_issued_kg so planned == issued == cut.

    Runs inside suppress_anomaly_recording() + transaction.atomic() + select_for_update(of=('self',))
    and records an AuditLog(..., include_sudo=True).
    """
    from .serializers import get_ext_id, resolve_by_id
    from .services_anomaly import suppress_anomaly_recording
    from .services_pipeline import sync_reserved_quantities

    clean_mode = str(mode or '').strip().lower()
    if clean_mode not in ('sync_to_planned', 'sync_to_actual_cut'):
        raise ValueError('وضع التسوية غير صالح؛ يجب اختيار sync_to_planned أو sync_to_actual_cut.')

    target_model = resolve_by_id(ModelItem, model_ref)
    if target_model is None or target_model.is_deleted:
        raise ValueError('الموديل غير موجود أو محذوف.')
    target_color = resolve_by_id(FabricColor, fabric_color_ref)
    if target_color is None:
        raise ValueError('لون القماش غير موجود.')

    actor_name = (
        str(getattr(profile, 'real_name', '') or '').strip()
        or str(getattr(profile, 'username', '') or '').strip()
        or 'مدير النظام'
    )
    clean_note = str(note or '').strip()
    now_str = timezone.now().strftime('%Y-%m-%d %H:%M')

    with suppress_anomaly_recording():
        with transaction.atomic():
            model = ModelItem.objects.select_for_update(of=('self',)).get(pk=target_model.pk)
            if model.status in DESIGN_STAGES:
                raise ValueError('لا يمكن تسوية موديل ما زال في مرحلة التصميم ولم يُصرف قماشه بعد.')

            color = FabricColor.objects.select_for_update(of=('self',)).get(pk=target_color.pk)
            fabric = color.fabric
            reqs = list(
                ModelRequirement.objects.select_for_update(of=('self',))
                .filter(model=model, color=color)
                .order_by('pk')
            )

            ledger = get_model_color_fabric_ledger(model, color.pk)
            planned_before = ledger['planned_kg']
            issued_before = ledger['actual_net_issued_kg']
            actual_cut = ledger['actual_cut_kg']
            stock_before = to_dec(color.quantity, Decimal('0'), places=3)
            unit_lbl = (fabric.unit if fabric and fabric.unit else 'كجم')
            color_label = _format_fabric_color_label(color)

            if clean_mode == 'sync_to_planned':
                target_kg = planned_before
                delta_kg = (planned_before - issued_before).quantize(Decimal('0.001'))
                if abs(delta_kg) < Decimal('0.001'):
                    raise ValueError('لا يوجد فرق بين وزن التصميم والمصروف الفعلي لهذا البند.')
                if delta_kg < 0 and planned_before + Decimal('0.0005') < actual_cut:
                    raise ValueError(
                        f'لا يمكن تسوية البند على رقم التصميم ({fmt_dec(planned_before)} {unit_lbl}) '
                        f'لأنه أقل من المقصوص فعلياً في الفرشات ({fmt_dec(actual_cut)} {unit_lbl}). '
                        f'استخدم خيار التسوية على المقصوص الفعلي.'
                    )
                planned_after = planned_before
                mode_label_ar = 'تسوية على رقم التصميم'
            else:
                if actual_cut <= Decimal('0'):
                    raise ValueError('لا يمكن التسوية على المقصوص الفعلي لعدم وجود فرشات قص مسجلة لهذا اللون.')
                target_kg = actual_cut
                delta_kg = (actual_cut - issued_before).quantize(Decimal('0.001'))
                planned_after = actual_cut
                mode_label_ar = 'تسوية على المقصوص الفعلي'

                # Update ModelRequirement planned weights to sum cleanly to actual_cut
                if len(reqs) == 1:
                    reqs[0].planned_quantity = float(actual_cut)
                    reqs[0].save(update_fields=['planned_quantity'])
                elif len(reqs) > 1:
                    total_old = sum((to_dec(r.planned_quantity, Decimal('0'), places=3) for r in reqs), Decimal('0'))
                    remaining_to_assign = actual_cut
                    for idx, req_obj in enumerate(reqs):
                        if idx == len(reqs) - 1:
                            assigned = max(Decimal('0'), remaining_to_assign).quantize(Decimal('0.001'))
                        elif total_old > 0:
                            share = (
                                to_dec(req_obj.planned_quantity, Decimal('0'), places=3) / total_old
                            ) * actual_cut
                            assigned = share.quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
                            remaining_to_assign -= assigned
                        else:
                            assigned = actual_cut if idx == 0 else Decimal('0')
                            remaining_to_assign -= assigned
                        req_obj.planned_quantity = float(assigned)
                        req_obj.save(update_fields=['planned_quantity'])
                else:
                    ModelRequirement.objects.create(
                        model=model,
                        color=color,
                        part_name='تسوية قص فعلي',
                        planned_quantity=float(actual_cut),
                        unit_price_snapshot=color.price_per_unit or 0,
                    )

            txn = None
            stock_after = stock_before
            if delta_kg > Decimal('0'):
                if stock_before + Decimal('0.0005') < delta_kg:
                    raise ValueError(
                        f'رصيد القماش ({color_label}) غير كافٍ للتسوية: '
                        f'المتاح بالمخزن {fmt_dec(stock_before)} {unit_lbl}، '
                        f'والمطلوب خصم فرق {fmt_dec(delta_kg)} {unit_lbl}.'
                    )
                stock_after = max(Decimal('0'), (stock_before - delta_kg).quantize(Decimal('0.001')))
                color.quantity = float(stock_after)
                color.save(update_fields=['quantity'])
                txn_note = (
                    f'تسوية فرق قماش تاريخي ({mode_label_ar}) للموديل {model.model_code} — '
                    f'خصم فرق +{fmt_dec(delta_kg)} {unit_lbl} '
                    f'(المصروف: {fmt_dec(issued_before)} → {fmt_dec(target_kg)} {unit_lbl})'
                )
                if clean_note:
                    txn_note += f' | {clean_note}'
                txn = FabricTransaction.objects.create(
                    color=color,
                    fabric=fabric,
                    model=model,
                    model_code_ref=model.model_code,
                    notes=txn_note,
                    operation='deduct',
                    amount=float(delta_kg),
                    unit_price_snapshot=color.price_per_unit or 0,
                    supplier=_resolve_supplier_for_fabric(fabric),
                    timestamp=now_str,
                )
            elif delta_kg < Decimal('0'):
                refund_amt = abs(delta_kg).quantize(Decimal('0.001'))
                stock_after = (stock_before + refund_amt).quantize(Decimal('0.001'))
                color.quantity = float(stock_after)
                color.save(update_fields=['quantity'])
                txn_note = (
                    f'تسوية فرق قماش تاريخي ({mode_label_ar}) للموديل {model.model_code} — '
                    f'إرجاع فرق +{fmt_dec(refund_amt)} {unit_lbl} '
                    f'(المصروف: {fmt_dec(issued_before)} → {fmt_dec(target_kg)} {unit_lbl})'
                )
                if clean_note:
                    txn_note += f' | {clean_note}'
                txn = FabricTransaction.objects.create(
                    color=color,
                    fabric=fabric,
                    model=model,
                    model_code_ref=model.model_code,
                    notes=txn_note,
                    operation='add',
                    amount=float(refund_amt),
                    unit_price_snapshot=color.price_per_unit or 0,
                    supplier=_resolve_supplier_for_fabric(fabric),
                    timestamp=now_str,
                )

            updated_ledger = get_model_color_fabric_ledger(model, color.pk)
            sync_reserved_quantities()

            tl_note = (
                f'تسوية فرق قماش تاريخي ({mode_label_ar}) للون {color_label} بواسطة {actor_name}: '
                f'المخطط {fmt_dec(planned_before)} → {fmt_dec(planned_after)} {unit_lbl} | '
                f'المصروف الفعلي {fmt_dec(issued_before)} → {fmt_dec(updated_ledger["actual_net_issued_kg"])} {unit_lbl} | '
                f'رصيد المخزن {fmt_dec(stock_before)} → {fmt_dec(stock_after)} {unit_lbl}'
            )
            if clean_note:
                tl_note += f' | ملاحظة: {clean_note}'

            ModelTimeline.objects.create(
                model=model,
                stage=model.status,
                title=f'رقابة الخامات: {mode_label_ar}',
                notes=tl_note,
                user=actor_name,
                timestamp_str=now_str,
                details={
                    'phase_type': 'fabric_ledger_reconcile',
                    'mode': clean_mode,
                    'color_id': get_ext_id(color),
                    'color_code': color.color_code,
                    'planned_before_kg': float(planned_before),
                    'planned_after_kg': float(planned_after),
                    'issued_before_kg': float(issued_before),
                    'issued_after_kg': float(updated_ledger['actual_net_issued_kg']),
                    'actual_cut_kg': float(actual_cut),
                    'delta_kg': float(delta_kg),
                    'stock_before_kg': float(stock_before),
                    'stock_after_kg': float(stock_after),
                    'note': clean_note,
                },
            )

            log_action(
                request,
                section='رقابة الخامات والانحرافات',
                action_type='fabric_ledger_reconcile',
                target_name=f'{model.model_code} — {color_label}',
                details=tl_note,
                changes=[
                    {'field': 'mode', 'label': 'وضع التسوية', 'old': '—', 'new': mode_label_ar},
                    {
                        'field': 'planned_kg',
                        'label': 'المخطط بالتصميم',
                        'old': f'{fmt_dec(planned_before)} {unit_lbl}',
                        'new': f'{fmt_dec(planned_after)} {unit_lbl}',
                    },
                    {
                        'field': 'actual_issued_kg',
                        'label': 'المصروف الفعلي من المخزن',
                        'old': f'{fmt_dec(issued_before)} {unit_lbl}',
                        'new': f'{fmt_dec(updated_ledger["actual_net_issued_kg"])} {unit_lbl}',
                    },
                    {
                        'field': 'warehouse_stock',
                        'label': f'رصيد المخزن ({color_label})',
                        'old': f'{fmt_dec(stock_before)} {unit_lbl}',
                        'new': f'{fmt_dec(stock_after)} {unit_lbl}',
                    },
                ],
                user=profile,
                include_sudo=True,
            )

    if bump_cache:
        bump_cache_version('state', 'notifications')
    return {
        'status': 'reconciled',
        'mode': clean_mode,
        'model_id': get_ext_id(model),
        'model_code': model.model_code,
        'fabric_color_id': get_ext_id(color),
        'color_code': color.color_code,
        'fabric_label': color_label,
        'delta_kg': float(delta_kg),
        'planned_kg': float(updated_ledger['planned_kg']),
        'actual_issued_kg': float(updated_ledger['actual_net_issued_kg']),
        'actual_cut_kg': float(updated_ledger['actual_cut_kg']),
        'discrepancy_kg': float(updated_ledger['discrepancy_kg']),
        'returnable_surplus_kg': float(updated_ledger['returnable_surplus_kg']),
        'warehouse_stock_before_kg': float(stock_before),
        'warehouse_stock_after_kg': float(stock_after),
        'stock_delta_kg': float((stock_after - stock_before).quantize(Decimal('0.001'))),
        'transaction_id': get_ext_id(txn) if txn else None,
    }


def reconcile_historical_fabric_discrepancies_batch(
    items,
    mode: str,
    actor=None,
    note: str = '',
    *,
    request=None,
) -> dict:
    """
    Batch-reconciles a list of {model_id, fabric_color_id} items with per-row atomic isolation.

    Reuses `reconcile_historical_fabric_discrepancy(...)` inside each row's own
    `transaction.atomic()` + `select_for_update(of=('self',))` + `suppress_anomaly_recording()`
    + `AuditLog(..., include_sudo=True)`. If any row violates a safety guard (stock shortage,
    planned_kg < actual_cut_kg, actual_cut_kg <= 0, etc.), ONLY that row is rolled back and
    recorded in `skipped` with its exact Arabic error message while valid rows continue cleanly.
    """
    from .serializers import get_ext_id, resolve_by_id

    clean_mode = str(mode or '').strip().lower()
    if clean_mode not in ('sync_to_planned', 'sync_to_actual_cut'):
        raise ValueError('وضع التسوية غير صالح؛ يجب اختيار sync_to_planned أو sync_to_actual_cut.')
    if not isinstance(items, (list, tuple)) or len(items) == 0:
        raise ValueError('يجب تحديد بند واحد على الأقل للتسوية الجماعية.')

    reconciled = []
    skipped = []
    total_deducted = Decimal('0.000')
    total_refunded = Decimal('0.000')

    for raw_item in items:
        if not isinstance(raw_item, dict):
            skipped.append({
                'model_id': '',
                'model_code': '',
                'fabric_color_id': '',
                'fabric_label': '',
                'reason': 'صيغة البند غير صالحة.',
            })
            continue

        model_ref = raw_item.get('model_id') if 'model_id' in raw_item else raw_item.get('modelId')
        color_ref = (
            raw_item.get('fabric_color_id')
            if 'fabric_color_id' in raw_item
            else (
                raw_item.get('fabricColorId')
                if 'fabricColorId' in raw_item
                else raw_item.get('color_id')
            )
        )

        if not model_ref or not color_ref:
            skipped.append({
                'model_id': str(model_ref or ''),
                'model_code': '',
                'fabric_color_id': str(color_ref or ''),
                'fabric_label': '',
                'reason': 'يجب تحديد الموديل ولون القماش المطلوب تسويتهما.',
            })
            continue

        try:
            res = reconcile_historical_fabric_discrepancy(
                model_ref=model_ref,
                fabric_color_ref=color_ref,
                mode=clean_mode,
                note=note,
                profile=actor,
                request=request,
                bump_cache=False,
            )
        except Exception as exc:
            reason = str(exc).strip() or 'تعذر تسوية هذا البند بسبب مانع مخزني أو بيانات غير متطابقة.'
            resolved_model = resolve_by_id(ModelItem, model_ref)
            resolved_color = resolve_by_id(FabricColor, color_ref)
            skipped.append({
                'model_id': get_ext_id(resolved_model) if resolved_model is not None else str(model_ref),
                'model_code': (resolved_model.model_code or '') if resolved_model is not None else '',
                'fabric_color_id': get_ext_id(resolved_color) if resolved_color is not None else str(color_ref),
                'fabric_label': _format_fabric_color_label(resolved_color),
                'reason': reason,
            })
            continue

        delta_dec = to_dec(res.get('delta_kg'), Decimal('0'), places=3)
        if delta_dec > Decimal('0'):
            total_deducted = (total_deducted + delta_dec).quantize(Decimal('0.001'))
        elif delta_dec < Decimal('0'):
            total_refunded = (total_refunded + abs(delta_dec)).quantize(Decimal('0.001'))

        reconciled.append({
            'model_id': res['model_id'],
            'model_code': res['model_code'],
            'fabric_color_id': res['fabric_color_id'],
            'fabric_label': res['fabric_label'],
            'delta_kg': float(delta_dec),
            'new_issued_kg': res['actual_issued_kg'],
        })

    if reconciled:
        bump_cache_version('state', 'notifications')

    return {
        'mode': clean_mode,
        'reconciled_count': len(reconciled),
        'skipped_count': len(skipped),
        'total_deducted_kg': fmt_dec(total_deducted),
        'total_refunded_kg': fmt_dec(total_refunded),
        'reconciled': reconciled,
        'skipped': skipped,
    }
