import {
  GarmentComposition,
  GarmentPart,
  ModelRoutingPayload,
  ModelRoutingStep,
  RoutingCanvasEdge,
  RoutingCanvasLayout,
  RoutingCanvasNode,
  RoutingStageKey,
} from '../types';

export interface RoutingStageMeta {
  key: RoutingStageKey;
  label: string;
  shortLabel: string;
  emoji: string;
  category: 'design_cutting' | 'qc' | 'printing' | 'sewing_finish';
  accentClass: string;
  dotColor: string;
}

export interface RoutingStageCategory {
  id: RoutingStageMeta['category'];
  title: string;
  stages: RoutingStageMeta[];
}

export const ROUTING_STAGES: RoutingStageMeta[] = [
  // 1) التصميم والقص
  {
    key: 'design',
    label: 'التصميم',
    shortLabel: 'التصميم',
    emoji: '🎨',
    category: 'design_cutting',
    accentClass:
      'border-indigo-300 dark:border-indigo-700 bg-indigo-50/90 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200',
    dotColor: '#4f46e5',
  },
  {
    key: 'cutting',
    label: 'القص',
    shortLabel: 'القص',
    emoji: '✂️',
    category: 'design_cutting',
    accentClass:
      'border-rose-300 dark:border-rose-700 bg-rose-50/90 dark:bg-rose-950/50 text-rose-900 dark:text-rose-200',
    dotColor: '#e11d48',
  },
  // 2) الفرز والعد (كروت منفصلة بالكامل — ممنوع كارت واحد اسمه قسم الفرز)
  {
    key: 'qc_before_print',
    label: 'عد قبل الطباعة',
    shortLabel: 'عد قبل الطباعة',
    emoji: '🔎',
    category: 'qc',
    accentClass:
      'border-purple-300 dark:border-purple-700 bg-purple-50/90 dark:bg-purple-950/50 text-purple-900 dark:text-purple-200',
    dotColor: '#9333ea',
  },
  {
    key: 'qc_after_print',
    label: 'عد بعد الطباعة',
    shortLabel: 'عد بعد الطباعة',
    emoji: '✅',
    category: 'qc',
    accentClass:
      'border-fuchsia-300 dark:border-fuchsia-700 bg-fuchsia-50/90 dark:bg-fuchsia-950/50 text-fuchsia-900 dark:text-fuchsia-200',
    dotColor: '#c026d3',
  },
  {
    key: 'qc_after_sewing',
    label: 'عد بعد المكن',
    shortLabel: 'عد بعد المكن',
    emoji: '📋',
    category: 'qc',
    accentClass:
      'border-violet-300 dark:border-violet-700 bg-violet-50/90 dark:bg-violet-950/50 text-violet-900 dark:text-violet-200',
    dotColor: '#7c3aed',
  },
  // 3) الطباعة والتطريز
  {
    key: 'printing',
    label: 'المطابع / التطريز',
    shortLabel: 'طباعة / تطريز',
    emoji: '🖨️',
    category: 'printing',
    accentClass:
      'border-amber-300 dark:border-amber-700 bg-amber-50/90 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200',
    dotColor: '#d97706',
  },
  // 4) المكن والتجهيز النهائي
  {
    key: 'sewing',
    label: 'المكن والخياطة',
    shortLabel: 'المكن',
    emoji: '🧵',
    category: 'sewing_finish',
    accentClass:
      'border-sky-300 dark:border-sky-700 bg-sky-50/90 dark:bg-sky-950/50 text-sky-900 dark:text-sky-200',
    dotColor: '#0284c7',
  },
  {
    key: 'finishing',
    label: 'التشطيب',
    shortLabel: 'التشطيب',
    emoji: '✨',
    category: 'sewing_finish',
    accentClass:
      'border-teal-300 dark:border-teal-700 bg-teal-50/90 dark:bg-teal-950/50 text-teal-900 dark:text-teal-200',
    dotColor: '#0d9488',
  },
  {
    key: 'ironing',
    label: 'المكواة',
    shortLabel: 'المكواة',
    emoji: '♨️',
    category: 'sewing_finish',
    accentClass:
      'border-orange-300 dark:border-orange-700 bg-orange-50/90 dark:bg-orange-950/50 text-orange-900 dark:text-orange-200',
    dotColor: '#ea580c',
  },
  {
    key: 'packaging',
    label: 'التعبئة والتغليف',
    shortLabel: 'التعبئة',
    emoji: '📦',
    category: 'sewing_finish',
    accentClass:
      'border-cyan-300 dark:border-cyan-700 bg-cyan-50/90 dark:bg-cyan-950/50 text-cyan-900 dark:text-cyan-200',
    dotColor: '#0891b2',
  },
  {
    key: 'dozens',
    label: 'الدست',
    shortLabel: 'الدست',
    emoji: '🏷️',
    category: 'sewing_finish',
    accentClass:
      'border-emerald-300 dark:border-emerald-700 bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200',
    dotColor: '#059669',
  },
];

