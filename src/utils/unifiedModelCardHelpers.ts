import type {
  CuttingRecord,
  DesignModel,
  Fabric,
  FabricColor,
  GarmentPart,
  ModelRequirement,
  ModelRoutingPieceSummary,
  PartStage,
  PrintDispatch,
  QCRecord,
  QCStageType,
  SewingDispatch
} from '../types';
import { PART_STAGE_ORDER, getPartLabel, partsForComposition } from '../types';
import { toLatinDigits } from './latinDigits';
import { recordMatchesCustomUnit } from './cuttingUnitMatching';

export const QC_STAGE_LABELS_AR: Record<QCStageType, string> = {
  before_print: 'العد قبل الطباعة',
  after_print: 'العد بعد الطباعة',
  after_sewing: 'العد بعد المكن'
};

export const normalizeCardPartKey = (value?: string | null): GarmentPart => {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return 'shirt';
  if (
    raw === 'pants' ||
    raw === 'pant' ||
    raw === 'trouser' ||
    raw === 'trousers' ||
    raw.includes('بنطلون') ||
    raw.includes('بنطال') ||
    raw.includes('شورت')
  ) {
    return 'pants';
  }
  if (raw === 'jacket' || raw.includes('جاكيت') || raw.includes('معطف')) {
    return 'jacket';
  }
  if (
    raw === 'single' ||
    raw.includes('قطعة واحدة') ||
    raw.includes('قطعه واحده') ||
    raw === 'كامل'
  ) {
    return 'single';
  }
  return 'shirt';
};

export const getCardModelParts = (model: DesignModel): GarmentPart[] => {
  if (model.garment_parts && model.garment_parts.length) {
    const valid = model.garment_parts.filter((p) =>
      ['shirt', 'pants', 'jacket', 'single'].includes(p)
    );
    if (valid.length > 0) return valid;
  }
  if (model.parts && model.parts.length) {
    return model.parts;
  }
  return partsForComposition(model.garment_composition);
};

const stripArabicDefiniteArticle = (value: string): string => {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith('ال') ? trimmed.slice(2) : trimmed;
};

const withArabicDefiniteArticle = (groupName: string): string => {
  const clean = groupName.trim();
  if (!clean) return '';
  if (clean.startsWith('ال')) return clean;
  // إضافة «ال» للأسماء العربية غير المعرّفة (مثل: تيشيرت -> التيشيرت، بنطلون -> البنطلون)
  if (/^[\u0600-\u06FF]/.test(clean)) {
    return `ال${clean}`;
  }
  return clean;
};

export interface FormatDetailedPieceLabelOptions {
  model?: DesignModel | null;
  pieceName?: string | null;
  groupName?: string | null;
  pieceLabel?: string | null;
  partType?: string | null;
  routingPieceId?: number | null;
  routingGroupId?: number | null;
  cycleNumber?: number | null;
  showCycle?: boolean;
}

/**
 * تنسيق اسم القطعة بالتفصيل لكل من خط السير الديناميكي والموديلات التقليدية:
 * - إذا كانت القطعة الفرعية داخل مجموعة يختلف اسمها عن اسم القطعة (مثل «صدر» داخل «تيشيرت»):
 *   تُعرض بصيغة: «صدر — من التيشيرت»
 * - وعند تعدد دورات الطباعة/الفرز يُضاف: « (دورة 2)» بأرقام لاتينية.
 */
