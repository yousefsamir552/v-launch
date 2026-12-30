import type {
  AssemblyStageRecord,
  CuttingRecord,
  DesignModel,
  FinishingRecord,
  GarmentPart,
  ModelRoutingPieceSummary,
  PackagingVarianceCell,
  QCRecord,
  QCStageType
} from '../types';
import { getPartLabel } from '../types';
import { toLatinDigits } from './latinDigits';
import {
  CustomCuttingUnitLike,
  normalizeCuttingPartType,
  recordMatchesCustomUnit
} from './cuttingUnitMatching';
import { getCardModelParts, normalizeCardPartKey } from './unifiedModelCardHelpers';

export interface ReconciliationUnitDef {
  key: string;
  label: string;
  colorTone: 'blue' | 'emerald' | 'amber' | 'violet' | 'rose' | 'teal';
  garmentPart?: GarmentPart;
  routingGroupId: number | null;
  routingPieceId: number | null;
  subPieceIds: number[];
  cuttingUnitLike?: CustomCuttingUnitLike;
}

export interface ReconciliationStageCount {
  good: number | null;
  defect: number;
}

export interface ReconciliationPartRow {
  unitKey: string;
  unitLabel: string;
  colorTone: ReconciliationUnitDef['colorTone'];
  planned: number | null;
  cut: number;
  beforePrint: ReconciliationStageCount;
  afterPrint: ReconciliationStageCount;
  afterSewing: ReconciliationStageCount;
  finishingScrap: number;
  finishingShortages: number;
  finishingLoss: number;
  finishingRepairs: number;
  expectedNet: number;
  diffFromCut: number | null;
  expectedLeftover: number;
}

export interface ReconciliationCellGroup {
  key: string;
  color: string;
  size: string;
  parts: ReconciliationPartRow[];
  expectedSets: number;
  expectedLeftovers: Record<string, number>;
  totalExpectedLeftover: number;
  actualPackedSets: number | null;
  actualLeftovers: Record<string, number>;
  totalActualLeftover: number;
  packagingDiff: number | null;
  hasVariance: boolean;
}

export interface ReconciliationTotals {
  planned: number | null;
  cut: number;
  beforePrintGood: number;
  beforePrintDefect: number;
  hasBeforePrint: boolean;
  afterPrintGood: number;
  afterPrintDefect: number;
  hasAfterPrint: boolean;
  afterSewingGood: number;
  afterSewingDefect: number;
  hasAfterSewing: boolean;
  finishingScrap: number;
  finishingShortages: number;
  finishingLoss: number;
  finishingRepairs: number;
  expectedNet: number;
  diffFromCut: number | null;
  expectedSets: number;
  expectedLeftovers: number;
  expectedLeftoversByPart: Record<string, number>;
  actualPackedSets: number;
  actualLeftovers: number;
  packagingDiff: number;
  hasActualPackagingData: boolean;
  varianceCellsCount: number;
}

export interface ModelReconciliationResult {
  isMultiPart: boolean;
  units: ReconciliationUnitDef[];
  colors: string[];
  sizes: string[];
  groups: ReconciliationCellGroup[];
  totals: ReconciliationTotals;
}

export interface BuildModelReconciliationInput {
  model: DesignModel;
  cuttingRecords: CuttingRecord[];
  qcRecords: QCRecord[];
  finishingRecords: FinishingRecord[];
  assemblyStageRecords: AssemblyStageRecord[];
  sizes?: string[];
  colors?: string[];
}

const UNIT_TONES: ReconciliationUnitDef['colorTone'][] = [
  'blue',
  'emerald',
  'amber',
  'violet',
  'rose',
  'teal'
];

const safeNonNegInt = (val: unknown): number => {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
};

