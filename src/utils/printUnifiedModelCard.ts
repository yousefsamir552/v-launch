/**
 * طباعة «بطاقة الموديل الشاملة» (صفحة A4 واحدة مضغوطة — Single-Page A4) —
 * عزل طباعة أبيض وأسود نقي (#ffffff / #000000)، QR محلي بصيغة SVG، وصورة الموديل الأصلية 100%،
 * مع بيانات تشغيلية حقيقية 100% (بدون أي أرقام مختلقة في الفرز والجودة) وهيكلة كاملة للقطع الفرعية.
 */
import type {
  AssemblyStageRecord,
  CuttingRecord,
  DesignModel,
  Fabric,
  FabricColor,
  FinishingRecord,
  GarmentPart,
  ModelAccessory,
  ModelRequirement,
  ModelSecondaryRequirement,
  PackagingRequirement,
  PartStage,
  PrintDispatch,
  QCRecord,
  SewingDispatch
} from '../types';
import { PART_STAGE_LABELS, getPartLabel } from '../types';
import { modelPackagingPieces } from './packagingMaterials';
import { buildModelQrUrl } from './qrCode';
import { toLatinDigits } from './latinDigits';
import {
  buildFabricLedgerRows,
  buildTruthfulQcRows,
  formatDetailedPieceLabel,
  getCardModelParts
} from './unifiedModelCardHelpers';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  safeImageSrc
} from './printShared';

export interface UnifiedModelCardPrintOptions {
  siteName?: string;
  logo?: string;
  subBrand?: SubBrandPrintIdentity | null;
  model: DesignModel;
  sizeCategoryName?: string;
  sizes?: string[];
  colors?: string[];
  cuttingRecords: CuttingRecord[];
  requirements: ModelRequirement[];
  accessories?: ModelAccessory[];
  fabrics: Fabric[];
  fabricColors: FabricColor[];
  printDispatches: PrintDispatch[];
  sewingDispatches: SewingDispatch[];
  qcRecords: QCRecord[];
  finishingRecords: FinishingRecord[];
  assemblyStageRecords: AssemblyStageRecord[];
  packagingRequirement?: PackagingRequirement | null;
  secondaryRequirement?: ModelSecondaryRequirement | null;
  partStages?: Partial<Record<GarmentPart, PartStage>>;
}

const fmtInt = (val: unknown): string => {
  const n = Number(val || 0);
  return toLatinDigits(Math.round(Number.isFinite(n) ? n : 0).toLocaleString('en-US'));
};

const fmtNum = (val: unknown): string => {
  const n = Number(val || 0);
  return toLatinDigits(
    (Number.isFinite(n) ? Number(n.toFixed(3)) : 0).toLocaleString('en-US', {
      maximumFractionDigits: 3
    })
  );
};

const fmtDate = (val?: string | null): string =>
  val ? toLatinDigits(String(val).slice(0, 10)) : '—';

const secondaryStatusLabel = (status?: string | null): string => {
  if (status === 'received') return 'تم الاستلام';
  if (status === 'in_progress') return 'قيد التنفيذ';
  return 'لم يبدأ';
};