export const formatDetailedPieceLabel = (options: FormatDetailedPieceLabelOptions): string => {
  const {
    model,
    routingPieceId,
    routingGroupId,
    cycleNumber,
    showCycle = false
  } = options;

  const routingPieces = model?.routing_pieces || model?.routing_pieces_summary || [];
  const routingGroups = model?.routing_groups || [];

  const matchedPiece =
    routingPieceId != null
      ? routingPieces.find((p) => Number(p.id) === Number(routingPieceId))
      : undefined;

  const resolvedGroupId = routingGroupId ?? matchedPiece?.group_id ?? null;
  const matchedGroup =
    resolvedGroupId != null
      ? routingGroups.find((g) => Number(g.id) === Number(resolvedGroupId))
      : undefined;

  let resolvedPieceName = String(
    options.pieceName || matchedPiece?.name || ''
  ).trim();
  let resolvedGroupName = String(
    options.groupName || matchedPiece?.group_name || matchedGroup?.name || ''
  ).trim();

  // إن كان السجل على مستوى المجموعة فقط (مثل إرسالية المكن أو التشطيب للمجموعة) بدون قطعة فرعية منفصلة
  if (!resolvedPieceName && resolvedGroupName) {
    resolvedPieceName = resolvedGroupName;
    resolvedGroupName = '';
  }

  // احتياط للموديلات التقليدية أو السجلات بدون ربط خط سير
  if (!resolvedPieceName) {
    const rawLabel = String(options.pieceLabel || '').trim();
    if (rawLabel) {
      resolvedPieceName = rawLabel;
    } else if (options.partType) {
      const pt = String(options.partType).trim();
      resolvedPieceName = ['shirt', 'pants', 'jacket', 'single'].includes(pt)
        ? getPartLabel(pt as GarmentPart)
        : pt;
    } else {
      resolvedPieceName = 'قطعة';
    }
  }

  let base = resolvedPieceName;
  if (
    resolvedGroupName &&
    stripArabicDefiniteArticle(resolvedGroupName) !== stripArabicDefiniteArticle(resolvedPieceName)
  ) {
    base = `${resolvedPieceName} — من ${withArabicDefiniteArticle(resolvedGroupName)}`;
  }

  const cyc = Number(cycleNumber || 1);
  if ((showCycle && cyc >= 1) || cyc > 1) {
    return `${base} (دورة ${toLatinDigits(cyc)})`;
  }
  return base;
};

export interface TruthfulQcRow {
  key: string;
  stage: QCStageType;
  stageLabel: string;
  pieceLabel: string;
  cycleNumber: number;
  hasActualCount: boolean;
  good: number | null;
  defect: number | null;
  shortage: number | null;
  statusText: string | null;
  statusTone: 'counted' | 'pending_count' | 'in_workshop' | 'not_started' | 'skipped';
}

const isPrintDispatchReceived = (d: PrintDispatch): boolean => {
  const st = String(d.status || '').trim();
  if (st === 'تم الاستلام بالمصنع' || st === 'تم الاستلام' || st === 'استلام جزئي') return true;
  if (d.received_at) return true;
  if (Number(d.received_pieces || 0) > 0) return true;
  return false;
};

const isSewingDispatchReceived = (d: SewingDispatch): boolean => {
  const st = String(d.status || '').trim();
  if (st === 'تم الاستلام' || st === 'استلام جزئي') return true;
  if (d.received_at) return true;
  if (Number(d.received_pieces || 0) > 0) return true;
  return false;
};

const qcRowCounts = (q: QCRecord): { good: number; defect: number } => {
  const good = Math.max(0, Number(q.good_qty ?? q.counted_pieces ?? 0) || 0);
  const defect = Math.max(0, Number(q.defect_qty ?? q.defect_pieces ?? 0) || 0);
  return { good, defect };
};

const hasRecordedQcQty = (q: QCRecord): boolean => {
  const { good, defect } = qcRowCounts(q);
  return good > 0 || defect > 0;
};

export interface BuildTruthfulQcRowsInput {
  model: DesignModel;
  cuttingRecords: CuttingRecord[];
  printDispatches: PrintDispatch[];
  sewingDispatches: SewingDispatch[];
  qcRecords: QCRecord[];
  partStages?: Partial<Record<GarmentPart, PartStage>>;
}

/**
 * يبني صفوف «الفرز والجودة والهوالك» من السجلات الفعلية فقط (100% بيانات حقيقية):
 * - لا يقرأ مطلقاً `model.count_before_print` أو `count_after_print` أو `count_after_sewing`
 *   أو `qc_shirt_pieces` أو `cut_pieces` أو `dispatch.received_pieces` كبديل لعد الفرز.
 * - يتحقق من الواقع التشغيلي لكل قطعة/مجموعة في كل مرحلة (القص، المطبعة، المكن)
 *   ويعرض حالة واضحة بدلاً من أي أرقام مختلقة أو يتيمة.
 */
