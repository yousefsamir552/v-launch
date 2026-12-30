import type { CuttingRecord, ModelRoutingCuttingUnit } from '../types';

export type CanonicalCuttingPart = 'shirt' | 'pants' | 'jacket' | '';

const JACKET_TOKENS = [
  'jacket',
  'coat',
  'sweatshirt',
  'hoodie',
  'cardigan',
  'vest',
  'جاكيت',
  'جاكت',
  'سويتشيرت',
  'سويتشرت',
  'سويت شيرت',
  'هودي',
  'معطف',
  'بليزر',
  'فيست'
] as const;

const PANTS_TOKENS = [
  'pants',
  'pant',
  'trouser',
  'trousers',
  'shorts',
  'short',
  'bermuda',
  'legging',
  'بنطلون',
  'بنطال',
  'شورت',
  'برمودا',
  'سروال'
] as const;

const SHIRT_TOKENS = [
  't-shirt',
  'tshirt',
  'shirt',
  'tee',
  'top',
  'polo',
  'body',
  'تيشيرت',
  'تيشرت',
  'تي شيرت',
  'توب',
  'قميص',
  'بلوزة',
  'بلوزه',
  'بودي',
  'بولو',
  'صدر',
  'كم',
  'ضهر',
  'ظهر',
  'كابيشو'
] as const;

/**
 * يطبّع مسمى نوع القطعة (إنجليزي أو عربي) إلى التصنيف القياسي (shirt / pants / jacket)
 * أو سلسلة فارغة '' عند عدم وجود تطابق واضح (دون إسقاط تعسفي إلى shirt).
 */
export function normalizeCuttingPartType(value?: string | null): CanonicalCuttingPart {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw === 'custom' || raw === 'single') return '';

  if ((JACKET_TOKENS as readonly string[]).includes(raw)) return 'jacket';
  if ((PANTS_TOKENS as readonly string[]).includes(raw)) return 'pants';
  if ((SHIRT_TOKENS as readonly string[]).includes(raw)) return 'shirt';

  // فحص الجزئيات: jacket قبل shirt حتى لا تتطابق «سويتشيرت» مع «شيرت»
  if (JACKET_TOKENS.some((tok) => raw.includes(tok))) return 'jacket';
  if (PANTS_TOKENS.some((tok) => raw.includes(tok))) return 'pants';
  if (SHIRT_TOKENS.some((tok) => raw.includes(tok))) return 'shirt';

  return '';
}

export interface CustomCuttingUnitLike {
  unit_key?: string;
  routing_group_id?: number | null;
  routing_piece_id?: number | null;
  name?: string | null;
  garment_type?: string | null;
  piece_names?: string[] | null;
}

/**
 * يستنتج نوع القطعة القياسي لوحدة قص ديناميكية عبر garment_type ثم اسم الوحدة ثم أسماء قطعها الفرعية.
 */
export function resolveCustomUnitPartType(unit: CustomCuttingUnitLike): CanonicalCuttingPart {
  const rawGt = String(unit.garment_type || '').trim().toLowerCase();
  if (rawGt && rawGt !== 'custom') {
    const fromGt = normalizeCuttingPartType(rawGt);
    if (fromGt) return fromGt;
  }
  const fromName = normalizeCuttingPartType(unit.name);
  if (fromName) return fromName;
  if (Array.isArray(unit.piece_names)) {
    for (const pname of unit.piece_names) {
      const fromPiece = normalizeCuttingPartType(pname);
      if (fromPiece) return fromPiece;
    }
  }
  return '';
}

function unitIdentity(unit: CustomCuttingUnitLike): string {
  if (unit.unit_key) return unit.unit_key;
  if (unit.routing_group_id != null) return `group:${unit.routing_group_id}`;
  if (unit.routing_piece_id != null) return `piece:${unit.routing_piece_id}`;
  return `name:${String(unit.name || '').trim().toLowerCase()}`;
}

/**
 * يحدد أفضل وحدة قص مطابقة لسجل قص قديم غير مرتبط (routing_group_id == null && routing_piece_id == null)
 * بنفس أولوية الباك إند لضمان عدم تكرار السجل في أكثر من وحدة.
 */