export const printUnifiedModelCard = (opts: UnifiedModelCardPrintOptions): void => {
  const {
    siteName = 'مصنع الملابس الجاهزة',
    logo,
    model,
    sizeCategoryName = '—',
    sizes = [],
    colors = [],
    cuttingRecords,
    requirements,
    accessories = model.accessories || [],
    fabrics,
    fabricColors,
    printDispatches,
    sewingDispatches,
    qcRecords,
    finishingRecords,
    assemblyStageRecords,
    packagingRequirement,
    secondaryRequirement,
    partStages
  } = opts;

  const isCustomRouting = model.routing_mode === 'custom';
  const parts = getCardModelParts(model);
  const expectedSets = modelPackagingPieces(model);
  const totalCut = Number(model.total_cut_pieces || model.actual_cut_count || 0);
  const imageSrc = safeImageSrc(model.image);

  // 1) خط السير الحي وحالة كل قطعة حالياً
  const liveStageItems: string[] = [];
  if (isCustomRouting && model.routing_live_tracker) {
    const tracker = model.routing_live_tracker;
    (tracker.groups || []).forEach((grp) => {
      const pieceSummaries = (grp.pieces || []).map((p) => {
        const lbl = formatDetailedPieceLabel({
          model,
          pieceName: p.piece_name,
          groupName: grp.group_name,
          routingPieceId: p.piece_id,
          routingGroupId: grp.group_id
        });
        const ws = p.active_workshop ? ` (${p.active_workshop})` : '';
        return `${lbl}: ${p.current_step_label || p.current_stage_label}${ws}`;
      });
      if (pieceSummaries.length) {
        liveStageItems.push(...pieceSummaries);
      }
    });
    (tracker.standalone_pieces || []).forEach((p) => {
      const ws = p.active_workshop ? ` (${p.active_workshop})` : '';
      liveStageItems.push(`${p.piece_name}: ${p.current_step_label || p.current_stage_label}${ws}`);
    });
  } else {
    const resolvedStages = partStages || model.part_stages || {};
    parts.forEach((part) => {
      const st = resolvedStages[part];
      const lbl = st ? PART_STAGE_LABELS[st] || st : model.status || '—';
      liveStageItems.push(`${getPartLabel(part)}: ${lbl}`);
    });
  }

  // 2) القماش، الفرشات، القص، وإقفال متبقي القماش
  const cutRows =
    isCustomRouting &&
    Array.isArray(model.routing_cutting_units) &&
    model.routing_cutting_units.length > 0
      ? model.routing_cutting_units
          .map((unit) => {
            const unitRecs = cuttingRecords.filter((r) => {
              if (r.is_sub_cut ?? r.isSubCut) return false;
              const rGrp = r.routing_group_id ?? r.routingGroupId;
              const rPiece = r.routing_piece_id ?? r.routingPieceId;
              if (unit.routing_group_id != null && rGrp != null) {
                return Number(rGrp) === Number(unit.routing_group_id);
              }
              return unit.routing_piece_id != null && Number(rPiece) === Number(unit.routing_piece_id);
            });
            const layersSum = unitRecs.reduce((s, r) => s + Number(r.layers_count || 0), 0);
            const weightSum = unitRecs.reduce((s, r) => s + Number(r.layer_weight || 0), 0);
            const lastDate = unitRecs[unitRecs.length - 1]?.created_at || model.cut_at;
            const cutter = unitRecs.find((r) => r.cutter_name)?.cutter_name || model.cutter_name || '—';
            const spreader =
              unitRecs.find((r) => r.spreader_name)?.spreader_name || model.spreader_name || '—';
            const subNames = unit.piece_names?.length ? ` (${unit.piece_names.join('، ')})` : '';
            return `<tr>
              <td><strong>${escapeHtml(unit.name)}</strong>${escapeHtml(subNames)}</td>
              <td class="num"><strong>${fmtInt(unit.cut_pieces)}</strong></td>
              <td class="num">${fmtInt(unit.spreads_count)} / ${fmtInt(layersSum)}</td>
              <td class="num">${weightSum > 0 ? `${fmtNum(weightSum)} كجم` : '—'}</td>
              <td>${escapeHtml(cutter)}</td>
              <td>${escapeHtml(spreader)}</td>
              <td class="num">${fmtDate(lastDate)}</td>
            </tr>`;
          })
          .join('')
      : parts
          .map((part) => {
            const partRecords = cuttingRecords.filter(
              (r) => ((r.part_type || r.part || 'shirt') as string) === part && !(r.is_sub_cut ?? r.isSubCut)
            );
            const cutQty =
              Number(model.cut_summary?.[part] || 0) ||
              partRecords.reduce((s, r) => s + Number(r.pieces_count || r.cut_pieces || 0), 0);
            const layersSum = partRecords.reduce((s, r) => s + Number(r.layers_count || 0), 0);
            const weightSum = partRecords.reduce((s, r) => s + Number(r.layer_weight || 0), 0);
            const lastDate = partRecords[partRecords.length - 1]?.created_at || model.cut_at;
            const cutter =
              partRecords.find((r) => r.cutter_name)?.cutter_name || model.cutter_name || '—';
            const spreader =
              partRecords.find((r) => r.spreader_name)?.spreader_name || model.spreader_name || '—';
            return `<tr>
              <td><strong>${escapeHtml(getPartLabel(part))}</strong></td>
              <td class="num"><strong>${fmtInt(cutQty)}</strong></td>
              <td class="num">${fmtInt(partRecords.length)} / ${fmtInt(layersSum)}</td>
              <td class="num">${weightSum > 0 ? `${fmtNum(weightSum)} كجم` : '—'}</td>
              <td>${escapeHtml(cutter)}</td>
              <td>${escapeHtml(spreader)}</td>
              <td class="num">${fmtDate(lastDate)}</td>
            </tr>`;
          })
          .join('');

  const fabricLedgerRows = buildFabricLedgerRows(requirements, fabricColors, fabrics);
  const fabricSummaryParts = fabricLedgerRows.map((row) => {
    const dispParts: string[] = [];
    if (row.actualIssuedKg > 0) dispParts.push(`مصروف ${fmtNum(row.actualIssuedKg)}`);
    if (row.actualCutKg > 0) dispParts.push(`مقصوص ${fmtNum(row.actualCutKg)}`);
    if (row.trimsDetailsKg > 0) dispParts.push(`شرايط/تفاصيل ${fmtNum(row.trimsDetailsKg)}`);
    if (row.cuttingWasteKg > 0) dispParts.push(`هالك ${fmtNum(row.cuttingWasteKg)}`);
    if (row.returnableSurplusKg > 0) dispParts.push(`مرتجع/فائض ${fmtNum(row.returnableSurplusKg)}`);
    const detailStr = dispParts.length ? ` [${dispParts.join(' | ')}]` : '';
    return `${row.fabricName} (${row.colorName}): ${fmtNum(row.plannedQty)} ${row.unit}${detailStr}`;
  });

  // 3) الإكسسوارات وحالة تأكيد الجاهزية للمكن
  const issuedAccCount = accessories.filter((a) => a.is_issued).length;
  const readinessLabel = model.accessories_ready_for_sewing
    ? `مؤكدة للمكن ✓${model.accessories_ready_confirmed_by ? ` (${model.accessories_ready_confirmed_by})` : ''}`
    : model.entered_sewing_without_accessories_confirmation
    ? 'تجاوز بوابة الإكسسوارات (دخل المكن بدون تأكيد)'
    : 'غير مؤكدة للمكن بعد';
  const accessoriesLine = accessories.length
    ? accessories
        .map(
          (a) =>
            `${a.accessory_name || a.accessory_code || '—'} (${fmtNum(a.issued_quantity || 0)}/${fmtNum(a.planned_quantity || 0)} ${a.unit || ''} — ${a.is_issued ? 'مصروف' : 'غير مصروف'})`
        )
        .join(' • ')
    : 'لا توجد إكسسوارات مسجلة لهذا الموديل.';

  // 4) المطابع والتطريز (بالتفصيل لكل قطعة فرعية ودورة)
  const printCycleCountsByPiece = new Map<string, Set<number>>();
  printDispatches.forEach((d) => {
    const pid = String(d.routing_piece_id ?? d.routingPieceId ?? d.piece_type ?? 'shirt');
    const set = printCycleCountsByPiece.get(pid) || new Set<number>();
    set.add(Math.max(1, Number(d.cycle_number ?? d.cycleNumber ?? 1)));
    printCycleCountsByPiece.set(pid, set);
  });

  const printRows = printDispatches.length
    ? printDispatches
        .map((d) => {
          const sent = Number(d.pieces_count || 0);
          const st = String(d.status || '');
          const isFinalReceived = st === 'تم الاستلام بالمصنع' || st === 'تم الاستلام';
          const rec = isFinalReceived
            ? Number(d.received_pieces ?? sent)
            : Number(d.received_pieces || 0);
          const remainingOrShortage = isFinalReceived
            ? Math.max(0, sent - rec)
            : Math.max(0, sent - rec);
          const pid = String(d.routing_piece_id ?? d.routingPieceId ?? d.piece_type ?? 'shirt');
          const hasMultiCycles = (printCycleCountsByPiece.get(pid)?.size || 0) > 1;
          const pieceLabel = formatDetailedPieceLabel({
            model,
            pieceName: d.routing_piece_name,
            groupName: d.routing_group_name,
            pieceLabel: d.piece_label,
            partType: d.piece_type,
            routingPieceId: d.routing_piece_id ?? d.routingPieceId,
            routingGroupId: d.routing_group_id ?? d.routingGroupId,
            cycleNumber: d.cycle_number ?? d.cycleNumber,
            showCycle: hasMultiCycles
          });
          const typeAndLocation = [d.print_type, d.print_location]
            .map((v) => String(v || '').trim())
            .filter(Boolean)
            .join(' • ');
          return `<tr>
            <td><strong>${escapeHtml(pieceLabel)}</strong></td>
            <td><strong>${escapeHtml(d.shop_name || '—')}</strong>${typeAndLocation ? `<br/><span class="sub">${escapeHtml(typeAndLocation)}</span>` : ''}</td>
            <td class="num">${fmtInt(sent)}</td>
            <td class="num">${fmtInt(rec)}</td>
            <td class="num">${isFinalReceived ? fmtInt(remainingOrShortage) : `متبقي ${fmtInt(remainingOrShortage)}`}</td>
            <td class="num">${fmtDate(d.dispatched_at)}</td>
            <td class="num">${fmtDate(d.received_at || d.expected_delivery_date)}</td>
            <td>${escapeHtml(d.status)}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="8" class="muted">لا توجد تشغيلات مطابع أو تطريز مسجّلة لهذا الموديل.</td></tr>`;

  // 5) المكن والخياطة
  const sewingRows = sewingDispatches.length
    ? sewingDispatches
        .map((d) => {
          const sent = Number(d.pieces_count || 0);
          const isFinalReceived = d.status === 'تم الاستلام';
          const rec = isFinalReceived
            ? Number(d.received_pieces ?? sent)
            : Number(d.received_pieces || 0);
          const remainingOrShortage = Math.max(0, sent - rec);
          const pieceLabel = formatDetailedPieceLabel({
            model,
            pieceName: d.routing_piece_name,
            groupName: d.routing_group_name,
            pieceLabel: d.piece_label,
            partType: d.piece_type,
            routingPieceId: d.routing_piece_id ?? d.routingPieceId,
            routingGroupId: d.routing_group_id ?? d.routingGroupId
          });
          return `<tr>
            <td><strong>${escapeHtml(pieceLabel)}</strong></td>
            <td>${escapeHtml(d.workshop_name || '—')}</td>
            <td class="num">${fmtInt(sent)}</td>
            <td class="num">${fmtInt(rec)}</td>
            <td class="num">${isFinalReceived ? fmtInt(remainingOrShortage) : `متبقي ${fmtInt(remainingOrShortage)}`}</td>
            <td class="num">${fmtDate(d.dispatched_at)}</td>
            <td class="num">${fmtDate(d.received_at || d.expected_delivery_date)}</td>
            <td>${escapeHtml(d.status)}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="8" class="muted">لا توجد تشغيلات مكن أو خياطة مسجّلة لهذا الموديل.</td></tr>`;

  // 6) الفرز والجودة والهوالك (100% أرقام حقيقية فقط أو حالة عدم العد بوضوح)
  const truthfulQcRows = buildTruthfulQcRows({
    model,
    cuttingRecords,
    printDispatches,
    sewingDispatches,
    qcRecords,
    partStages
  });
  const qcRows = truthfulQcRows.length
    ? truthfulQcRows
        .map((row) => {
          if (row.hasActualCount) {
            return `<tr>
              <td><strong>${escapeHtml(row.stageLabel)}</strong></td>
              <td>${escapeHtml(row.pieceLabel)}</td>
              <td class="num"><strong>${fmtInt(row.good)}</strong></td>
              <td class="num">${fmtInt(row.defect)}</td>
              <td class="num">${row.shortage === null ? '—' : fmtInt(row.shortage)}</td>
            </tr>`;
          }
          return `<tr>
            <td><strong>${escapeHtml(row.stageLabel)}</strong></td>
            <td>${escapeHtml(row.pieceLabel)}</td>
            <td colspan="3" class="muted">${escapeHtml(row.statusText || '— (لم يُعدّ بعد)')}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="5" class="muted">لا توجد قطع معرفة للفرز.</td></tr>`;

  // 7) التشطيب والمكواة والتعبئة والدَست والمتطلبات الثانوية ومخزن الإنتاج التام
  const assemblyRows: string[] = [];
  finishingRecords.forEach((rec) => {
    const finLabel = formatDetailedPieceLabel({
      model,
      pieceLabel: rec.piece_label,
      partType: rec.part_type,
      routingGroupId: rec.routing_group_id,
      routingPieceId: rec.routing_piece_id
    });
    const finQty = Number(rec.pieces_count || expectedSets || 0);
    assemblyRows.push(`<tr>
      <td><strong>التشطيب</strong> (${escapeHtml(finLabel)})</td>
      <td>${escapeHtml(rec.vendor_name || '—')}</td>
      <td class="num">${fmtInt(finQty)}</td>
      <td class="num">${rec.is_received ? fmtInt(finQty) : '—'}</td>
      <td class="num">0</td>
      <td class="num">${fmtDate(rec.entry_date)}</td>
      <td class="num">${fmtDate(rec.actual_exit_date || rec.expected_exit_date)}</td>
      <td>${rec.is_received ? 'مكتمل' : 'قيد التنفيذ'}</td>
    </tr>`);
  });
  assemblyStageRecords
    .filter((r) => r.stage === 'ironing')
    .forEach((rec) => {
      assemblyRows.push(`<tr>
        <td><strong>المكواة</strong> (${escapeHtml(rec.part_label || getPartLabel(rec.part_type || 'shirt'))})</td>
        <td>${escapeHtml(rec.vendor_name || '—')}</td>
        <td class="num">${fmtInt(expectedSets)}</td>
        <td class="num">${rec.is_completed ? fmtInt(expectedSets) : '—'}</td>
        <td class="num">0</td>
        <td class="num">${fmtDate(rec.entry_date)}</td>
        <td class="num">${fmtDate(rec.actual_exit_date || rec.expected_exit_date)}</td>
        <td>${rec.is_completed ? 'مكتمل' : 'قيد التنفيذ'}</td>
      </tr>`);
    });
  const packRec = assemblyStageRecords.find((r) => r.stage === 'packaging');
  if (packRec) {
    assemblyRows.push(`<tr>
      <td><strong>التعبئة والتغليف</strong>${packRec.materials_deducted ? ' (خامات مخصومة)' : ''}</td>
      <td>${escapeHtml(packRec.vendor_name || '—')}</td>
      <td class="num">${fmtInt(expectedSets)}</td>
      <td class="num">${packRec.is_completed ? fmtInt(expectedSets) : '—'}</td>
      <td class="num">0</td>
      <td class="num">${fmtDate(packRec.entry_date)}</td>
      <td class="num">${fmtDate(packRec.actual_exit_date || packRec.expected_exit_date)}</td>
      <td>${packRec.is_completed ? 'مكتمل' : 'قيد التنفيذ'}</td>
    </tr>`);
  }
  const destRec = assemblyStageRecords.find((r) => r.stage === 'dest');
  if (destRec) {
    const destExp = destRec.expected_pieces || expectedSets;
    const destComp = destRec.completed_pieces;
    const destShort = destRec.shortage_pieces ?? 0;
    assemblyRows.push(`<tr>
      <td><strong>الدَست</strong></td>
      <td>${escapeHtml(destRec.vendor_name || '—')}</td>
      <td class="num">${fmtInt(destExp)}</td>
      <td class="num">${destComp !== null && destComp !== undefined ? fmtInt(destComp) : '—'}</td>
      <td class="num">${fmtInt(destShort)}</td>
      <td class="num">${fmtDate(destRec.entry_date)}</td>
      <td class="num">${fmtDate(destRec.actual_exit_date || destRec.expected_exit_date)}</td>
      <td>${destRec.is_completed ? 'مكتمل' : 'قيد التنفيذ'}</td>
    </tr>`);
  }
  const assemblyRowsHtml = assemblyRows.length
    ? assemblyRows.join('')
    : `<tr><td colspan="8" class="muted">لم يدخل الموديل مراحل التشطيب والتغليف بعد.</td></tr>`;

  // المتطلبات الثانوية (التصوير، الباركود، الكروت) + مخزن الإنتاج التام
  const sentPhoto =
    secondaryRequirement?.photo_sent_date ||
    packagingRequirement?.steps?.sent_to_photo ||
    packagingRequirement?.sent_to_photo_date;
  const recvPhoto =
    secondaryRequirement?.photo_received_date ||
    packagingRequirement?.steps?.received_from_photo ||
    packagingRequirement?.received_from_photo_date;
  const sentCards =
    secondaryRequirement?.cards_ordered_date ||
    packagingRequirement?.steps?.sent_to_print_cards ||
    packagingRequirement?.sent_to_print_cards_date;
  const recvCards =
    secondaryRequirement?.cards_received_date ||
    packagingRequirement?.steps?.received_printed_cards ||
    packagingRequirement?.received_printed_cards_date;
  const photoSentQty = Number(
    secondaryRequirement?.photo_sent_qty ?? packagingRequirement?.photography_sent_qty ?? 0
  );
  const photoRecvQty = Number(
    secondaryRequirement?.photo_received_qty ?? packagingRequirement?.photography_received_qty ?? 0
  );
  const photoShortQty = Number(
    secondaryRequirement?.photo_shortage ?? packagingRequirement?.photography_shortage ?? 0
  );
  const photoStatusText = secondaryRequirement
    ? secondaryStatusLabel(secondaryRequirement.photo_status)
    : recvPhoto
    ? 'تم الاستلام'
    : sentPhoto
    ? 'قيد التصوير'
    : 'لم يبدأ';
  const barcodeStatusText = secondaryRequirement
    ? secondaryStatusLabel(secondaryRequirement.barcode_status)
    : 'لم يبدأ';
  const cardsStatusText = secondaryRequirement
    ? secondaryStatusLabel(secondaryRequirement.cards_status)
    : recvCards
    ? 'تم الاستلام'
    : sentCards
    ? 'جاري الطباعة'
    : 'لم يبدأ';

  const finishedGoodSets = Number(model.finished_good_sets ?? model.completed_sets ?? 0);

  const bodyHtml = `
    <div class="p-info-card card-hero">
      <div class="thumb">
        ${
          imageSrc
            ? `<img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(model.model_code)}" onerror="this.style.display='none'" />`
            : '<span class="muted">لا توجد صورة</span>'
        }
      </div>
      <div class="p-fields hero-fields">
        <div class="p-field"><span class="p-k">كود الموديل</span><span class="p-v">${escapeHtml(toLatinDigits(model.model_code))}</span></div>
        <div class="p-field"><span class="p-k">النوع / الاسم</span><span class="p-v">${escapeHtml(model.model_type || '—')}</span></div>
        <div class="p-field"><span class="p-k">فئة المقاسات</span><span class="p-v">${escapeHtml(toLatinDigits(sizeCategoryName))}</span></div>
        <div class="p-field"><span class="p-k">الحالة الحالية</span><span class="p-v">${escapeHtml(model.status || '—')}</span></div>
        <div class="p-field"><span class="p-k">الكمية المستهدفة</span><span class="p-v num">${fmtInt(model.target_cut_quantity)} طقم</span></div>
        <div class="p-field"><span class="p-k">إجمالي القص الفعلي</span><span class="p-v num">${fmtInt(totalCut)} قطعة</span></div>
        <div class="p-field full"><span class="p-k">المقاسات والألوان</span><span class="p-v">${escapeHtml(toLatinDigits(sizes.join(' - ') || '—'))} | ${escapeHtml(colors.join('، ') || '—')}</span></div>
      </div>
    </div>

    <div class="p-sec">1. خط السير الحي وحالة كل قطعة حالياً</div>
    <div class="strip-box">
      ${
        liveStageItems.length
          ? escapeHtml(toLatinDigits(liveStageItems.join(' • ')))
          : escapeHtml(model.status || '—')
      }
    </div>

    <div class="p-sec">2. القماش، الفرشات، القص، وإقفال متبقي القماش (شرايط/تفاصيل/هالك/مرتجع)</div>
    <table class="mc-table">
      <thead>
        <tr>
          <th>القطعة / الوحدة</th><th>المقصوص</th><th>فرشات / راقات</th><th>الوزن</th>
          <th>القصاص</th><th>الفراش</th><th>تاريخ القص</th>
        </tr>
      </thead>
      <tbody>${cutRows}</tbody>
    </table>
    <div class="strip-box">
      <strong>دفتر القماش والإقفالات:</strong>
      ${
        fabricSummaryParts.length
          ? escapeHtml(fabricSummaryParts.join(' • '))
          : model.withdrawn_fabric_qty
          ? `كمية القماش المسحوبة: ${fmtNum(model.withdrawn_fabric_qty)}`
          : 'لا توجد بيانات صرف قماش مسجّلة'
      }
    </div>

    <div class="p-sec">3. الإكسسوارات وحالة تأكيد الجاهزية للمكن (${fmtInt(issuedAccCount)} / ${fmtInt(accessories.length)} مصروف — ${escapeHtml(readinessLabel)})</div>
    <div class="strip-box">${escapeHtml(accessoriesLine)}</div>

    <div class="p-sec">4. المطابع والتطريز (بالتفصيل لكل قطعة فرعية ودورة)</div>
    <table class="mc-table">
      <thead>
        <tr>
          <th>القطعة بالتفصيل</th><th>المطبعة • النوع / المكان</th><th>المرسل</th><th>المستلم</th>
          <th>المتبقي/العجز</th><th>الإرسال</th><th>الاستلام</th><th>الحالة</th>
        </tr>
      </thead>
      <tbody>${printRows}</tbody>
    </table>

    <div class="p-sec">5. المكن والخياطة (لكل مجموعة / قطعة)</div>
    <table class="mc-table">
      <thead>
        <tr>
          <th>المجموعة / القطعة</th><th>ورشة المكن</th><th>المرسل</th><th>المستلم</th>
          <th>المتبقي/العجز</th><th>الإرسال</th><th>الاستلام</th><th>الحالة</th>
        </tr>
      </thead>
      <tbody>${sewingRows}</tbody>
    </table>

    <div class="p-sec">6. الفرز والجودة والهوالك (الأرقام الحقيقية المسجّلة فقط)</div>
    <table class="mc-table">
      <thead>
        <tr>
          <th>مرحلة الفرز</th><th>القطعة / الوحدة</th><th>السليم</th><th>الهالك</th><th>العجز</th>
        </tr>
      </thead>
      <tbody>${qcRows}</tbody>
    </table>

    <div class="mc-bottom-grid">
      <div>
        <div class="p-sec">7. التشطيب، المكواة، التعبئة، والدَست</div>
        <table class="mc-table">
          <thead>
            <tr>
              <th>المرحلة</th><th>الورشة</th><th>متوقع</th><th>منفذ</th>
              <th>عجز</th><th>دخول</th><th>خروج</th><th>الحالة</th>
            </tr>
          </thead>
          <tbody>${assemblyRowsHtml}</tbody>
        </table>
      </div>
      <div>
        <div class="p-sec">المتطلبات الثانوية ومخزن الإنتاج التام</div>
        <div class="pkg-box">
          <div class="pkg-line">
            <strong>التصوير:</strong> ${escapeHtml(photoStatusText)}
            | إرسال: <span class="num">${fmtDate(sentPhoto)}</span> • استلام: <span class="num">${fmtDate(recvPhoto)}</span>
            ${photoSentQty > 0 ? `| عينات: <span class="num">${fmtInt(photoRecvQty)}/${fmtInt(photoSentQty)}</span> (عجز <span class="num">${fmtInt(photoShortQty)}</span>)` : ''}
          </div>
          <div class="pkg-line">
            <strong>الباركود:</strong> ${escapeHtml(barcodeStatusText)}
            ${secondaryRequirement?.barcode_requested_qty ? `| كمية: <span class="num">${fmtInt(secondaryRequirement.barcode_requested_qty)}</span>` : ''}
            | استلام: <span class="num">${fmtDate(secondaryRequirement?.barcode_received_date)}</span>
          </div>
          <div class="pkg-line">
            <strong>الكروت:</strong> ${escapeHtml(cardsStatusText)}
            | طلب: <span class="num">${fmtDate(sentCards)}</span> • استلام: <span class="num">${fmtDate(recvCards)}</span>
          </div>
          <div class="pkg-line">
            <strong>مخزن الإنتاج التام:</strong>
            الحالة: ${escapeHtml(model.status || '—')} • الأطقم التامة: <span class="num"><strong>${fmtInt(finishedGoodSets)}</strong></span>
          </div>
        </div>
      </div>
    </div>

    ${renderSignatureBar(
      ['مسؤول القص والمتابعة', 'مسؤول الفرز والجودة', 'مسؤول التشطيب والتغليف', 'اعتماد مدير الإنتاج'],
      true
    )}
  `;

  logClientPrintAction(
    'بطاقة الموديل الشاملة',
    `طباعة بطاقة الموديل الشاملة للموديل ${model.model_code}`,
    model.model_code
  );

  const resolvedSubBrand: SubBrandPrintIdentity | null =
    opts.subBrand ||
    (model.factory_name || model.factory_logo_url
      ? {
          name: model.factory_name,
          logoUrl: model.factory_logo_url,
          subtitle: model.factory_subtitle,
          phone: model.factory_phone,
          address: model.factory_address
        }
      : null);

  openUnifiedPrintWindow({
    documentTitle: `بطاقة الموديل الشاملة - ${toLatinDigits(model.model_code)}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    header: {
      siteName,
      logo,
      subBrand: resolvedSubBrand,
      title: `بطاقة الموديل الشاملة — ${toLatinDigits(model.model_code)}`,
      subtitle: 'Master Model Card (تتبع كامل لمراحل التشغيل والجودة والتغليف)',
      metaItems: [`الحالة: ${model.status || '—'}`],
      compact: true,
      qrCode: {
        url: buildModelQrUrl(model.id, 'unified_cards'),
        caption: toLatinDigits(model.model_code),
        sizePx: 60
      }
    },
    bodyHtml,
    extraCss: `
      .card-hero { padding: 4px 6px; margin-bottom: 4px; background: #ffffff; border: 1px solid #000000; }
      .card-hero .thumb {
        width: 80px;
        height: 84px;
        flex: 0 0 auto;
        border: 1px solid #000000;
        border-radius: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: #ffffff;
      }
      .card-hero .thumb img { width: 100%; height: 100%; object-fit: contain; }
      .hero-fields { font-size: 9px; gap: 1px 8px; color: #000000; }
      .hero-fields .p-field { padding: 1px; }
      .p-sec { font-size: 9.2px; padding: 2px 6px; margin: 4px 0 2px; background: #ffffff; color: #000000; border: 1px solid #000000; }
      table.mc-table { font-size: 8.4px; margin-bottom: 3px; color: #000000; border-color: #000000; }
      table.mc-table th, table.mc-table td { padding: 2px 3.5px; line-height: 1.22; border-color: #000000; color: #000000; background: #ffffff; }
      table.mc-table th { font-weight: 800; border-bottom: 1.5px solid #000000; }
      .sub { font-size: 7.6px; color: #000000; }
      .strip-box {
        border: 1px solid #000000;
        border-radius: 3px;
        padding: 2.5px 5px;
        background: #ffffff;
        color: #000000;
        font-size: 8.4px;
        line-height: 1.35;
        margin-bottom: 3px;
      }
      .mc-bottom-grid {
        display: grid;
        grid-template-columns: 1.25fr 0.75fr;
        gap: 6px;
        align-items: start;
        break-inside: avoid;
        page-break-inside: avoid;
      }
      .pkg-box {
        border: 1px solid #000000;
        border-radius: 3px;
        padding: 4px 6px;
        background: #ffffff;
        color: #000000;
        font-size: 8.3px;
        line-height: 1.45;
      }
      .pkg-line { border-bottom: 1px dotted #000000; padding: 1.5px 0; }
      .pkg-line:last-child { border-bottom: none; }
    `,
    popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة بطاقة الموديل.'
  });
};