const cleanTextKey = (raw: unknown): string =>
  toLatinDigits(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim();

const cleanColorLabel = (raw: unknown): string => {
  let text = cleanTextKey(raw);
  if (!text) return '';
  const idx = text.indexOf('(');
  if (idx > 0 && text.slice(idx).includes('راق')) {
    text = text.slice(0, idx).trim();
  }
  return text;
};

const cleanSizeLabel = (raw: unknown): string => cleanTextKey(raw);

const normLookup = (raw: string): string => cleanTextKey(raw).toLowerCase();

const distributeSizeShortageAcrossColors = (
  remainingByColor: Record<string, number>,
  colorsOrder: string[],
  shortageQty: number
): Record<string, number> => {
  const deductions: Record<string, number> = {};
  colorsOrder.forEach((c) => {
    deductions[c] = 0;
  });
  const short = Math.max(0, Math.round(shortageQty || 0));
  if (short <= 0) return deductions;

  const positiveColors = colorsOrder.filter((c) => (remainingByColor[c] || 0) > 0);
  const totalRem = positiveColors.reduce((sum, c) => sum + (remainingByColor[c] || 0), 0);
  if (totalRem <= 0) return deductions;
  if (short >= totalRem) {
    positiveColors.forEach((c) => {
      deductions[c] = remainingByColor[c] || 0;
    });
    return deductions;
  }

  let allocated = 0;
  const remainders: Array<{ frac: number; rem: number; idx: number; color: string }> = [];
  positiveColors.forEach((c, idx) => {
    const remC = remainingByColor[c] || 0;
    const exact = (short * remC) / totalRem;
    const base = Math.min(remC, Math.floor(exact));
    deductions[c] = base;
    allocated += base;
    remainders.push({ frac: exact - base, rem: remC, idx, color: c });
  });

  let leftover = short - allocated;
  if (leftover > 0) {
    remainders.sort((a, b) => b.frac - a.frac || b.rem - a.rem || a.idx - b.idx);
    for (const item of remainders) {
      if (leftover <= 0) break;
      if (deductions[item.color] < item.rem) {
        deductions[item.color] += 1;
        leftover -= 1;
      }
    }
  }
  return deductions;
};

const toneForGarmentPart = (part: GarmentPart, fallbackIndex: number): ReconciliationUnitDef['colorTone'] => {
  if (part === 'shirt') return 'blue';
  if (part === 'pants') return 'emerald';
  if (part === 'jacket') return 'amber';
  if (part === 'single') return 'violet';
  return UNIT_TONES[fallbackIndex % UNIT_TONES.length];
};

const resolveReconciliationUnits = (
  model: DesignModel,
  cuttingRecords: CuttingRecord[],
  qcRecords: QCRecord[],
  finishingRecords: FinishingRecord[]
): ReconciliationUnitDef[] => {
  const isCustom = model.routing_mode === 'custom';
  if (isCustom) {
    const units: ReconciliationUnitDef[] = [];
    const routingGroups = model.routing_groups || [];
    const routingPieces: ModelRoutingPieceSummary[] =
      model.routing_pieces || model.routing_pieces_summary || [];
    const cuttingUnits = model.routing_cutting_units || [];

    routingGroups.forEach((grp, idx) => {
      const numGrpId = Number(grp.id);
      const grpIdVal = Number.isFinite(numGrpId) ? numGrpId : null;
      const grpPieces = routingPieces.filter((p) => Number(p.group_id) === Number(grp.id));
      const matchedCutUnit = cuttingUnits.find(
        (u) => u.routing_group_id != null && Number(u.routing_group_id) === Number(grp.id)
      );
      units.push({
        key: `grp-${grp.id}`,
        label: cleanTextKey(grp.name) || `مجموعة ${toLatinDigits(grp.id)}`,
        colorTone: UNIT_TONES[idx % UNIT_TONES.length],
        routingGroupId: grpIdVal,
        routingPieceId: null,
        subPieceIds: grpPieces.map((p) => Number(p.id)),
        cuttingUnitLike: matchedCutUnit || {
          unit_key: `grp-${grp.id}`,
          routing_group_id: grpIdVal,
          routing_piece_id: null,
          name: grp.name,
          garment_type: grp.garment_type,
          piece_names: grpPieces.map((p) => p.name)
        }
      });
    });

    const standalonePieces = routingPieces.filter((p) => p.group_id == null);
    standalonePieces.forEach((pc) => {
      const numPcId = Number(pc.id);
      const pcIdVal = Number.isFinite(numPcId) ? numPcId : null;
      const matchedCutUnit = cuttingUnits.find(
        (u) => u.routing_piece_id != null && Number(u.routing_piece_id) === Number(pc.id)
      );
      units.push({
        key: `pc-${pc.id}`,
        label: cleanTextKey(pc.name) || `قطعة ${toLatinDigits(pc.id)}`,
        colorTone: UNIT_TONES[units.length % UNIT_TONES.length],
        routingGroupId: null,
        routingPieceId: pcIdVal,
        subPieceIds: pcIdVal !== null ? [pcIdVal] : [],
        cuttingUnitLike: matchedCutUnit || {
          unit_key: `pc-${pc.id}`,
          routing_group_id: null,
          routing_piece_id: pcIdVal,
          name: pc.name,
          garment_type: 'custom',
          piece_names: [pc.name]
        }
      });
    });

    if (units.length > 0) return units;
  }

  // Legacy models
  const baseParts = getCardModelParts(model);
  const seen = new Set<GarmentPart>();
  const orderedParts: GarmentPart[] = [];
  const pushPart = (p: GarmentPart) => {
    if (!seen.has(p)) {
      seen.add(p);
      orderedParts.push(p);
    }
  };
  baseParts.forEach(pushPart);

  // Include any legacy parts present in operational records so nothing is silently omitted
  cuttingRecords.forEach((r) => {
    if (r.is_sub_cut ?? r.isSubCut) return;
    const raw = r.part_type || r.partType || r.part;
    if (raw) pushPart(normalizeCardPartKey(raw));
  });
  qcRecords.forEach((q) => {
    const raw = q.part_type || q.partType;
    if (raw) pushPart(normalizeCardPartKey(raw));
  });
  finishingRecords.forEach((f) => {
    if (f.part_type) pushPart(normalizeCardPartKey(f.part_type));
  });

  if (orderedParts.length === 0) orderedParts.push('single');

  return orderedParts.map((part, idx) => ({
    key: part,
    label: getPartLabel(part),
    colorTone: toneForGarmentPart(part, idx),
    garmentPart: part,
    routingGroupId: null,
    routingPieceId: null,
    subPieceIds: []
  }));
};

const qcMatchesUnit = (
  q: QCRecord,
  unit: ReconciliationUnitDef,
  isCustom: boolean
): boolean => {
  if (isCustom && (unit.routingGroupId != null || unit.routingPieceId != null)) {
    const qGrp = q.routing_group_id ?? q.routingGroupId ?? null;
    const qPc = q.routing_piece_id ?? q.routingPieceId ?? null;
    if (unit.routingGroupId != null) {
      if (qGrp != null && Number(qGrp) === Number(unit.routingGroupId)) return true;
      if (qPc != null && unit.subPieceIds.includes(Number(qPc))) return true;
      return false;
    }
    if (unit.routingPieceId != null) {
      return qPc != null && Number(qPc) === Number(unit.routingPieceId);
    }
  }
  const rawPart = q.part_type || q.partType || 'shirt';
  if (unit.garmentPart) {
    return normalizeCardPartKey(rawPart) === unit.garmentPart;
  }
  const normCut = normalizeCuttingPartType(rawPart);
  const unitNorm = normalizeCuttingPartType(unit.label);
  return Boolean(normCut && unitNorm && normCut === unitNorm);
};

const finishingMatchesUnit = (
  f: FinishingRecord,
  unit: ReconciliationUnitDef,
  isCustom: boolean
): boolean => {
  if (isCustom && (unit.routingGroupId != null || unit.routingPieceId != null)) {
    if (unit.routingGroupId != null) {
      if (f.routing_group_id != null && Number(f.routing_group_id) === Number(unit.routingGroupId)) {
        return true;
      }
      if (String(f.part_type || '').trim() === `grp-${unit.routingGroupId}`) return true;
      return false;
    }
    if (unit.routingPieceId != null) {
      if (f.routing_piece_id != null && Number(f.routing_piece_id) === Number(unit.routingPieceId)) {
        return true;
      }
      if (String(f.part_type || '').trim() === `pc-${unit.routingPieceId}`) return true;
      return false;
    }
  }
  if (f.routing_group_id != null || f.routing_piece_id != null) return false;
  if (unit.garmentPart) {
    return normalizeCardPartKey(f.part_type || f.piece_label || 'shirt') === unit.garmentPart;
  }
  return false;
};

/**
 * يبني مصفوفة المطابقة الشاملة للموديل (لون × مقاس × قطعة × مرحلة)
 * اعتماداً على سجلات القص، الفرز والكنترول، التشطيب، والتعبئة والتغليف — بدون أي طلبات شبكة.
 */
export const buildModelReconciliationMatrix = ({
  model,
  cuttingRecords,
  qcRecords,
  finishingRecords,
  assemblyStageRecords,
  sizes: seedSizes = [],
  colors: seedColors = []
}: BuildModelReconciliationInput): ModelReconciliationResult => {
  const mCuts = cuttingRecords.filter((r) => r.model_id === model.id && !(r.is_sub_cut ?? r.isSubCut));
  const mQc = qcRecords.filter((q) => q.model_id === model.id);
  const mFin = finishingRecords.filter((f) => f.model_id === model.id);
  const mAsm = assemblyStageRecords.filter((a) => a.model_id === model.id);
  const packRec = mAsm.find((r) => r.stage === 'packaging') || null;
  const packMatrix =
    packRec?.packaging_variance_matrix && typeof packRec.packaging_variance_matrix === 'object'
      ? packRec.packaging_variance_matrix
      : null;

  const isCustom = model.routing_mode === 'custom';
  const units = resolveReconciliationUnits(model, mCuts, mQc, mFin);
  const isMultiPart = units.length > 1;
  const allCustomCutUnits = units
    .map((u) => u.cuttingUnitLike)
    .filter((u): u is CustomCuttingUnitLike => Boolean(u));

  // 1) Collect & normalize canonical Colors and Sizes (preserving model ordering)
  const colorsOrder: string[] = [];
  const seenColors = new Set<string>();
  const sizesOrder: string[] = [];
  const seenSizes = new Set<string>();

  const registerColor = (raw: unknown) => {
    const clean = cleanColorLabel(raw);
    if (!clean) return;
    const lk = clean.toLowerCase();
    if (!seenColors.has(lk)) {
      seenColors.add(lk);
      colorsOrder.push(clean);
    }
  };

  const registerSize = (raw: unknown) => {
    const clean = cleanSizeLabel(raw);
    if (!clean) return;
    const lk = clean.toLowerCase();
    if (!seenSizes.has(lk)) {
      seenSizes.add(lk);
      sizesOrder.push(clean);
    }
  };

  seedSizes.forEach(registerSize);
  seedColors.forEach(registerColor);

  mCuts.forEach((rec) => {
    const layers = rec.color_layers || rec.colorLayers || [];
    if (layers.length > 0) {
      layers.forEach((lay) => registerColor(lay.color_name || lay.colorName));
    } else {
      registerColor(rec.color_name || rec.colorName);
    }
  });

  mQc.forEach((q) => {
    if (q.color_name) registerColor(q.color_name);
    if (q.size) registerSize(q.size);
  });

  mFin.forEach((f) => {
    const dm = f.defects_matrix;
    if (!dm || typeof dm !== 'object') return;
    (dm.colors || []).forEach(registerColor);
    (dm.sizes || []).forEach(registerSize);
    if (dm.cells && typeof dm.cells === 'object') {
      Object.entries(dm.cells).forEach(([c, sMap]) => {
        registerColor(c);
        if (sMap && typeof sMap === 'object') {
          Object.keys(sMap).forEach(registerSize);
        }
      });
    }
    if (dm.shortages && typeof dm.shortages === 'object') {
      Object.keys(dm.shortages).forEach(registerSize);
    }
  });

  if (packMatrix) {
    (packMatrix.colors || []).forEach(registerColor);
    (packMatrix.sizes || []).forEach(registerSize);
    if (packMatrix.cells && typeof packMatrix.cells === 'object') {
      Object.entries(packMatrix.cells).forEach(([c, sMap]) => {
        registerColor(c);
        if (sMap && typeof sMap === 'object') {
          Object.keys(sMap).forEach(registerSize);
        }
      });
    }
  }

  if (colorsOrder.length === 0 && (mCuts.length > 0 || mQc.length > 0 || mFin.length > 0)) {
    registerColor('بدون لون');
  }
  if (sizesOrder.length === 0 && colorsOrder.length > 0) {
    registerSize('كل المقاسات');
  }

  const canonColor = new Map<string, string>();
  colorsOrder.forEach((c) => canonColor.set(c.toLowerCase(), c));
  const canonSize = new Map<string, string>();
  sizesOrder.forEach((s) => canonSize.set(s.toLowerCase(), s));

  const unitKeys = units.map((u) => u.key);

  // Initialize per-unit matrices
  const makeZeroGrid = () => {
    const grid: Record<string, Record<string, number>> = {};
    colorsOrder.forEach((c) => {
      grid[c] = {};
      sizesOrder.forEach((s) => {
        grid[c][s] = 0;
      });
    });
    return grid;
  };

  const cutByUnit: Record<string, Record<string, Record<string, number>>> = {};
  const qcByUnit: Record<
    string,
    Record<QCStageType, Record<string, Record<string, ReconciliationStageCount>>>
  > = {};
  const finScrapByUnit: Record<string, Record<string, Record<string, number>>> = {};
  const finShortByUnit: Record<string, Record<string, Record<string, number>>> = {};
  const finRepairByUnit: Record<string, Record<string, Record<string, number>>> = {};

  units.forEach((u) => {
    cutByUnit[u.key] = makeZeroGrid();
    finScrapByUnit[u.key] = makeZeroGrid();
    finShortByUnit[u.key] = makeZeroGrid();
    finRepairByUnit[u.key] = makeZeroGrid();
    qcByUnit[u.key] = {
      before_print: {},
      after_print: {},
      after_sewing: {}
    };
    (['before_print', 'after_print', 'after_sewing'] as QCStageType[]).forEach((st) => {
      colorsOrder.forEach((c) => {
        qcByUnit[u.key][st][c] = {};
        sizesOrder.forEach((s) => {
          qcByUnit[u.key][st][c][s] = { good: null, defect: 0 };
        });
      });
    });
  });

  // 2) Populate Cutting counts per (unit, color, size)
  const numSizes = sizesOrder.length;
  units.forEach((unit) => {
    const matchedCuts = mCuts.filter((rec) => {
      if (isCustom && unit.cuttingUnitLike && allCustomCutUnits.length > 0) {
        return recordMatchesCustomUnit(rec, unit.cuttingUnitLike, allCustomCutUnits);
      }
      if (unit.garmentPart) {
        const rawPart = rec.part_type || rec.partType || rec.part || 'shirt';
        return normalizeCardPartKey(rawPart) === unit.garmentPart;
      }
      return true;
    });

    matchedCuts.forEach((rec) => {
      const layers = rec.color_layers || rec.colorLayers || [];
      const ppl = safeNonNegInt(rec.pieces_per_layer ?? rec.piecesPerLayer);
      const specs: Array<{ color: string; layersCnt: number; piecesCnt: number }> =
        layers.length > 0
          ? layers.map((lay) => ({
              color: cleanColorLabel(lay.color_name || lay.colorName),
              layersCnt: safeNonNegInt(lay.layers_count ?? lay.layersCount),
              piecesCnt: safeNonNegInt(lay.pieces_count ?? lay.piecesCount)
            }))
          : [
              {
                color: cleanColorLabel(rec.color_name || rec.colorName) || 'بدون لون',
                layersCnt: safeNonNegInt(rec.layers_count ?? rec.layersCount),
                piecesCnt: safeNonNegInt(rec.pieces_count ?? rec.piecesCount ?? rec.cut_pieces)
              }
            ];

      specs.forEach(({ color, layersCnt, piecesCnt }) => {
        const cc = canonColor.get(color.toLowerCase());
        if (!cc || numSizes === 0) return;

        let totalPcs = piecesCnt > 0 ? piecesCnt : layersCnt > 0 && ppl > 0 ? layersCnt * ppl : 0;
        if (totalPcs <= 0 && layersCnt > 0) {
          totalPcs = layersCnt * numSizes;
        }

        let perSize: number[];
        if (numSizes === 1) {
          perSize = [totalPcs];
        } else if (ppl > 0 && ppl % numSizes === 0 && layersCnt > 0) {
          const ratio = Math.floor(ppl / numSizes);
          perSize = sizesOrder.map(() => layersCnt * ratio);
        } else if (totalPcs > 0) {
          const base = Math.floor(totalPcs / numSizes);
          const rem = totalPcs % numSizes;
          perSize = sizesOrder.map((_, idx) => base + (idx < rem ? 1 : 0));
        } else {
          perSize = sizesOrder.map(() => 0);
        }

        sizesOrder.forEach((sz, idx) => {
          cutByUnit[unit.key][cc][sz] += perSize[idx];
        });
      });
    });
  });

  // 3) Populate QC counts per (unit, stage, color, size)
  // For custom routing groups with multiple sub-pieces, aggregate per sub-piece (latest cycle) and take min(good), sum(defect).
  const qcStages: QCStageType[] = ['before_print', 'after_print', 'after_sewing'];
  units.forEach((unit) => {
    const unitQc = mQc.filter((q) => qcMatchesUnit(q, unit, isCustom));
    qcStages.forEach((stage) => {
      const stageRows = unitQc.filter((q) => q.stage === stage);
      if (stageRows.length === 0) return;

      // Group by (color, size, subPieceKey) keeping latest cycle for good and summing defects
      const cellSubMap = new Map<
        string,
        Map<string, { maxCycle: number; good: number; defect: number }>
      >();

      stageRows.forEach((q) => {
        const cc =
          canonColor.get(cleanColorLabel(q.color_name).toLowerCase()) ||
          (colorsOrder.length === 1 ? colorsOrder[0] : undefined);
        const ss =
          canonSize.get(cleanSizeLabel(q.size).toLowerCase()) ||
          (sizesOrder.length === 1 ? sizesOrder[0] : undefined);
        if (!cc || !ss) return;

        const good = safeNonNegInt(q.good_qty ?? q.counted_pieces);
        const defect = safeNonNegInt(q.defect_qty ?? q.defect_pieces);
        const cycle = Math.max(1, safeNonNegInt(q.cycle_number ?? q.cycleNumber ?? 1));
        const subKey =
          isCustom && unit.routingGroupId != null && (q.routing_piece_id ?? q.routingPieceId) != null
            ? `pc-${q.routing_piece_id ?? q.routingPieceId}`
            : 'main';

        const cellId = `${cc}\u0000${ss}`;
        if (!cellSubMap.has(cellId)) cellSubMap.set(cellId, new Map());
        const subMap = cellSubMap.get(cellId)!;
        const prev = subMap.get(subKey);
        if (!prev) {
          subMap.set(subKey, { maxCycle: cycle, good, defect });
        } else if (cycle > prev.maxCycle) {
          subMap.set(subKey, { maxCycle: cycle, good, defect: prev.defect + defect });
        } else if (cycle === prev.maxCycle) {
          subMap.set(subKey, {
            maxCycle: cycle,
            good: prev.good + good,
            defect: prev.defect + defect
          });
        } else {
          subMap.set(subKey, {
            maxCycle: prev.maxCycle,
            good: prev.good,
            defect: prev.defect + defect
          });
        }
      });

      cellSubMap.forEach((subMap, cellId) => {
        const [cc, ss] = cellId.split('\u0000');
        const entries = Array.from(subMap.values());
        if (entries.length === 0) return;
        const goodVal =
          entries.length > 1
            ? Math.min(...entries.map((e) => e.good))
            : entries[0].good;
        const defectVal = entries.reduce((sum, e) => sum + e.defect, 0);
        qcByUnit[unit.key][stage][cc][ss] = { good: goodVal, defect: defectVal };
      });
    });
  });

  // 4) Populate Finishing scrap, repairs, and shortages per (unit, color, size)
  units.forEach((unit) => {
    const unitFin = mFin.filter((f) => finishingMatchesUnit(f, unit, isCustom));
    const sizeLevelShortages: Record<string, number> = {};
    sizesOrder.forEach((s) => {
      sizeLevelShortages[s] = 0;
    });

    unitFin.forEach((frec) => {
      const dm = frec.defects_matrix;
      if (!dm || typeof dm !== 'object') return;
      if (dm.cells && typeof dm.cells === 'object') {
        Object.entries(dm.cells).forEach(([rawC, sMap]) => {
          const cc = canonColor.get(cleanColorLabel(rawC).toLowerCase());
          if (!cc || !sMap || typeof sMap !== 'object') return;
          Object.entries(sMap).forEach(([rawS, entry]) => {
            const ss = canonSize.get(cleanSizeLabel(rawS).toLowerCase());
            if (!ss || !entry || typeof entry !== 'object') return;
            finScrapByUnit[unit.key][cc][ss] += safeNonNegInt(entry.scrap);
            finRepairByUnit[unit.key][cc][ss] += safeNonNegInt(entry.repairs);
          });
        });
      }
      if (dm.shortages && typeof dm.shortages === 'object') {
        Object.entries(dm.shortages).forEach(([rawS, val]) => {
          const ss = canonSize.get(cleanSizeLabel(rawS).toLowerCase());
          if (!ss) return;
          sizeLevelShortages[ss] += safeNonNegInt(val);
        });
      }
    });

    // Distribute size-level shortages proportionally across colors based on latest pre-finishing count minus scrap
    sizesOrder.forEach((ss) => {
      const shTotal = sizeLevelShortages[ss] || 0;
      if (shTotal <= 0) return;
      const remByColor: Record<string, number> = {};
      colorsOrder.forEach((cc) => {
        const latestBase =
          qcByUnit[unit.key].after_sewing[cc][ss].good ??
          qcByUnit[unit.key].after_print[cc][ss].good ??
          qcByUnit[unit.key].before_print[cc][ss].good ??
          cutByUnit[unit.key][cc][ss];
        remByColor[cc] = Math.max(0, latestBase - finScrapByUnit[unit.key][cc][ss]);
      });
      const dist = distributeSizeShortageAcrossColors(remByColor, colorsOrder, shTotal);
      colorsOrder.forEach((cc) => {
        finShortByUnit[unit.key][cc][ss] += dist[cc] || 0;
      });
    });
  });

  // Helper to read packaging_variance_matrix cell safely
  const readPackagingCell = (color: string, size: string): PackagingVarianceCell | null => {
    if (!packMatrix?.cells || typeof packMatrix.cells !== 'object') return null;
    const byColor =
      packMatrix.cells[color] ||
      Object.entries(packMatrix.cells).find(
        ([k]) => normLookup(cleanColorLabel(k)) === color.toLowerCase()
      )?.[1];
    if (!byColor || typeof byColor !== 'object') return null;
    return (
      byColor[size] ||
      Object.entries(byColor).find(([k]) => normLookup(cleanSizeLabel(k)) === size.toLowerCase())?.[1] ||
      null
    );
  };

  // 5) Assemble groups & totals
  const groups: ReconciliationCellGroup[] = [];
  const expectedLeftoversByPart: Record<string, number> = {};
  unitKeys.forEach((uk) => {
    expectedLeftoversByPart[uk] = 0;
  });

  let totalCut = 0;
  let totalBpGood = 0;
  let totalBpDefect = 0;
  let hasBeforePrint = false;
  let totalApGood = 0;
  let totalApDefect = 0;
  let hasAfterPrint = false;
  let totalAsGood = 0;
  let totalAsDefect = 0;
  let hasAfterSewing = false;
  let totalFinScrap = 0;
  let totalFinShort = 0;
  let totalFinRepairs = 0;
  let totalExpectedNet = 0;
  let totalDiffFromCutAcc = 0;
  let hasAnyDiffFromCut = false;
  let totalExpectedSets = 0;
  let totalExpectedLeftovers = 0;
  let totalActualPackedSets = 0;
  let totalActualLeftovers = 0;
  let totalPackagingDiff = 0;
  let hasActualPackagingData = false;
  let varianceCellsCount = 0;

  colorsOrder.forEach((color) => {
    sizesOrder.forEach((size) => {
      const partRows: ReconciliationPartRow[] = units.map((u) => {
        const cut = cutByUnit[u.key][color][size] || 0;
        const bp = qcByUnit[u.key].before_print[color][size];
        const ap = qcByUnit[u.key].after_print[color][size];
        const as = qcByUnit[u.key].after_sewing[color][size];
        const scrap = finScrapByUnit[u.key][color][size] || 0;
        const shortages = finShortByUnit[u.key][color][size] || 0;
        const repairs = finRepairByUnit[u.key][color][size] || 0;
        const loss = scrap + shortages;

        const baseCount =
          as.good !== null
            ? as.good
            : ap.good !== null
              ? ap.good
              : bp.good !== null
                ? bp.good
                : cut;
        const expectedNet = Math.max(0, baseCount - loss);
        const diffFromCut = cut > 0 ? expectedNet - cut : null;

        return {
          unitKey: u.key,
          unitLabel: u.label,
          colorTone: u.colorTone,
          planned: null,
          cut,
          beforePrint: bp,
          afterPrint: ap,
          afterSewing: as,
          finishingScrap: scrap,
          finishingShortages: shortages,
          finishingLoss: loss,
          finishingRepairs: repairs,
          expectedNet,
          diffFromCut,
          expectedLeftover: 0
        };
      });

      const expectedSets = isMultiPart
        ? Math.min(...partRows.map((p) => p.expectedNet))
        : partRows[0]?.expectedNet || 0;

      const expectedLeftovers: Record<string, number> = {};
      let totalCellExpLeft = 0;
      partRows.forEach((row) => {
        const lv = isMultiPart ? Math.max(0, row.expectedNet - expectedSets) : 0;
        row.expectedLeftover = lv;
        expectedLeftovers[row.unitKey] = lv;
        totalCellExpLeft += lv;
        expectedLeftoversByPart[row.unitKey] = (expectedLeftoversByPart[row.unitKey] || 0) + lv;
      });

      const packCell = readPackagingCell(color, size);
      const hasPacked =
        packCell !== null &&
        packCell.packed_sets !== undefined &&
        packCell.packed_sets !== null;
      const actualPackedSets = hasPacked ? safeNonNegInt(packCell?.packed_sets) : null;
      const actualLeftovers: Record<string, number> = {};
      let cellActLeftSum = 0;
      if (packCell?.leftovers && typeof packCell.leftovers === 'object') {
        Object.entries(packCell.leftovers).forEach(([pk, val]) => {
          const n = safeNonNegInt(val);
          if (n > 0) {
            actualLeftovers[pk] = n;
            cellActLeftSum += n;
          }
        });
      }
      if (cellActLeftSum === 0 && safeNonNegInt(packCell?.actual_leftover) > 0) {
        const fb = safeNonNegInt(packCell?.actual_leftover);
        actualLeftovers[unitKeys[0] || 'single'] = fb;
        cellActLeftSum = fb;
      }

      const packagingDiff = actualPackedSets !== null ? actualPackedSets - expectedSets : null;

      // Skip completely empty (color × size) rows only if there is zero activity across every stage AND model has other populated rows
      const cellHasAnyActivity =
        partRows.some(
          (p) =>
            p.cut > 0 ||
            p.beforePrint.good !== null ||
            p.afterPrint.good !== null ||
            p.afterSewing.good !== null ||
            p.finishingLoss > 0 ||
            p.finishingRepairs > 0
        ) ||
        actualPackedSets !== null ||
        cellActLeftSum > 0;

      const hasVariance =
        partRows.some(
          (p) =>
            (p.diffFromCut !== null && p.diffFromCut !== 0) ||
            p.finishingLoss > 0 ||
            p.beforePrint.defect > 0 ||
            p.afterPrint.defect > 0 ||
            p.afterSewing.defect > 0
        ) ||
        totalCellExpLeft > 0 ||
        (packagingDiff !== null && packagingDiff !== 0) ||
        cellActLeftSum > 0;

      if (hasVariance) varianceCellsCount += 1;

      // Accumulate totals
      partRows.forEach((p) => {
        totalCut += p.cut;
        if (p.beforePrint.good !== null) {
          hasBeforePrint = true;
          totalBpGood += p.beforePrint.good;
        }
        totalBpDefect += p.beforePrint.defect;
        if (p.afterPrint.good !== null) {
          hasAfterPrint = true;
          totalApGood += p.afterPrint.good;
        }
        totalApDefect += p.afterPrint.defect;
        if (p.afterSewing.good !== null) {
          hasAfterSewing = true;
          totalAsGood += p.afterSewing.good;
        }
        totalAsDefect += p.afterSewing.defect;
        totalFinScrap += p.finishingScrap;
        totalFinShort += p.finishingShortages;
        totalFinRepairs += p.finishingRepairs;
        totalExpectedNet += p.expectedNet;
        if (p.diffFromCut !== null) {
          hasAnyDiffFromCut = true;
          totalDiffFromCutAcc += p.diffFromCut;
        }
      });

      totalExpectedSets += expectedSets;
      totalExpectedLeftovers += totalCellExpLeft;
      if (actualPackedSets !== null) {
        hasActualPackagingData = true;
        totalActualPackedSets += actualPackedSets;
        totalPackagingDiff += packagingDiff || 0;
      }
      if (cellActLeftSum > 0) {
        hasActualPackagingData = true;
        totalActualLeftovers += cellActLeftSum;
      }

      if (cellHasAnyActivity || (colorsOrder.length <= 6 && sizesOrder.length <= 6)) {
        groups.push({
          key: `${color}::${size}`,
          color,
          size,
          parts: partRows,
          expectedSets,
          expectedLeftovers,
          totalExpectedLeftover: totalCellExpLeft,
          actualPackedSets,
          actualLeftovers,
          totalActualLeftover: cellActLeftSum,
          packagingDiff,
          hasVariance
        });
      }
    });
  });

  const targetQty = safeNonNegInt(model.target_cut_quantity);

  return {
    isMultiPart,
    units,
    colors: colorsOrder,
    sizes: sizesOrder,
    groups,
    totals: {
      planned: targetQty > 0 ? targetQty : null,
      cut: totalCut,
      beforePrintGood: totalBpGood,
      beforePrintDefect: totalBpDefect,
      hasBeforePrint,
      afterPrintGood: totalApGood,
      afterPrintDefect: totalApDefect,
      hasAfterPrint,
      afterSewingGood: totalAsGood,
      afterSewingDefect: totalAsDefect,
      hasAfterSewing,
      finishingScrap: totalFinScrap,
      finishingShortages: totalFinShort,
      finishingLoss: totalFinScrap + totalFinShort,
      finishingRepairs: totalFinRepairs,
      expectedNet: totalExpectedNet,
      diffFromCut: hasAnyDiffFromCut ? totalDiffFromCutAcc : null,
      expectedSets: totalExpectedSets,
      expectedLeftovers: totalExpectedLeftovers,
      expectedLeftoversByPart,
      actualPackedSets: totalActualPackedSets,
      actualLeftovers: totalActualLeftovers,
      packagingDiff: totalPackagingDiff,
      hasActualPackagingData,
      varianceCellsCount
    }
  };
};