function findBestUnitForUnlinkedRecord<T extends CustomCuttingUnitLike>(
  rec: CuttingRecord,
  allUnits: T[]
): T | null {
  if (!allUnits.length) return null;
  const rawPart = String(rec.part_type || rec.partType || rec.part || '')
    .trim()
    .toLowerCase();

  // 1) تطابق حرفي مع اسم الوحدة
  if (rawPart) {
    const exact = allUnits.find((u) => String(u.name || '').trim().toLowerCase() === rawPart);
    if (exact) return exact;
  }

  // 2) تطابق نوعي عبر normalizeCuttingPartType
  const recNorm = normalizeCuttingPartType(rawPart);
  if (recNorm) {
    // أولوية لـ garment_type الصريح في الوحدة
    const byGarmentType = allUnits.find((u) => {
      const gt = String(u.garment_type || '').trim().toLowerCase();
      return gt && gt !== 'custom' && normalizeCuttingPartType(gt) === recNorm;
    });
    if (byGarmentType) return byGarmentType;

    // ثم اسم الوحدة
    const byName = allUnits.find((u) => normalizeCuttingPartType(u.name) === recNorm);
    if (byName) return byName;

    // ثم أسماء القطع الفرعية داخل الوحدة
    const byPieceNames = allUnits.find(
      (u) =>
        Array.isArray(u.piece_names) &&
        u.piece_names.some((pname) => normalizeCuttingPartType(pname) === recNorm)
    );
    if (byPieceNames) return byPieceNames;
  }

  // 3) إذا كانت هناك وحدة قص واحدة فقط في خط السير، تُربط بها تلقائياً
  if (allUnits.length === 1) {
    return allUnits[0];
  }

  return null;
}

/**
 * يتحقق مما إذا كان سجل القص (CuttingRecord) يتبع وحدة قص ديناميكية معينة.
 * يدعم كلاً من السجلات المرتبطة صراحةً (routing_group_id / routing_piece_id)
 * والسجلات القديمة غير المرتبطة (للموديلات المحوَّلة سابقاً مثل 431).
 */
export function recordMatchesCustomUnit(
  rec: CuttingRecord,
  unit: CustomCuttingUnitLike,
  allUnits?: CustomCuttingUnitLike[]
): boolean {
  const recGroupId = rec.routing_group_id ?? rec.routingGroupId ?? null;
  const recPieceId = rec.routing_piece_id ?? rec.routingPieceId ?? null;

  if (unit.routing_group_id != null && recGroupId != null) {
    return Number(recGroupId) === Number(unit.routing_group_id);
  }
  if (unit.routing_piece_id != null && recPieceId != null) {
    return Number(recPieceId) === Number(unit.routing_piece_id);
  }
  if (recGroupId != null || recPieceId != null) {
    return false;
  }

  // سجل قص قديم غير مرتبط بـ routing_group أو routing_piece
  if (Array.isArray(allUnits) && allUnits.length > 0) {
    const best = findBestUnitForUnlinkedRecord(rec, allUnits);
    return best !== null && unitIdentity(best) === unitIdentity(unit);
  }

  const rawPart = String(rec.part_type || rec.partType || rec.part || '')
    .trim()
    .toLowerCase();
  const unitName = String(unit.name || '').trim().toLowerCase();
  if (rawPart && unitName && rawPart === unitName) {
    return true;
  }
  const recNorm = normalizeCuttingPartType(rawPart);
  const unitNorm = resolveCustomUnitPartType(unit);
  return Boolean(recNorm && unitNorm && recNorm === unitNorm);
}

/**
 * يرجع أي سجلات قص قديمة للموديل لم تتطابق مع أي وحدة في خط السير الجديد (Safety Fallback)
 * حتى لا يختفي أي سجل قص من أمام المستخدم أبداً.
 */
export function findUnmatchedLegacyCuttingRecords(
  records: CuttingRecord[],
  units: ModelRoutingCuttingUnit[]
): CuttingRecord[] {
  if (!records.length || !units.length) return [];
  return records.filter(
    (rec) => !units.some((unit) => recordMatchesCustomUnit(rec, unit, units))
  );
}