export const buildTruthfulQcRows = ({
  model,
  cuttingRecords,
  printDispatches,
  sewingDispatches,
  qcRecords,
  partStages
}: BuildTruthfulQcRowsInput): TruthfulQcRow[] => {
  const mCuts = cuttingRecords.filter((r) => r.model_id === model.id);
  const mPrint = printDispatches.filter((d) => d.model_id === model.id);
  const mSewing = sewingDispatches.filter((d) => d.model_id === model.id);
  const mQc = qcRecords.filter((q) => q.model_id === model.id);

  const isCustom = model.routing_mode === 'custom';
  const routingPieces: ModelRoutingPieceSummary[] =
    model.routing_pieces || model.routing_pieces_summary || [];
  const routingGroups = model.routing_groups || [];

  const rows: TruthfulQcRow[] = [];

  if (isCustom && routingPieces.length > 0) {
    // ------------------------------------------------------------------
    // 1) العد قبل الطباعة — لكل قطعة في خط السير الديناميكي
    // ------------------------------------------------------------------
    const customUnitsForMatch =
      Array.isArray(model.routing_cutting_units) && model.routing_cutting_units.length > 0
        ? model.routing_cutting_units
        : [
            ...routingGroups.map((g) => ({
              unit_key: `group:${g.id}`,
              routing_group_id: Number(g.id),
              routing_piece_id: null,
              name: g.name,
              garment_type: g.garment_type || 'custom',
              piece_names: g.piece_names || []
            })),
            ...routingPieces
              .filter((p) => p.group_id == null)
              .map((p) => ({
                unit_key: `piece:${p.id}`,
                routing_group_id: null,
                routing_piece_id: Number(p.id),
                name: p.name,
                garment_type: 'custom',
                piece_names: [p.name]
              }))
          ];
    routingPieces.forEach((piece) => {
      const targetUnit =
        piece.group_id != null
          ? customUnitsForMatch.find((u) => Number(u.routing_group_id) === Number(piece.group_id)) || {
              routing_group_id: piece.group_id,
              routing_piece_id: null,
              name: piece.group_name || piece.name,
              garment_type: piece.group_garment_type || 'custom',
              piece_names: [piece.name]
            }
          : customUnitsForMatch.find((u) => Number(u.routing_piece_id) === Number(piece.id)) || {
              routing_group_id: null,
              routing_piece_id: piece.id,
              name: piece.name,
              garment_type: 'custom',
              piece_names: [piece.name]
            };
      const pieceCuts = mCuts.filter((c) => {
        const isSub = Boolean(c.is_sub_cut ?? c.isSubCut);
        if (isSub) return false;
        return recordMatchesCustomUnit(c, targetUnit, customUnitsForMatch);
      });
      const pieceCutQty = pieceCuts.reduce(
        (s, r) => s + Math.max(0, Number(r.pieces_count ?? r.piecesCount ?? r.cut_pieces ?? 0) || 0),
        0
      );

      const matchingQc = mQc.filter(
        (q) =>
          q.stage === 'before_print' &&
          Number(q.routing_piece_id ?? q.routingPieceId) === Number(piece.id) &&
          hasRecordedQcQty(q)
      );

      const pieceLabel = formatDetailedPieceLabel({
        model,
        pieceName: piece.name,
        groupName: piece.group_name,
        routingPieceId: piece.id,
        routingGroupId: piece.group_id
      });

      if (matchingQc.length > 0) {
        const good = matchingQc.reduce((s, q) => s + qcRowCounts(q).good, 0);
        const defect = matchingQc.reduce((s, q) => s + qcRowCounts(q).defect, 0);
        const refQty = pieceCutQty;
        const shortage = refQty > 0 ? Math.max(0, refQty - (good + defect)) : null;
        rows.push({
          key: `before_print-p-${piece.id}`,
          stage: 'before_print',
          stageLabel: QC_STAGE_LABELS_AR.before_print,
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: true,
          good,
          defect,
          shortage,
          statusText: null,
          statusTone: 'counted'
        });
      } else if (pieceCuts.length === 0) {
        rows.push({
          key: `before_print-p-${piece.id}`,
          stage: 'before_print',
          stageLabel: QC_STAGE_LABELS_AR.before_print,
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (لم يُقص بعد)',
          statusTone: 'not_started'
        });
      } else {
        rows.push({
          key: `before_print-p-${piece.id}`,
          stage: 'before_print',
          stageLabel: QC_STAGE_LABELS_AR.before_print,
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (لم يُعدّ بعد)',
          statusTone: 'pending_count'
        });
      }
    });

    // ------------------------------------------------------------------
    // 2) العد بعد الطباعة — لكل قطعة (ولكل دورة طباعة إن تعددت)
    // ------------------------------------------------------------------
    routingPieces.forEach((piece) => {
      const steps = piece.steps || [];
      const printSteps = steps.filter((s) => s.stage_key === 'printing');
      const hasPrintingInPath =
        printSteps.length > 0 || (piece.stage_keys || []).includes('printing');

      const pieceAllPrints = mPrint.filter(
        (d) => Number(d.routing_piece_id ?? d.routingPieceId) === Number(piece.id)
      );

      if (!hasPrintingInPath && pieceAllPrints.length === 0) {
        rows.push({
          key: `after_print-p-${piece.id}-skip`,
          stage: 'after_print',
          stageLabel: QC_STAGE_LABELS_AR.after_print,
          pieceLabel: formatDetailedPieceLabel({
            model,
            pieceName: piece.name,
            groupName: piece.group_name,
            routingPieceId: piece.id,
            routingGroupId: piece.group_id
          }),
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (بدون طباعة / تم التخطي)',
          statusTone: 'skipped'
        });
        return;
      }

      const cycleSet = new Set<number>();
      printSteps.forEach((s) => cycleSet.add(Math.max(1, Number(s.cycle_number || 1))));
      pieceAllPrints.forEach((d) => cycleSet.add(Math.max(1, Number(d.cycle_number ?? d.cycleNumber ?? 1))));
      if (cycleSet.size === 0) cycleSet.add(1);
      const cycles = Array.from(cycleSet).sort((a, b) => a - b);
      const hasMultipleCycles = cycles.length > 1;

      cycles.forEach((cycle) => {
        const cyclePrints = hasMultipleCycles
          ? pieceAllPrints.filter((d) => Math.max(1, Number(d.cycle_number ?? d.cycleNumber ?? 1)) === cycle)
          : pieceAllPrints;

        const pieceLabel = formatDetailedPieceLabel({
          model,
          pieceName: piece.name,
          groupName: piece.group_name,
          routingPieceId: piece.id,
          routingGroupId: piece.group_id,
          cycleNumber: cycle,
          showCycle: hasMultipleCycles
        });

        if (cyclePrints.length === 0) {
          const printStepForCycle = printSteps.find(
            (s) => Math.max(1, Number(s.cycle_number || 1)) === cycle
          );
          const alreadyPastPrint =
            Boolean(piece.is_completed) ||
            (printStepForCycle != null &&
              Number(piece.current_step_index || 1) > Number(printStepForCycle.step_index));
          rows.push({
            key: `after_print-p-${piece.id}-c-${cycle}`,
            stage: 'after_print',
            stageLabel: QC_STAGE_LABELS_AR.after_print,
            pieceLabel,
            cycleNumber: cycle,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: alreadyPastPrint
              ? '— (بدون طباعة / تم التخطي)'
              : '— (لم يدخل المطبعة بعد)',
            statusTone: alreadyPastPrint ? 'skipped' : 'not_started'
          });
          return;
        }

        const anyReceived = cyclePrints.some(isPrintDispatchReceived);
        if (!anyReceived) {
          rows.push({
            key: `after_print-p-${piece.id}-c-${cycle}`,
            stage: 'after_print',
            stageLabel: QC_STAGE_LABELS_AR.after_print,
            pieceLabel,
            cycleNumber: cycle,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: '— (في المطبعة — لم يُستلم بعد)',
            statusTone: 'in_workshop'
          });
          return;
        }

        const matchingQc = mQc.filter(
          (q) =>
            q.stage === 'after_print' &&
            Number(q.routing_piece_id ?? q.routingPieceId) === Number(piece.id) &&
            (!hasMultipleCycles || Math.max(1, Number(q.cycle_number ?? q.cycleNumber ?? 1)) === cycle) &&
            hasRecordedQcQty(q)
        );

        if (matchingQc.length === 0) {
          rows.push({
            key: `after_print-p-${piece.id}-c-${cycle}`,
            stage: 'after_print',
            stageLabel: QC_STAGE_LABELS_AR.after_print,
            pieceLabel,
            cycleNumber: cycle,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: '— (تم الاستلام — لم يُعدّ بعد)',
            statusTone: 'pending_count'
          });
          return;
        }

        const good = matchingQc.reduce((s, q) => s + qcRowCounts(q).good, 0);
        const defect = matchingQc.reduce((s, q) => s + qcRowCounts(q).defect, 0);
        const sentTotal = cyclePrints.reduce((s, d) => s + Math.max(0, Number(d.pieces_count || 0)), 0);
        const shortage = sentTotal > 0 ? Math.max(0, sentTotal - (good + defect)) : null;

        rows.push({
          key: `after_print-p-${piece.id}-c-${cycle}`,
          stage: 'after_print',
          stageLabel: QC_STAGE_LABELS_AR.after_print,
          pieceLabel,
          cycleNumber: cycle,
          hasActualCount: true,
          good,
          defect,
          shortage,
          statusText: null,
          statusTone: 'counted'
        });
      });
    });

    // ------------------------------------------------------------------
    // 3) العد بعد المكن — لكل مجموعة (بعد التجميع) ولكل قطعة منفردة
    // ------------------------------------------------------------------
    type SewingUnitSpec = {
      key: string;
      label: string;
      groupId: number | null;
      pieceIds: number[];
    };
    const sewingUnits: SewingUnitSpec[] = [];
    const groupedPieceIds = new Set<number>();

    routingGroups.forEach((grp) => {
      const grpId = Number(grp.id);
      const memberIds = routingPieces
        .filter((p) => p.group_id != null && Number(p.group_id) === grpId)
        .map((p) => Number(p.id));
      memberIds.forEach((id) => groupedPieceIds.add(id));
      sewingUnits.push({
        key: `grp-${grpId}`,
        label: grp.name,
        groupId: grpId,
        pieceIds: memberIds
      });
    });

    routingPieces
      .filter((p) => p.group_id == null && !groupedPieceIds.has(Number(p.id)))
      .forEach((piece) => {
        sewingUnits.push({
          key: `piece-${piece.id}`,
          label: formatDetailedPieceLabel({
            model,
            pieceName: piece.name,
            routingPieceId: piece.id
          }),
          groupId: null,
          pieceIds: [Number(piece.id)]
        });
      });

    sewingUnits.forEach((unit) => {
      const unitSewings = mSewing.filter((d) => {
        const dGroupId = d.routing_group_id ?? d.routingGroupId;
        const dPieceId = d.routing_piece_id ?? d.routingPieceId;
        if (unit.groupId != null && dGroupId != null && Number(dGroupId) === unit.groupId) {
          return true;
        }
        return dPieceId != null && unit.pieceIds.includes(Number(dPieceId));
      });

      // قاعدة صارمة: إذا لم توجد أي إرسالية مكن لهذه المجموعة/القطعة -> لم يدخل المكن بعد دائماً!
      if (unitSewings.length === 0) {
        rows.push({
          key: `after_sewing-${unit.key}`,
          stage: 'after_sewing',
          stageLabel: QC_STAGE_LABELS_AR.after_sewing,
          pieceLabel: unit.label,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (لم يدخل المكن بعد)',
          statusTone: 'not_started'
        });
        return;
      }

      const anyReceived = unitSewings.some(isSewingDispatchReceived);
      if (!anyReceived) {
        rows.push({
          key: `after_sewing-${unit.key}`,
          stage: 'after_sewing',
          stageLabel: QC_STAGE_LABELS_AR.after_sewing,
          pieceLabel: unit.label,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (في ورشة المكن — لم يُستلم بعد)',
          statusTone: 'in_workshop'
        });
        return;
      }

      const matchingQc = mQc.filter((q) => {
        if (q.stage !== 'after_sewing' || !hasRecordedQcQty(q)) return false;
        const qGroupId = q.routing_group_id ?? q.routingGroupId;
        const qPieceId = q.routing_piece_id ?? q.routingPieceId;
        if (unit.groupId != null && qGroupId != null && Number(qGroupId) === unit.groupId) {
          return true;
        }
        return qPieceId != null && unit.pieceIds.includes(Number(qPieceId));
      });

      if (matchingQc.length === 0) {
        rows.push({
          key: `after_sewing-${unit.key}`,
          stage: 'after_sewing',
          stageLabel: QC_STAGE_LABELS_AR.after_sewing,
          pieceLabel: unit.label,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (تم الاستلام — لم يُعدّ بعد)',
          statusTone: 'pending_count'
        });
        return;
      }

      const good = matchingQc.reduce((s, q) => s + qcRowCounts(q).good, 0);
      const defect = matchingQc.reduce((s, q) => s + qcRowCounts(q).defect, 0);
      const sentTotal = unitSewings.reduce((s, d) => s + Math.max(0, Number(d.pieces_count || 0)), 0);
      const shortage = sentTotal > 0 ? Math.max(0, sentTotal - (good + defect)) : null;

      rows.push({
        key: `after_sewing-${unit.key}`,
        stage: 'after_sewing',
        stageLabel: QC_STAGE_LABELS_AR.after_sewing,
        pieceLabel: unit.label,
        cycleNumber: 1,
        hasActualCount: true,
        good,
        defect,
        shortage,
        statusText: null,
        statusTone: 'counted'
      });
    });

    return rows;
  }

  // ------------------------------------------------------------------
  // الموديلات التقليدية (Legacy): تقسيم واضح حسب كل قطعة عبر الـ 3 مراحل
  // ------------------------------------------------------------------
  const parts = getCardModelParts(model);
  const resolvedStages = partStages || model.part_stages || {};
  const printingStageIdx = PART_STAGE_ORDER.indexOf('printing');

  const stagesOrder: QCStageType[] = ['before_print', 'after_print', 'after_sewing'];

  stagesOrder.forEach((stage) => {
    parts.forEach((part) => {
      const pieceLabel = getPartLabel(part);

      if (stage === 'before_print') {
        const partCuts = mCuts.filter(
          (c) =>
            normalizeCardPartKey(c.part_type || c.part) === part &&
            !(c.is_sub_cut ?? c.isSubCut)
        );
        const partCutQty = partCuts.reduce(
          (s, r) => s + Math.max(0, Number(r.pieces_count ?? r.piecesCount ?? r.cut_pieces ?? 0) || 0),
          0
        );
        const matchingQc = mQc.filter(
          (q) =>
            q.stage === 'before_print' &&
            normalizeCardPartKey(q.part_type || q.partType) === part &&
            hasRecordedQcQty(q)
        );

        if (matchingQc.length > 0) {
          const good = matchingQc.reduce((s, q) => s + qcRowCounts(q).good, 0);
          const defect = matchingQc.reduce((s, q) => s + qcRowCounts(q).defect, 0);
          const shortage = partCutQty > 0 ? Math.max(0, partCutQty - (good + defect)) : null;
          rows.push({
            key: `before_print-${part}`,
            stage,
            stageLabel: QC_STAGE_LABELS_AR[stage],
            pieceLabel,
            cycleNumber: 1,
            hasActualCount: true,
            good,
            defect,
            shortage,
            statusText: null,
            statusTone: 'counted'
          });
        } else if (partCuts.length === 0) {
          rows.push({
            key: `before_print-${part}`,
            stage,
            stageLabel: QC_STAGE_LABELS_AR[stage],
            pieceLabel,
            cycleNumber: 1,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: '— (لم يُقص بعد)',
            statusTone: 'not_started'
          });
        } else {
          rows.push({
            key: `before_print-${part}`,
            stage,
            stageLabel: QC_STAGE_LABELS_AR[stage],
            pieceLabel,
            cycleNumber: 1,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: '— (لم يُعدّ بعد)',
            statusTone: 'pending_count'
          });
        }
        return;
      }

      if (stage === 'after_print') {
        const partPrints = mPrint.filter(
          (d) => normalizeCardPartKey(d.piece_type || d.piece_label) === part
        );
        const partSewings = mSewing.filter(
          (d) => normalizeCardPartKey(d.piece_type || d.piece_label) === part
        );
        if (partPrints.length === 0) {
          const st = resolvedStages[part];
          const stIdx = st ? PART_STAGE_ORDER.indexOf(st) : -1;
          const skippedPrint =
            partSewings.length > 0 || (stIdx > printingStageIdx && st !== 'qc_after_print');
          rows.push({
            key: `after_print-${part}`,
            stage,
            stageLabel: QC_STAGE_LABELS_AR[stage],
            pieceLabel,
            cycleNumber: 1,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: skippedPrint
              ? '— (بدون طباعة / تم التخطي)'
              : '— (لم يدخل المطبعة بعد)',
            statusTone: skippedPrint ? 'skipped' : 'not_started'
          });
          return;
        }

        const anyReceived = partPrints.some(isPrintDispatchReceived);
        if (!anyReceived) {
          rows.push({
            key: `after_print-${part}`,
            stage,
            stageLabel: QC_STAGE_LABELS_AR[stage],
            pieceLabel,
            cycleNumber: 1,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: '— (في المطبعة — لم يُستلم بعد)',
            statusTone: 'in_workshop'
          });
          return;
        }

        const matchingQc = mQc.filter(
          (q) =>
            q.stage === 'after_print' &&
            normalizeCardPartKey(q.part_type || q.partType) === part &&
            hasRecordedQcQty(q)
        );
        if (matchingQc.length === 0) {
          rows.push({
            key: `after_print-${part}`,
            stage,
            stageLabel: QC_STAGE_LABELS_AR[stage],
            pieceLabel,
            cycleNumber: 1,
            hasActualCount: false,
            good: null,
            defect: null,
            shortage: null,
            statusText: '— (تم الاستلام — لم يُعدّ بعد)',
            statusTone: 'pending_count'
          });
          return;
        }

        const good = matchingQc.reduce((s, q) => s + qcRowCounts(q).good, 0);
        const defect = matchingQc.reduce((s, q) => s + qcRowCounts(q).defect, 0);
        const sentTotal = partPrints.reduce((s, d) => s + Math.max(0, Number(d.pieces_count || 0)), 0);
        const shortage = sentTotal > 0 ? Math.max(0, sentTotal - (good + defect)) : null;
        rows.push({
          key: `after_print-${part}`,
          stage,
          stageLabel: QC_STAGE_LABELS_AR[stage],
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: true,
          good,
          defect,
          shortage,
          statusText: null,
          statusTone: 'counted'
        });
        return;
      }

      // stage === 'after_sewing'
      const partSewings = mSewing.filter(
        (d) => normalizeCardPartKey(d.piece_type || d.piece_label) === part
      );
      // قاعدة صارمة: بدون إرسالية مكن لهذه القطعة -> لا تُعرض أي أرقام يتيمة!
      if (partSewings.length === 0) {
        rows.push({
          key: `after_sewing-${part}`,
          stage,
          stageLabel: QC_STAGE_LABELS_AR[stage],
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (لم يدخل المكن بعد)',
          statusTone: 'not_started'
        });
        return;
      }

      const anyReceived = partSewings.some(isSewingDispatchReceived);
      if (!anyReceived) {
        rows.push({
          key: `after_sewing-${part}`,
          stage,
          stageLabel: QC_STAGE_LABELS_AR[stage],
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (في ورشة المكن — لم يُستلم بعد)',
          statusTone: 'in_workshop'
        });
        return;
      }

      const matchingQc = mQc.filter(
        (q) =>
          q.stage === 'after_sewing' &&
          normalizeCardPartKey(q.part_type || q.partType) === part &&
          hasRecordedQcQty(q)
      );
      if (matchingQc.length === 0) {
        rows.push({
          key: `after_sewing-${part}`,
          stage,
          stageLabel: QC_STAGE_LABELS_AR[stage],
          pieceLabel,
          cycleNumber: 1,
          hasActualCount: false,
          good: null,
          defect: null,
          shortage: null,
          statusText: '— (تم الاستلام — لم يُعدّ بعد)',
          statusTone: 'pending_count'
        });
        return;
      }

      const good = matchingQc.reduce((s, q) => s + qcRowCounts(q).good, 0);
      const defect = matchingQc.reduce((s, q) => s + qcRowCounts(q).defect, 0);
      const sentTotal = partSewings.reduce((s, d) => s + Math.max(0, Number(d.pieces_count || 0)), 0);
      const shortage = sentTotal > 0 ? Math.max(0, sentTotal - (good + defect)) : null;
      rows.push({
        key: `after_sewing-${part}`,
        stage,
        stageLabel: QC_STAGE_LABELS_AR[stage],
        pieceLabel,
        cycleNumber: 1,
        hasActualCount: true,
        good,
        defect,
        shortage,
        statusText: null,
        statusTone: 'counted'
      });
    });
  });

  return rows;
};