export const ROUTING_STAGE_MAP: Record<RoutingStageKey, RoutingStageMeta> = ROUTING_STAGES.reduce(
  (acc, item) => {
    acc[item.key] = item;
    return acc;
  },
  {} as Record<RoutingStageKey, RoutingStageMeta>
);

export const ROUTING_STAGE_CATEGORIES: RoutingStageCategory[] = [
  {
    id: 'design_cutting',
    title: 'التصميم والقص',
    stages: ROUTING_STAGES.filter((s) => s.category === 'design_cutting'),
  },
  {
    id: 'qc',
    title: 'الفرز والعد',
    stages: ROUTING_STAGES.filter((s) => s.category === 'qc'),
  },
  {
    id: 'printing',
    title: 'الطباعة والتطريز',
    stages: ROUTING_STAGES.filter((s) => s.category === 'printing'),
  },
  {
    id: 'sewing_finish',
    title: 'المكن والتجهيز النهائي',
    stages: ROUTING_STAGES.filter((s) => s.category === 'sewing_finish'),
  },
];

export const GARMENT_GROUP_PRESETS: Array<{ label: string; garment_type: string }> = [
  { label: 'تيشرت', garment_type: 'tshirt' },
  { label: 'بنطلون', garment_type: 'pants' },
  { label: 'شورت', garment_type: 'shorts' },
  { label: 'برمودا', garment_type: 'bermuda' },
  { label: 'جاكيت', garment_type: 'jacket' },
  { label: 'بودي', garment_type: 'body' },
];

export const QUICK_PIECE_SUGGESTIONS = ['صدر', 'كم', 'ضهر', 'بنطلون', 'تيشرت', 'شورت', 'كابيشو', 'قطعة واحدة'];

export const MAX_COMPILED_STEPS = 40;

export interface RoutingCompileResult {
  steps: ModelRoutingStep[];
  error: string | null;
}

/**
 * ترجمة اللوحة البصرية إلى خطوات خطية مرقّمة على الواجهة (مطابقة 100% للباك إند).
 */
