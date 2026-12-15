import {
  AssemblyStageRecord,
  FinishingRecord,
  GarmentPart,
  Model,
  PrintDispatch,
  QCStageType,
  SewingDispatch,
  getPartLabel
} from '../types';

export interface PrintFacilityBadge {
  facilityLabel: string;
  facilityName: string;
  printshopName?: string;
  sewingWorkshopName?: string;
  finishingWorkshopName?: string;
  ironingWorkshopName?: string;
}

const defaultNormalizePartKey = (raw?: string | null): GarmentPart => {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'shirt';
  if (s === 'pants' || s.includes('بنطلون') || s.includes('بنطال') || s.includes('pant') || s.includes('شورت')) {
    return 'pants';
  }
  if (s === 'jacket' || s.includes('جاكيت') || s.includes('معطف') || s.includes('سويت')) {
    return 'jacket';
  }
  if (s === 'single' || s.includes('قطعة واحدة') || s.includes('كامل')) {
    return 'single';
  }
  return 'shirt';
};

const uniqueJoined = (values: (string | undefined | null)[], sep = ' / '): string => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const clean = String(v || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.join(sep);
};

/**
 * Resolves the printshop(s) for a model (supports both Legacy and Dynamic Visual Routing piece/cycle).
 * Multiple printshops are joined cleanly with " / ".
 */
export function resolvePrintshopsForPrint(params: {
  model: Model;
  printDispatches: PrintDispatch[];
  part?: GarmentPart;
  routingPieceId?: number | null;
  cycleNumber?: number | null;
  normalizePartKey?: (raw?: string | null) => GarmentPart;
}): string {
  const {
    model,
    printDispatches,
    part,
    routingPieceId,
    cycleNumber,
    normalizePartKey = defaultNormalizePartKey
  } = params;

  const modelDisps = (printDispatches || []).filter((d) => d.model_id === model.id);

  let scoped: PrintDispatch[] = [];
  if (routingPieceId && Number(routingPieceId) > 0) {
    const pieceMatches = modelDisps.filter(
      (d) => Number(d.routing_piece_id ?? d.routingPieceId ?? 0) === Number(routingPieceId)
    );
    if (cycleNumber && Number(cycleNumber) > 0) {
      const cycleMatches = pieceMatches.filter(
        (d) => Number(d.cycle_number ?? d.cycleNumber ?? 1) === Number(cycleNumber)
      );
      scoped = cycleMatches.length > 0 ? cycleMatches : pieceMatches;
    } else {
      scoped = pieceMatches;
    }
  }

  if (scoped.length === 0 && part) {
    scoped = modelDisps.filter(
      (d) =>
        normalizePartKey(d.piece_type) === part ||
        (d.piece_label && normalizePartKey(d.piece_label) === part) ||
        (d.routing_piece_name && normalizePartKey(d.routing_piece_name) === part)
    );
  }

  if (scoped.length === 0) {
    scoped = modelDisps;
  }

  const joined = uniqueJoined(scoped.map((d) => d.shop_name));
  if (joined) return joined;

  return String(model.print_house_name || model.print_house || '').trim();
}

/**
 * Resolves the sewing workshop(s) for a model, piece, or Dynamic Routing group.
 * For Dynamic Routing: matches routing_group_id / routing_piece_id first so each piece/group prints its own workshop.
 */