export interface FabricLedgerRowSummary {
  colorId: string;
  fabricName: string;
  colorName: string;
  unit: string;
  plannedQty: number;
  actualIssuedKg: number;
  actualCutKg: number;
  trimsDetailsKg: number;
  cuttingWasteKg: number;
  returnableSurplusKg: number;
}

export const buildFabricLedgerRows = (
  requirements: ModelRequirement[],
  fabricColors: FabricColor[],
  fabrics: Fabric[]
): FabricLedgerRowSummary[] => {
  const byColor = new Map<string, FabricLedgerRowSummary>();
  requirements.forEach((req) => {
    const fc = fabricColors.find((c) => c.id === req.color_id);
    const fab = fc ? fabrics.find((f) => f.id === fc.fabric_id) : undefined;
    const key = req.color_id || req.id;
    const planned = Number(req.required_quantity ?? req.planned_quantity ?? 0) || 0;
    const existing = byColor.get(key);
    if (existing) {
      existing.plannedQty = Number((existing.plannedQty + planned).toFixed(3));
      existing.actualIssuedKg = Math.max(existing.actualIssuedKg, Number(req.actual_issued_kg || 0));
      existing.actualCutKg = Math.max(existing.actualCutKg, Number(req.actual_cut_kg || 0));
      existing.trimsDetailsKg = Math.max(existing.trimsDetailsKg, Number(req.trims_details_kg || 0));
      existing.cuttingWasteKg = Math.max(existing.cuttingWasteKg, Number(req.cutting_waste_kg || 0));
      existing.returnableSurplusKg = Math.max(
        existing.returnableSurplusKg,
        Number(req.returnable_surplus_kg || 0)
      );
    } else {
      byColor.set(key, {
        colorId: key,
        fabricName: fab?.name || 'قماش',
        colorName: fc?.color_name || req.part_name || '—',
        unit: fab?.unit || 'كجم',
        plannedQty: Number(planned.toFixed(3)),
        actualIssuedKg: Number(req.actual_issued_kg || 0),
        actualCutKg: Number(req.actual_cut_kg || 0),
        trimsDetailsKg: Number(req.trims_details_kg || 0),
        cuttingWasteKg: Number(req.cutting_waste_kg || 0),
        returnableSurplusKg: Number(req.returnable_surplus_kg || 0)
      });
    }
  });
  return Array.from(byColor.values());
};