export function compilePieceRoutingGraphClient(
  canvasLayout: RoutingCanvasLayout | null | undefined,
  pieceName = ''
): RoutingCompileResult {
  const prefix = pieceName ? `القطعة «${pieceName}»: ` : '';
  if (!canvasLayout || !Array.isArray(canvasLayout.nodes) || canvasLayout.nodes.length === 0) {
    return {
      steps: [],
      error: `${prefix}أضف مرحلة واحدة على الأقل داخل الورقة المنقّطة.`,
    };
  }

  const nodes = canvasLayout.nodes;
  const edges = Array.isArray(canvasLayout.edges) ? canvasLayout.edges : [];
  const nodeById = new Map<string, RoutingCanvasNode>();
  for (const n of nodes) {
    if (!n.id || !ROUTING_STAGE_MAP[n.stage_key]) {
      return { steps: [], error: `${prefix}توجد مرحلة غير صالحة في اللوحة.` };
    }
    nodeById.set(n.id, n);
  }

  const forwardEdges: RoutingCanvasEdge[] = [];
  const loopEdges: RoutingCanvasEdge[] = [];
  for (const e of edges) {
    if (!nodeById.has(e.from) || !nodeById.has(e.to)) continue;
    if (e.is_loop) {
      const cnt = Number(e.loop_count);
      if (!Number.isInteger(cnt) || cnt < 1 || cnt > 5) {
        return {
          steps: [],
          error: `${prefix}عدد التكرار على سهم الرجوع يجب أن يكون بين 1 و 5.`,
        };
      }
      loopEdges.push({ ...e, loop_count: cnt });
    } else {
      forwardEdges.push(e);
    }
  }

  // فحص الحلقات في الأسهم غير الراجعة
  const fwdAdj = new Map<string, string[]>();
  const fwdInDeg = new Map<string, number>();
  for (const n of nodes) {
    fwdAdj.set(n.id, []);
    fwdInDeg.set(n.id, 0);
  }
  const seenPairs = new Set<string>();
  for (const e of forwardEdges) {
    if (e.from === e.to) {
      return {
        steps: [],
        error: `${prefix}توجد حلقة ذاتية غير محددة بعدد تكرار (loop_count).`,
      };
    }
    const key = `${e.from}-->${e.to}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    fwdAdj.get(e.from)!.push(e.to);
    fwdInDeg.set(e.to, (fwdInDeg.get(e.to) || 0) + 1);
  }

  const color = new Map<string, number>();
  for (const n of nodes) color.set(n.id, 0);
  const hasCycle = (u: string): boolean => {
    color.set(u, 1);
    for (const v of fwdAdj.get(u) || []) {
      const c = color.get(v) || 0;
      if (c === 1) return true;
      if (c === 0 && hasCycle(v)) return true;
    }
    color.set(u, 2);
    return false;
  };
  for (const n of nodes) {
    if ((color.get(n.id) || 0) === 0 && hasCycle(n.id)) {
      return {
        steps: [],
        error: `${prefix}توجد حلقة لا نهائية غير محددة بعدد تكرار (loop_count).`,
      };
    }
  }

  for (const [nid, targets] of fwdAdj.entries()) {
    if (targets.length > 1) {
      const stLabel = ROUTING_STAGE_MAP[nodeById.get(nid)!.stage_key].label;
      return {
        steps: [],
        error: `${prefix}لا يمكن خروج أكثر من سهم عادي من مرحلة «${stLabel}» داخل نفس القطعة؛ أنشئ قطعة مستقلة للمسار الموازي.`,
      };
    }
  }

  const startCandidates = nodes.filter((n) => (fwdInDeg.get(n.id) || 0) === 0);
  if (startCandidates.length === 0) {
    return { steps: [], error: `${prefix}تعذّر تحديد نقطة البداية للمسار.` };
  }
  const designStart = startCandidates.find((n) => n.stage_key === 'design');
  const startNode = designStart || startCandidates[0];

  const mainPath: RoutingCanvasNode[] = [];
  const visited = new Set<string>();
  let curr: string | null = startNode.id;
  while (curr) {
    if (visited.has(curr)) {
      return { steps: [], error: `${prefix}توجد حلقة غير محددة في خط السير.` };
    }
    visited.add(curr);
    mainPath.push(nodeById.get(curr)!);
    const nexts: string[] = fwdAdj.get(curr) || [];
    curr = nexts.length > 0 ? nexts[0] : null;
  }

  if (mainPath.length !== nodes.length) {
    return {
      steps: [],
      error: `${prefix}توجد مراحل غير موصولة بالمسار الرئيسي — يرجى وصل جميع الكروت بالأسهم.`,
    };
  }

  const pos = new Map<string, number>();
  mainPath.forEach((n, i) => pos.set(n.id, i));

  const validatedLoops: Array<{ idx: number; fromPos: number; toPos: number; loopCount: number }> = [];
  for (let i = 0; i < loopEdges.length; i++) {
    const e = loopEdges[i];
    const fromPos = pos.get(e.from)!;
    const toPos = pos.get(e.to)!;
    if (toPos > fromPos) {
      return {
        steps: [],
        error: `${prefix}سهم التكرار يجب أن يعود من مرحلة لاحقة إلى مرحلة سابقة أو لنفس المرحلة.`,
      };
    }
    validatedLoops.push({ idx: i, fromPos, toPos, loopCount: e.loop_count });
  }

  const loopsByFrom = new Map<number, typeof validatedLoops>();
  for (const lp of validatedLoops) {
    if (!loopsByFrom.has(lp.fromPos)) loopsByFrom.set(lp.fromPos, []);
    loopsByFrom.get(lp.fromPos)!.push(lp);
  }
  for (const list of loopsByFrom.values()) {
    list.sort((a, b) => b.toPos - a.toPos);
  }

  const remaining = new Map<number, number>();
  for (const lp of validatedLoops) remaining.set(lp.idx, lp.loopCount);

  const stageVisits = new Map<RoutingStageKey, number>();
  const compiled: ModelRoutingStep[] = [];
  let cursor = 0;

  while (cursor < mainPath.length) {
    const node = mainPath[cursor];
    const sk = node.stage_key;
    const cycleNumber = (stageVisits.get(sk) || 0) + 1;
    stageVisits.set(sk, cycleNumber);

    compiled.push({
      step_index: compiled.length + 1,
      stage_key: sk,
      cycle_number: cycleNumber,
      source_node_id: node.id,
      label: ROUTING_STAGE_MAP[sk].label,
    });

    if (compiled.length > MAX_COMPILED_STEPS) {
      return {
        steps: [],
        error: `${prefix}عدد الخطوات الناتجة تجاوز الحد الأقصى (${MAX_COMPILED_STEPS} خطوة للقطعة).`,
      };
    }

    let jumped = false;
    for (const lp of loopsByFrom.get(cursor) || []) {
      const rem = remaining.get(lp.idx) || 0;
      if (rem > 0) {
        remaining.set(lp.idx, rem - 1);
        for (const other of validatedLoops) {
          if (other.idx !== lp.idx && lp.toPos <= other.toPos && other.fromPos <= lp.fromPos) {
            remaining.set(other.idx, other.loopCount);
          }
        }
        cursor = lp.toPos;
        jumped = true;
        break;
      }
    }
    if (!jumped) cursor += 1;
  }

  for (const step of compiled) {
    const base = ROUTING_STAGE_MAP[step.stage_key].label;
    if ((stageVisits.get(step.stage_key) || 1) > 1) {
      step.label = `${base} (دورة ${step.cycle_number})`;
    } else {
      step.label = base;
    }
  }

  return { steps: compiled, error: null };
}

/**
 * يكتشف تلقائياً هل السهم الجديد (from -> to) يشكّل سهم رجوع (Loop Arrow)
 * بناءً على إمكانية الوصول من `to` إلى `from` عبر الأسهم العادية الموجودة (أو سهم ذاتي).
 */
export function isBackwardLoopEdge(
  canvasLayout: RoutingCanvasLayout,
  fromId: string,
  toId: string
): boolean {
  if (fromId === toId) return true;
  const fwdAdj = new Map<string, string[]>();
  for (const n of canvasLayout.nodes) fwdAdj.set(n.id, []);
  for (const e of canvasLayout.edges) {
    if (!e.is_loop && fwdAdj.has(e.from)) {
      fwdAdj.get(e.from)!.push(e.to);
    }
  }
  const visited = new Set<string>();
  const stack = [toId];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === fromId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const nxt of fwdAdj.get(curr) || []) {
      stack.push(nxt);
    }
  }
  return false;
}

/**
 * ترتيب تلقائي نظيف للكروت داخل الورقة المنقّطة (Auto-Layout).
 */
export function autoLayoutCanvas(canvasLayout: RoutingCanvasLayout): RoutingCanvasLayout {
  if (!canvasLayout.nodes.length) return canvasLayout;

  const nodeById = new Map(canvasLayout.nodes.map((n) => [n.id, n]));
  const fwdAdj = new Map<string, string[]>();
  const fwdIn = new Map<string, number>();
  for (const n of canvasLayout.nodes) {
    fwdAdj.set(n.id, []);
    fwdIn.set(n.id, 0);
  }
  for (const e of canvasLayout.edges) {
    if (!e.is_loop && nodeById.has(e.from) && nodeById.has(e.to)) {
      fwdAdj.get(e.from)!.push(e.to);
      fwdIn.set(e.to, (fwdIn.get(e.to) || 0) + 1);
    }
  }

  const ordered: RoutingCanvasNode[] = [];
  const placed = new Set<string>();

  const starts = canvasLayout.nodes
    .filter((n) => (fwdIn.get(n.id) || 0) === 0)
    .sort((a, b) => (a.stage_key === 'design' ? -1 : b.stage_key === 'design' ? 1 : 0));

  for (const st of starts) {
    let curr: string | undefined = st.id;
    while (curr && !placed.has(curr)) {
      placed.add(curr);
      ordered.push(nodeById.get(curr)!);
      const nexts: string[] = fwdAdj.get(curr) || [];
      curr = nexts[0];
    }
  }
  for (const n of canvasLayout.nodes) {
    if (!placed.has(n.id)) {
      placed.add(n.id);
      ordered.push(n);
    }
  }

  const startX = 64;
  const startY = 170;
  const colGap = 228;
  const rowGap = 155;
  const maxPerRow = 5;

  const updatedNodes = ordered.map((n, idx) => {
    const row = Math.floor(idx / maxPerRow);
    const col = idx % maxPerRow;
    return {
      ...n,
      x: startX + col * colGap,
      y: startY + row * rowGap,
    };
  });

  return {
    nodes: updatedNodes,
    edges: canvasLayout.edges,
  };
}

// --- 3 قوالب جاهزة على مستوى القطعة الواحدة (Non-Destructive Per-Piece Presets) ---

export interface BuilderGroupDraft {
  id: string;
  name: string;
  garment_type: string;
  sort_order: number;
}

export interface BuilderPieceDraft {
  id: string;
  name: string;
  group_id: string | null;
  sort_order: number;
  canvas_layout: RoutingCanvasLayout;
}

export interface PieceRoutingPreset {
  id: string;
  title: string;
  subtitle: string;
  buildLayout: () => RoutingCanvasLayout;
}

export interface QuickGroupStarter {
  id: string;
  label: string;
  subtitle: string;
  buildAppend: (
    makeId: (prefix: string) => string,
    existingGroupsCount: number,
    existingPiecesCount: number
  ) => { groups: BuilderGroupDraft[]; pieces: BuilderPieceDraft[] };
}

function makeChainCanvas(
  stages: RoutingStageKey[],
  loops: Array<{ fromIdx: number; toIdx: number; loopCount: number }> = []
): RoutingCanvasLayout {
  const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const nodes: RoutingCanvasNode[] = stages.map((stage_key, idx) => ({
    id: `n_${uid}_${idx + 1}`,
    stage_key,
    x: 64 + (idx % 5) * 228,
    y: 170 + Math.floor(idx / 5) * 155,
  }));
  const edges: RoutingCanvasEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    edges.push({
      id: `e_${uid}_${i + 1}`,
      from: nodes[i].id,
      to: nodes[i + 1].id,
      is_loop: false,
      loop_count: 0,
    });
  }
  loops.forEach((lp, li) => {
    if (nodes[lp.fromIdx] && nodes[lp.toIdx]) {
      edges.push({
        id: `el_${uid}_${li + 1}`,
        from: nodes[lp.fromIdx].id,
        to: nodes[lp.toIdx].id,
        is_loop: true,
        loop_count: lp.loopCount,
      });
    }
  });
  return { nodes, edges };
}

const layoutNoPrint = (): RoutingCanvasLayout =>
  makeChainCanvas([
    'design',
    'cutting',
    'sewing',
    'qc_after_sewing',
    'finishing',
    'ironing',
    'packaging',
    'dozens',
  ]);

const layoutWithPrint = (): RoutingCanvasLayout =>
  makeChainCanvas([
    'design',
    'cutting',
    'qc_before_print',
    'printing',
    'qc_after_print',
    'sewing',
    'qc_after_sewing',
    'finishing',
    'ironing',
    'packaging',
    'dozens',
  ]);

const layoutPrintAndEmbroidery = (): RoutingCanvasLayout =>
  makeChainCanvas(
    [
      'design',
      'cutting',
      'qc_before_print',
      'printing',
      'qc_after_print',
      'sewing',
      'qc_after_sewing',
      'finishing',
      'ironing',
      'packaging',
      'dozens',
    ],
    [{ fromIdx: 4, toIdx: 3, loopCount: 1 }]
  );

export const PIECE_ROUTING_PRESETS: PieceRoutingPreset[] = [
  {
    id: 'piece_no_print',
    title: 'قطعة بدون طباعة',
    subtitle: 'قص ← مكن ← تشطيب / دست',
    buildLayout: layoutNoPrint,
  },
  {
    id: 'piece_with_print',
    title: 'قطعة بطباعة',
    subtitle: 'قص ← عد قبل الطباعة ← مطبعة / تطريز ← عد بعد الطباعة ← مكن ← تشطيب / دست',
    buildLayout: layoutWithPrint,
  },
  {
    id: 'piece_print_embroidery',
    title: 'قطعة بطباعة + تطريز',
    subtitle:
      'قص ← عد قبل الطباعة ← مطبعة (دور 1) ← عد ← تطريز (دور 2) ← عد بعد الطباعة ← مكن ← تشطيب / دست',
    buildLayout: layoutPrintAndEmbroidery,
  },
];

export const QUICK_GROUP_STARTERS: QuickGroupStarter[] = [
  {
    id: 'quick_tshirt',
    label: '+ تيشيرت',
    subtitle: 'إضافة مجموعة تيشيرت جاهزة بقطعة واحدة بالطباعة دون مسح العناصر الموجودة',
    buildAppend: (makeId, grpOffset, pcOffset) => {
      const grpId = makeId('grp');
      return {
        groups: [
          {
            id: grpId,
            name: 'تيشيرت',
            garment_type: 'tshirt',
            sort_order: grpOffset,
          },
        ],
        pieces: [
          {
            id: makeId('pc'),
            name: 'تيشيرت',
            group_id: grpId,
            sort_order: pcOffset,
            canvas_layout: layoutWithPrint(),
          },
        ],
      };
    },
  },
  {
    id: 'quick_pants',
    label: '+ بنطلون',
    subtitle: 'إضافة مجموعة بنطلون جاهزة بدون طباعة دون مسح العناصر الموجودة',
    buildAppend: (makeId, grpOffset, pcOffset) => {
      const grpId = makeId('grp');
      return {
        groups: [
          {
            id: grpId,
            name: 'بنطلون',
            garment_type: 'pants',
            sort_order: grpOffset,
          },
        ],
        pieces: [
          {
            id: makeId('pc'),
            name: 'بنطلون',
            group_id: grpId,
            sort_order: pcOffset,
            canvas_layout: layoutNoPrint(),
          },
        ],
      };
    },
  },
  {
    id: 'quick_tshirt_pants_set',
    label: '+ طقم تيشيرت وبنطلون',
    subtitle: 'إضافة مجموعتي تيشيرت (بطباعة) وبنطلون (بدون طباعة) دون مسح العناصر الموجودة',
    buildAppend: (makeId, grpOffset, pcOffset) => {
      const grpShirt = makeId('grp');
      const grpPants = makeId('grp');
      return {
        groups: [
          {
            id: grpShirt,
            name: 'تيشيرت',
            garment_type: 'tshirt',
            sort_order: grpOffset,
          },
          {
            id: grpPants,
            name: 'بنطلون',
            garment_type: 'pants',
            sort_order: grpOffset + 1,
          },
        ],
        pieces: [
          {
            id: makeId('pc'),
            name: 'تيشيرت',
            group_id: grpShirt,
            sort_order: pcOffset,
            canvas_layout: layoutWithPrint(),
          },
          {
            id: makeId('pc'),
            name: 'بنطلون',
            group_id: grpPants,
            sort_order: pcOffset + 1,
            canvas_layout: layoutNoPrint(),
          },
        ],
      };
    },
  },
];

export function derivePartCompositionFromRoutingPayload(
  payload: ModelRoutingPayload | null | undefined
): { composition: GarmentComposition; parts: GarmentPart[] } {
  if (!payload) return { composition: 'two_pieces', parts: ['shirt', 'pants'] };

  const shirtTokens = [
    'tshirt',
    't-shirt',
    'tee',
    'shirt',
    'body',
    'تيشرت',
    'تيشيرت',
    'تي شيرت',
    'صدر',
    'كم',
    'ضهر',
    'ظهر',
    'كابيشو',
    'بودي',
  ];
  const pantsTokens = [
    'pants',
    'pant',
    'trouser',
    'trousers',
    'shorts',
    'short',
    'bermuda',
    'بنطلون',
    'بنطال',
    'شورت',
    'برمودا',
  ];
  const jacketTokens = ['jacket', 'جاكيت', 'معطف', 'سويتشرت', 'هودي'];

  const detected: GarmentPart[] = [];
  const scanText = (val: unknown) => {
    const txt = String(val || '').trim().toLowerCase();
    if (!txt) return;
    if (pantsTokens.some((tok) => txt.includes(tok)) && !detected.includes('pants')) {
      detected.push('pants');
    }
    if (jacketTokens.some((tok) => txt.includes(tok)) && !detected.includes('jacket')) {
      detected.push('jacket');
    }
    if (shirtTokens.some((tok) => txt.includes(tok)) && !detected.includes('shirt')) {
      detected.push('shirt');
    }
  };

  for (const g of payload.groups || []) {
    scanText(g.garment_type);
    scanText(g.name);
  }
  for (const p of payload.pieces || []) {
    scanText(p.name);
  }

  const orderMap: Record<string, number> = { shirt: 0, pants: 1, jacket: 2 };
  const ordered = [...detected].sort((a, b) => (orderMap[a] ?? 9) - (orderMap[b] ?? 9));

  if (
    ordered.includes('jacket') &&
    (ordered.includes('shirt') || ordered.includes('pants'))
  ) {
    return { composition: 'three_pieces', parts: ordered };
  }
  if (ordered.includes('shirt') && ordered.includes('pants')) {
    return { composition: 'two_pieces', parts: ['shirt', 'pants'] };
  }
  if (ordered.length === 1 && ordered[0] === 'pants') {
    return { composition: 'pants_only', parts: ['pants'] };
  }
  if (ordered.length === 1 && ordered[0] === 'shirt') {
    return { composition: 'tshirt_only', parts: ['shirt'] };
  }
  if (ordered.length === 1 && ordered[0] === 'jacket') {
    return { composition: 'tshirt_only', parts: ['jacket'] };
  }

  if ((payload.groups || []).length >= 2 || (payload.pieces || []).length >= 2) {
    return { composition: 'two_pieces', parts: ['shirt', 'pants'] };
  }
  return { composition: 'tshirt_only', parts: ['single'] };
}