export function resolveSewingWorkshopsForPrint(params: {
  model: Model;
  sewingDispatches: SewingDispatch[];
  part?: GarmentPart;
  routingGroupId?: number | null;
  routingPieceId?: number | null;
  pieceLabel?: string;
  includePartSuffixWhenMultiple?: boolean;
  normalizePartKey?: (raw?: string | null) => GarmentPart;
}): string {
  const {
    model,
    sewingDispatches,
    part,
    routingGroupId,
    routingPieceId,
    pieceLabel,
    includePartSuffixWhenMultiple = false,
    normalizePartKey = defaultNormalizePartKey
  } = params;

  const modelDisps = (sewingDispatches || []).filter((d) => d.model_id === model.id);

  // If a routingPieceId belongs to a routing group on this model, resolve its group_id too.
  let effectiveGroupId = routingGroupId && Number(routingGroupId) > 0 ? Number(routingGroupId) : null;
  if (!effectiveGroupId && routingPieceId && Number(routingPieceId) > 0 && Array.isArray(model.routing_pieces)) {
    const matchedPiece = model.routing_pieces.find((p) => Number(p.id) === Number(routingPieceId));
    if (matchedPiece && matchedPiece.group_id) {
      effectiveGroupId = Number(matchedPiece.group_id);
    }
  }

  let scoped: SewingDispatch[] = [];
  if (effectiveGroupId) {
    scoped = modelDisps.filter(
      (d) => Number(d.routing_group_id ?? d.routingGroupId ?? 0) === effectiveGroupId
    );
  }
  if (scoped.length === 0 && routingPieceId && Number(routingPieceId) > 0) {
    scoped = modelDisps.filter(
      (d) => Number(d.routing_piece_id ?? d.routingPieceId ?? 0) === Number(routingPieceId)
    );
  }
  if (scoped.length === 0 && pieceLabel) {
    const normLabel = String(pieceLabel).trim().toLowerCase();
    scoped = modelDisps.filter(
      (d) =>
        String(d.routing_group_name || '').trim().toLowerCase() === normLabel ||
        String(d.routing_piece_name || '').trim().toLowerCase() === normLabel ||
        String(d.piece_label || '').trim().toLowerCase() === normLabel ||
        String(d.piece_type || '').trim().toLowerCase() === normLabel
    );
  }
  if (scoped.length === 0 && part) {
    scoped = modelDisps.filter(
      (d) =>
        normalizePartKey(d.piece_type) === part ||
        (d.piece_label && normalizePartKey(d.piece_label) === part) ||
        (d.routing_group_name && normalizePartKey(d.routing_group_name) === part) ||
        (d.routing_piece_name && normalizePartKey(d.routing_piece_name) === part)
    );
  }
  if (scoped.length === 0 && !effectiveGroupId && !routingPieceId && !part) {
    scoped = modelDisps;
  }

  if (scoped.length > 0) {
    const uniqueNames = Array.from(
      new Set(scoped.map((d) => String(d.workshop_name || '').trim()).filter(Boolean))
    );
    if (includePartSuffixWhenMultiple && uniqueNames.length > 1) {
      return uniqueJoined(
        scoped.map((d) => {
          const w = String(d.workshop_name || '').trim();
          if (!w) return '';
          const pLabel =
            d.routing_group_name ||
            d.routing_piece_name ||
            d.piece_label ||
            (d.piece_type ? getPartLabel(normalizePartKey(d.piece_type)) : '');
          return pLabel ? `${w} (${pLabel})` : w;
        })
      );
    }
    return uniqueNames.join(' / ');
  }

  // Fallback to all model dispatches if part had no specific dispatch
  if (modelDisps.length > 0 && !part && !effectiveGroupId && !routingPieceId) {
    return uniqueJoined(modelDisps.map((d) => d.workshop_name));
  }

  // Legacy model-level fallback
  if (part === 'shirt') {
    return String(model.sewing_shirt_workshop || model.sewing_workshop || '').trim();
  }
  if (part === 'pants') {
    return String(model.sewing_pants_workshop || model.sewing_workshop || '').trim();
  }
  return String(
    model.sewing_workshop ||
      uniqueJoined([model.sewing_shirt_workshop, model.sewing_pants_workshop]) ||
      ''
  ).trim();
}

export function resolveFinishingWorkshopsForPrint(
  finishingRecords: FinishingRecord[],
  modelId: string
): string {
  return uniqueJoined(
    (finishingRecords || [])
      .filter((r) => r.model_id === modelId)
      .map((r) => r.vendor_name)
  );
}

export function resolveIroningWorkshopsForPrint(
  assemblyStageRecords: AssemblyStageRecord[],
  modelId: string
): string {
  return uniqueJoined(
    (assemblyStageRecords || [])
      .filter((r) => r.model_id === modelId && r.stage === 'ironing')
      .map((r) => r.vendor_name)
  );
}

/**
 * Convenience resolver for QC print sheets (Post-Printing QC and Post-Sewing QC).
 */
export function resolveQCFacilityForPrint(params: {
  stage: QCStageType;
  model: Model;
  part?: GarmentPart;
  routingGroupId?: number | null;
  routingPieceId?: number | null;
  cycleNumber?: number | null;
  pieceLabel?: string;
  printDispatches: PrintDispatch[];
  sewingDispatches: SewingDispatch[];
  normalizePartKey?: (raw?: string | null) => GarmentPart;
}): PrintFacilityBadge | null {
  const {
    stage,
    model,
    part,
    routingGroupId,
    routingPieceId,
    cycleNumber,
    pieceLabel,
    printDispatches,
    sewingDispatches,
    normalizePartKey
  } = params;

  if (stage === 'after_print') {
    const printshopName = resolvePrintshopsForPrint({
      model,
      printDispatches,
      part,
      routingPieceId,
      cycleNumber,
      normalizePartKey
    });
    if (!printshopName) return null;
    return {
      facilityLabel: 'المطبعة',
      facilityName: printshopName,
      printshopName
    };
  }

  if (stage === 'after_sewing') {
    const sewingWorkshopName = resolveSewingWorkshopsForPrint({
      model,
      sewingDispatches,
      part,
      routingGroupId,
      routingPieceId,
      pieceLabel,
      includePartSuffixWhenMultiple: !part && !routingGroupId && !routingPieceId,
      normalizePartKey
    });
    if (!sewingWorkshopName) return null;
    return {
      facilityLabel: 'ورشة المكن',
      facilityName: sewingWorkshopName,
      sewingWorkshopName
    };
  }

  return null;
}
