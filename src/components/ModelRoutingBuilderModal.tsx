import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  X,
  Plus,
  Folder,
  HelpCircle,
  Sparkles,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Trash2,
  Check,
  AlertTriangle,
  Wand2,
  Unlink,
  Pencil,
  Save,
  GitBranch,
  RefreshCw,
  ArrowLeft,
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { toLatinDigits } from '../utils/latinDigits';
import {
  ModelRoutingPayload,
  ModelRoutingResponse,
  RoutingCanvasEdge,
  RoutingCanvasLayout,
  RoutingCanvasNode,
  RoutingConversionPreviewResponse,
  RoutingStageKey,
} from '../types';
import {
  BuilderGroupDraft,
  BuilderPieceDraft,
  GARMENT_GROUP_PRESETS,
  PIECE_ROUTING_PRESETS,
  QUICK_GROUP_STARTERS,
  QUICK_PIECE_SUGGESTIONS,
  ROUTING_STAGE_CATEGORIES,
  ROUTING_STAGE_MAP,
  autoLayoutCanvas,
  compilePieceRoutingGraphClient,
  isBackwardLoopEdge,
} from '../utils/routingCompiler';

const NODE_W = 180;
const NODE_H = 66;

const GROUP_PALETTE = [
  {
    container:
      'bg-indigo-50/80 dark:bg-indigo-950/35 border-indigo-300/90 dark:border-indigo-700/70',
    label: 'text-indigo-800 dark:text-indigo-300',
    activePill: 'bg-indigo-600 text-white',
    idlePill:
      'bg-white/95 dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 hover:bg-indigo-50 dark:hover:bg-indigo-950/60',
    divider: 'divide-indigo-200 dark:divide-indigo-800/80',
  },
  {
    container:
      'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-300/90 dark:border-emerald-700/70',
    label: 'text-emerald-800 dark:text-emerald-300',
    activePill: 'bg-emerald-600 text-white',
    idlePill:
      'bg-white/95 dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 hover:bg-emerald-50 dark:hover:bg-emerald-950/60',
    divider: 'divide-emerald-200 dark:divide-emerald-800/80',
  },
  {
    container:
      'bg-amber-50/80 dark:bg-amber-950/35 border-amber-300/90 dark:border-amber-700/70',
    label: 'text-amber-800 dark:text-amber-300',
    activePill: 'bg-amber-600 text-white',
    idlePill:
      'bg-white/95 dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 hover:bg-amber-50 dark:hover:bg-amber-950/60',
    divider: 'divide-amber-200 dark:divide-amber-800/80',
  },
  {
    container:
      'bg-purple-50/80 dark:bg-purple-950/35 border-purple-300/90 dark:border-purple-700/70',
    label: 'text-purple-800 dark:text-purple-300',
    activePill: 'bg-purple-600 text-white',
    idlePill:
      'bg-white/95 dark:bg-slate-900/90 text-slate-800 dark:text-slate-100 hover:bg-purple-50 dark:hover:bg-purple-950/60',
    divider: 'divide-purple-200 dark:divide-purple-800/80',
  },
];

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function hydrateDraftFromPayload(
  payload: ModelRoutingPayload | ModelRoutingResponse | null | undefined
): { groups: BuilderGroupDraft[]; pieces: BuilderPieceDraft[] } {
  if (!payload || !Array.isArray(payload.pieces) || payload.pieces.length === 0) {
    return { groups: [], pieces: [] };
  }

  const groupIdMap = new Map<string, string>();
  const groups: BuilderGroupDraft[] = (payload.groups || []).map((g, idx) => {
    const rawId = String((g as any).temp_id ?? g.id ?? `grp_${idx + 1}`);
    const normId = rawId.startsWith('grp_') ? rawId : `grp_${rawId}`;
    groupIdMap.set(rawId, normId);
    if (g.id !== undefined && g.id !== null) groupIdMap.set(String(g.id), normId);
    if ((g as any).temp_id) groupIdMap.set(String((g as any).temp_id), normId);
    return {
      id: normId,
      name: g.name,
      garment_type: g.garment_type || 'custom',
      sort_order: typeof g.sort_order === 'number' ? g.sort_order : idx,
    };
  });

  const pieces: BuilderPieceDraft[] = payload.pieces.map((p, idx) => {
    const rawGid = p.group_id !== undefined && p.group_id !== null ? String(p.group_id) : null;
    const mappedGid = rawGid ? groupIdMap.get(rawGid) || null : null;
    const layout: RoutingCanvasLayout = {
      nodes: Array.isArray(p.canvas_layout?.nodes)
        ? p.canvas_layout.nodes.map((n) => ({
            id: String(n.id),
            stage_key: n.stage_key,
            x: Number(n.x) || 0,
            y: Number(n.y) || 0,
          }))
        : [],
      edges: Array.isArray(p.canvas_layout?.edges)
        ? p.canvas_layout.edges.map((e, ei) => ({
            id: String(e.id || `e_${ei + 1}`),
            from: String(e.from),
            to: String(e.to),
            is_loop: Boolean(e.is_loop),
            loop_count: e.is_loop ? Math.min(5, Math.max(1, Number(e.loop_count) || 1)) : 0,
          }))
        : [],
    };
    return {
      id: makeId(`pc${idx}`),
      name: p.name,
      group_id: mappedGid,
      sort_order: typeof p.sort_order === 'number' ? p.sort_order : idx,
      canvas_layout: layout,
    };
  });

  return { groups, pieces };
}

function buildPayloadFromDraft(
  groups: BuilderGroupDraft[],
  pieces: BuilderPieceDraft[]
): ModelRoutingPayload {
  // احتفظ فقط بالمجموعات التي ما زالت تضم قطعة واحدة على الأقل
  const usedGroupIds = new Set(pieces.map((p) => p.group_id).filter(Boolean) as string[]);
  const activeGroups = groups.filter((g) => usedGroupIds.has(g.id));
  return {
    groups: activeGroups.map((g, idx) => ({
      temp_id: g.id,
      name: g.name.trim(),
      garment_type: g.garment_type || 'custom',
      sort_order: idx,
    })),
    pieces: pieces.map((p, idx) => ({
      name: p.name.trim(),
      group_id: p.group_id && usedGroupIds.has(p.group_id) ? p.group_id : null,
      sort_order: idx,
      canvas_layout: {
        nodes: p.canvas_layout.nodes.map((n) => ({
          id: n.id,
          stage_key: n.stage_key,
          x: Math.round(n.x),
          y: Math.round(n.y),
        })),
        edges: p.canvas_layout.edges.map((e) => ({
          id: e.id,
          from: e.from,
          to: e.to,
          is_loop: Boolean(e.is_loop),
          loop_count: e.is_loop ? Math.min(5, Math.max(1, Number(e.loop_count) || 1)) : 0,
        })),
      },
    })),
  };
}

function computeEdgeGeometry(
  edge: RoutingCanvasEdge,
  fromNode: RoutingCanvasNode,
  toNode: RoutingCanvasNode
): { path: string; midX: number; midY: number } {
  if (edge.is_loop) {
    if (fromNode.id === toNode.id) {
      const cx = fromNode.x + NODE_W / 2;
      const topY = fromNode.y;
      const path = `M ${cx + 26} ${topY} C ${cx + 75} ${topY - 92}, ${cx - 75} ${topY - 92}, ${cx - 26} ${topY}`;
      return { path, midX: cx, midY: topY - 70 };
    }
    const x1 = fromNode.x + NODE_W / 2;
    const y1 = fromNode.y;
    const x2 = toNode.x + NODE_W / 2;
    const y2 = toNode.y;
    const span = Math.abs(x1 - x2);
    const archH = Math.min(135, Math.max(72, span * 0.26 + 56));
    const peakY = Math.min(y1, y2) - archH;
    const path = `M ${x1} ${y1} C ${x1} ${peakY}, ${x2} ${peakY}, ${x2} ${y2}`;
    // نقطة المنتصف الدقيقة لمنحنى بيزيه التكعيبي عند t = 0.5
    const midX = (x1 + x2) / 2;
    const midY = 0.125 * y1 + 0.75 * peakY + 0.125 * y2;
    return { path, midX, midY };
  }

  // سهم عادي (أمامي)
  const x1 = fromNode.x + NODE_W;
  const y1 = fromNode.y + NODE_H / 2;
  const x2 = toNode.x;
  const y2 = toNode.y + NODE_H / 2;

  if (x2 >= x1 - 12) {
    const dx = Math.max(46, Math.min(140, Math.abs(x2 - x1) * 0.48));
    const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    return { path, midX, midY };
  }

  // التفاف نظيف للصف التالي عند الترتيب على أكثر من صف
  const midY = (y1 + y2) / 2;
  const path = `M ${x1} ${y1} C ${x1 + 58} ${y1}, ${x1 + 58} ${midY}, ${(x1 + x2) / 2} ${midY} S ${x2 - 58} ${y2}, ${x2} ${y2}`;
  return { path, midX: (x1 + x2) / 2, midY };
}

export interface ModelRoutingBuilderModalProps {
  /** عند تمرير modelId يتم التحميل والحفظ مباشرة عبر GET/PUT /api/models/<id>/routing/. */
  modelId?: string;
  modelCode?: string;
  /** في وضع إنشاء موديل جديد (مسودة قبل الإنشاء)، نمرّر initialPayload و onSaveDraft. */
  initialPayload?: ModelRoutingPayload | null;
  readOnly?: boolean;
  onClose: () => void;
  onSaved?: (response: ModelRoutingResponse) => void;
  onSaveDraft?: (payload: ModelRoutingPayload) => void;
}

export const ModelRoutingBuilderModal: React.FC<ModelRoutingBuilderModalProps> = ({
  modelId,
  modelCode,
  initialPayload,
  readOnly = false,
  onClose,
  onSaved,
  onSaveDraft,
}) => {
  useModalBackHandler(true, onClose);
  const { addFlashMessage, refreshState } = useApp();

  const [loading, setLoading] = useState(Boolean(modelId));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [presetHint, setPresetHint] = useState<string | null>(null);

  // Safe Legacy-to-Dynamic Conversion Choice Modal state
  const [conversionPreview, setConversionPreview] =
    useState<RoutingConversionPreviewResponse | null>(null);
  const [conversionPendingPayload, setConversionPendingPayload] =
    useState<ModelRoutingPayload | null>(null);
  const [conversionMode, setConversionMode] = useState<
    'reset_and_refund' | 'preserve_and_place' | null
  >(null);
  const [piecePlacements, setPiecePlacements] = useState<Record<number, number>>({});
  const [converting, setConverting] = useState(false);
  const [conversionError, setConversionError] = useState<string | null>(null);

  const [groups, setGroups] = useState<BuilderGroupDraft[]>([]);
  const [pieces, setPieces] = useState<BuilderPieceDraft[]>([]);
  const [activePieceId, setActivePieceId] = useState<string | null>(null);

  // Add Piece Popover
  const [showAddPiecePopover, setShowAddPiecePopover] = useState(false);
  const [newPieceName, setNewPieceName] = useState('');

  // Folder Grouping Mode (📁)
  const [isGroupSelectMode, setIsGroupSelectMode] = useState(false);
  const [selectedPieceIdsForGroup, setSelectedPieceIdsForGroup] = useState<string[]>([]);
  const [showGroupNameModal, setShowGroupNameModal] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [groupGarmentType, setGroupGarmentType] = useState('tshirt');

  // Help Sidebar (❓)
  const [showHelpPanel, setShowHelpPanel] = useState(false);

  // Canvas Interaction State
  const canvasViewportRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  // Node dragging state
  const dragNodeRef = useRef<{
    nodeId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  // Edge drawing state (pointer drag from Output Port -> Input Port / Card, or click-to-connect)
  const [connectingFromNodeId, setConnectingFromNodeId] = useState<string | null>(null);
  const [connectingPointer, setConnectingPointer] = useState<{ x: number; y: number } | null>(null);

  // Load initial data
  useEffect(() => {
    let cancelled = false;
    if (modelId) {
      setLoading(true);
      api
        .getModelRouting(modelId)
        .then((res) => {
          if (cancelled) return;
          const hydrated = hydrateDraftFromPayload(res);
          setGroups(hydrated.groups);
          setPieces(hydrated.pieces);
          setActivePieceId(hydrated.pieces[0]?.id || null);
        })
        .catch((err) => {
          if (cancelled) return;
          setSaveError(err?.message || 'تعذّر تحميل بيانات خط سير الموديل.');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      const hydrated = hydrateDraftFromPayload(initialPayload);
      setGroups(hydrated.groups);
      setPieces(hydrated.pieces);
      setActivePieceId(hydrated.pieces[0]?.id || null);
      setLoading(false);
    }
    return () => {
      cancelled = true;
    };
  }, [modelId, initialPayload]);

  const activePiece = useMemo(
    () => pieces.find((p) => p.id === activePieceId) || null,
    [pieces, activePieceId]
  );

  // Live compilation for active piece + all pieces validation
  const pieceCompileMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof compilePieceRoutingGraphClient>>();
    for (const p of pieces) {
      map.set(p.id, compilePieceRoutingGraphClient(p.canvas_layout, p.name));
    }
    return map;
  }, [pieces]);

  const activeCompile = activePiece ? pieceCompileMap.get(activePiece.id) || null : null;

  const allErrors = useMemo(() => {
    if (pieces.length === 0) return ['أضف قطعة واحدة على الأقل (مثل: صدر، كم، بنطلون) باستخدام زر + بالأعلى أو اختر قالباً جاهزاً.'];
    const errs: string[] = [];
    for (const p of pieces) {
      const res = pieceCompileMap.get(p.id);
      if (res?.error) errs.push(res.error);
    }
    return errs;
  }, [pieces, pieceCompileMap]);

  // Helper to mutate active piece's canvas layout
  const updateActiveCanvas = useCallback(
    (updater: (prev: RoutingCanvasLayout) => RoutingCanvasLayout) => {
      if (!activePieceId || readOnly) return;
      setSaveError(null);
      setPieces((prev) =>
        prev.map((p) =>
          p.id === activePieceId ? { ...p, canvas_layout: updater(p.canvas_layout) } : p
        )
      );
    },
    [activePieceId, readOnly]
  );

  // Add piece handler
  const handleCreatePiece = (rawName: string) => {
    const clean = rawName.trim();
    if (!clean) return;
    const newPiece: BuilderPieceDraft = {
      id: makeId('pc'),
      name: clean.slice(0, 100),
      group_id: null,
      sort_order: pieces.length,
      canvas_layout: { nodes: [], edges: [] },
    };
    setPieces((prev) => [...prev, newPiece]);
    setActivePieceId(newPiece.id);
    setNewPieceName('');
    setShowAddPiecePopover(false);
    setSaveError(null);
  };

  const handleDeletePiece = (pieceId: string) => {
    if (readOnly) return;
    setPieces((prev) => {
      const next = prev.filter((p) => p.id !== pieceId);
      if (activePieceId === pieceId) {
        setActivePieceId(next[0]?.id || null);
      }
      return next;
    });
    setSelectedPieceIdsForGroup((prev) => prev.filter((id) => id !== pieceId));
  };

  // Folder button (📁) two-step flow
  const handleFolderButtonClick = () => {
    if (readOnly) return;
    if (!isGroupSelectMode) {
      // الضغطة الأولى على 📁: تفعيل وضع اختيار القطع
      setIsGroupSelectMode(true);
      setSelectedPieceIdsForGroup([]);
      setShowAddPiecePopover(false);
      return;
    }
    // الضغطة الثانية على 📁: فتح نافذة تسمية المجموعة إن تم اختيار قطعة أو أكثر، وإلا إلغاء الوضع
    if (selectedPieceIdsForGroup.length === 0) {
      setIsGroupSelectMode(false);
      return;
    }
    setEditingGroupId(null);
    setGroupNameInput('تيشرت');
    setGroupGarmentType('tshirt');
    setShowGroupNameModal(true);
  };

  const togglePieceForGroup = (pieceId: string) => {
    setSelectedPieceIdsForGroup((prev) =>
      prev.includes(pieceId) ? prev.filter((id) => id !== pieceId) : [...prev, pieceId]
    );
  };

  const handleConfirmGroupModal = () => {
    const cleanName = groupNameInput.trim();
    if (!cleanName) return;

    if (editingGroupId) {
      setGroups((prev) =>
        prev.map((g) =>
          g.id === editingGroupId
            ? { ...g, name: cleanName.slice(0, 100), garment_type: groupGarmentType || 'custom' }
            : g
        )
      );
      setEditingGroupId(null);
      setShowGroupNameModal(false);
      return;
    }

    const newGroupId = makeId('grp');
    const newGroup: BuilderGroupDraft = {
      id: newGroupId,
      name: cleanName.slice(0, 100),
      garment_type: groupGarmentType || 'custom',
      sort_order: groups.length,
    };

    const selectedSet = new Set(selectedPieceIdsForGroup);
    setGroups((prev) => [...prev, newGroup]);
    setPieces((prev) =>
      prev.map((p) => (selectedSet.has(p.id) ? { ...p, group_id: newGroupId } : p))
    );
    setSelectedPieceIdsForGroup([]);
    setIsGroupSelectMode(false);
    setShowGroupNameModal(false);
  };

  const handleUngroup = (groupId: string) => {
    if (readOnly) return;
    setPieces((prev) => prev.map((p) => (p.group_id === groupId ? { ...p, group_id: null } : p)));
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
  };

  const handleOpenRenameGroup = (grp: BuilderGroupDraft) => {
    if (readOnly) return;
    setEditingGroupId(grp.id);
    setGroupNameInput(grp.name);
    setGroupGarmentType(grp.garment_type || 'custom');
    setShowGroupNameModal(true);
  };

  // Non-destructive per-piece preset application (NEVER wipes groups or sibling pieces!)
  const handleApplyTemplate = (presetId: string) => {
    if (readOnly) return;
    const preset = PIECE_ROUTING_PRESETS.find((t) => t.id === presetId);
    if (!preset) return;

    setPresetHint(null);
    setSaveError(null);
    setSelectedEdgeId(null);
    setSelectedNodeId(null);

    if (pieces.length === 0) {
      const starterId = makeId('pc');
      const starterPiece: BuilderPieceDraft = {
        id: starterId,
        name: 'قطعة 1',
        group_id: null,
        sort_order: 0,
        canvas_layout: preset.buildLayout(),
      };
      setPieces([starterPiece]);
      setActivePieceId(starterId);
      return;
    }

    let targetId = activePieceId;
    if (!targetId) {
      if (pieces.length === 1) {
        targetId = pieces[0].id;
        setActivePieceId(targetId);
      } else {
        const msg = 'اختر القطعة المراد تطبيق القالب عليها أولاً';
        setPresetHint(msg);
        addFlashMessage(msg, 'warning');
        return;
      }
    }

    const nextLayout = preset.buildLayout();
    setPieces((prev) =>
      prev.map((p) => (p.id === targetId ? { ...p, canvas_layout: nextLayout } : p))
    );
  };

  // 1-Click Quick Group Starter (appends group + starter piece(s) without wiping existing items!)
  const handleQuickGroupStarter = (starterId: string) => {
    if (readOnly) return;
    const starter = QUICK_GROUP_STARTERS.find((s) => s.id === starterId);
    if (!starter) return;
    const added = starter.buildAppend(makeId, groups.length, pieces.length);
    setGroups((prev) => [...prev, ...added.groups]);
    setPieces((prev) => [...prev, ...added.pieces]);
    if (added.pieces[0]) {
      setActivePieceId(added.pieces[0].id);
    }
    setPresetHint(null);
    setSaveError(null);
    setSelectedEdgeId(null);
    setSelectedNodeId(null);
  };

  // Add stage node onto canvas (click or drop)
  const addStageNode = (
    stageKey: RoutingStageKey,
    coords?: { x: number; y: number },
    autoConnectTail = false
  ) => {
    if (readOnly) return;
    if (!activePiece) {
      // إن لم توجد قطعة بعد، أنشئ قطعة افتراضية تلقائياً لتسهيل التجربة
      const defaultPieceId = makeId('pc');
      const firstNode: RoutingCanvasNode = {
        id: makeId('n'),
        stage_key: stageKey,
        x: coords ? Math.max(24, coords.x) : 72,
        y: coords ? Math.max(84, coords.y) : 170,
      };
      setPieces([
        {
          id: defaultPieceId,
          name: 'قطعة 1',
          group_id: null,
          sort_order: 0,
          canvas_layout: { nodes: [firstNode], edges: [] },
        },
      ]);
      setActivePieceId(defaultPieceId);
      return;
    }

    updateActiveCanvas((prev) => {
      let x = coords?.x;
      let y = coords?.y;

      // اكتشاف آخر عقدة بلا سهم أمامي خارج (للإضافة السريعة المتسلسلة)
      const hasForwardOut = new Set(prev.edges.filter((e) => !e.is_loop).map((e) => e.from));
      const tailNodes = prev.nodes.filter((n) => !hasForwardOut.has(n.id));
      const tailNode = tailNodes.length > 0 ? tailNodes[tailNodes.length - 1] : prev.nodes[prev.nodes.length - 1];

      if (x === undefined || y === undefined) {
        if (!tailNode) {
          x = 64;
          y = 170;
        } else {
          const nextIdx = prev.nodes.length;
          if (nextIdx % 5 === 0) {
            x = 64;
            y = tailNode.y + 155;
          } else {
            x = tailNode.x + 228;
            y = tailNode.y;
          }
        }
      }

      const newNode: RoutingCanvasNode = {
        id: makeId('n'),
        stage_key: stageKey,
        x: Math.max(20, Math.round(x)),
        y: Math.max(80, Math.round(y)),
      };

      const nextEdges = [...prev.edges];
      if (autoConnectTail && tailNode && !hasForwardOut.has(tailNode.id)) {
        nextEdges.push({
          id: makeId('e'),
          from: tailNode.id,
          to: newNode.id,
          is_loop: false,
          loop_count: 0,
        });
      }

      return {
        nodes: [...prev.nodes, newNode],
        edges: nextEdges,
      };
    });
  };

  // Connect two nodes (auto-detects backward loop arrow!)
  const connectNodes = useCallback(
    (fromId: string, toId: string) => {
      if (readOnly || !fromId || !toId) return;
      updateActiveCanvas((prev) => {
        const exists = prev.edges.some((e) => e.from === fromId && e.to === toId);
        if (exists) return prev;

        const isLoop = isBackwardLoopEdge(prev, fromId, toId);
        let nextEdges = [...prev.edges];

        if (!isLoop) {
          // سهم أمامي واحد فقط يخرج من نفس العقدة — نستبدل القديم إن وُجد لتجربة سلسة
          nextEdges = nextEdges.filter((e) => !(e.from === fromId && !e.is_loop));
        }

        const newEdge: RoutingCanvasEdge = {
          id: makeId(isLoop ? 'el' : 'e'),
          from: fromId,
          to: toId,
          is_loop: isLoop,
          loop_count: isLoop ? 1 : 0,
        };
        return {
          ...prev,
          edges: [...nextEdges, newEdge],
        };
      });
    },
    [readOnly, updateActiveCanvas]
  );

  const handleDeleteNode = (nodeId: string) => {
    if (readOnly) return;
    updateActiveCanvas((prev) => ({
      nodes: prev.nodes.filter((n) => n.id !== nodeId),
      edges: prev.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
    }));
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
    if (connectingFromNodeId === nodeId) {
      setConnectingFromNodeId(null);
      setConnectingPointer(null);
    }
  };

  const handleDeleteEdge = (edgeId: string) => {
    if (readOnly) return;
    updateActiveCanvas((prev) => ({
      ...prev,
      edges: prev.edges.filter((e) => e.id !== edgeId),
    }));
    if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
  };

  const handleUpdateLoopCount = (edgeId: string, nextCount: number) => {
    if (readOnly) return;
    const clamped = Math.min(5, Math.max(1, Math.round(nextCount)));
    updateActiveCanvas((prev) => ({
      ...prev,
      edges: prev.edges.map((e) =>
        e.id === edgeId ? { ...e, is_loop: true, loop_count: clamped } : e
      ),
    }));
  };

  // Convert client pointer position to canvas coordinates
  const clientToCanvas = useCallback(
    (clientX: number, clientY: number) => {
      const el = canvasViewportRef.current;
      if (!el) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      return {
        x: (clientX - rect.left + el.scrollLeft) / zoom,
        y: (clientY - rect.top + el.scrollTop) / zoom,
      };
    },
    [zoom]
  );

  // Canvas pointer move / up listeners for dragging nodes & drawing arrows
  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragNodeRef.current) {
      const drag = dragNodeRef.current;
      const dx = (e.clientX - drag.startClientX) / zoom;
      const dy = (e.clientY - drag.startClientY) / zoom;
      const nx = Math.max(16, Math.round(drag.origX + dx));
      const ny = Math.max(80, Math.round(drag.origY + dy));
      setPieces((prev) =>
        prev.map((p) =>
          p.id === activePieceId
            ? {
                ...p,
                canvas_layout: {
                  ...p.canvas_layout,
                  nodes: p.canvas_layout.nodes.map((n) =>
                    n.id === drag.nodeId ? { ...n, x: nx, y: ny } : n
                  ),
                },
              }
            : p
        )
      );
      return;
    }

    if (connectingFromNodeId) {
      setConnectingPointer(clientToCanvas(e.clientX, e.clientY));
    }
  };

  const handleCanvasPointerUp = () => {
    if (dragNodeRef.current) {
      dragNodeRef.current = null;
    }
    if (connectingFromNodeId && connectingPointer) {
      // إن لم يُفلت فوق كارت مستهدف، أبقِ وضع الوصل بالنقر أو أغلقه إن سحب بعيداً
      setConnectingPointer(null);
    }
  };

  // Drag & Drop from Stage Palette onto Canvas
  const handleCanvasDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleCanvasDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const stageKey = e.dataTransfer.getData('application/x-routing-stage') as RoutingStageKey;
    if (!stageKey || !ROUTING_STAGE_MAP[stageKey]) return;
    const pos = clientToCanvas(e.clientX, e.clientY);
    addStageNode(stageKey, { x: pos.x - NODE_W / 2, y: pos.y - NODE_H / 2 }, false);
  };

  // Compute canvas bounding size so scrollbars grow dynamically
  const canvasDimensions = useMemo(() => {
    const nodes = activePiece?.canvas_layout.nodes || [];
    let maxX = 1180;
    let maxY = 560;
    for (const n of nodes) {
      if (n.x + NODE_W + 180 > maxX) maxX = n.x + NODE_W + 180;
      if (n.y + NODE_H + 180 > maxY) maxY = n.y + NODE_H + 180;
    }
    return { width: maxX, height: maxY };
  }, [activePiece]);

  // Organize top bar items into grouped containers + ungrouped single pieces
  const topBarItems = useMemo(() => {
    const groupColorById = new Map<string, number>();
    groups.forEach((g, idx) => groupColorById.set(g.id, idx % GROUP_PALETTE.length));

    const emittedGroupIds = new Set<string>();
    const items: Array<
      | { kind: 'group'; group: BuilderGroupDraft; colorIdx: number; members: BuilderPieceDraft[] }
      | { kind: 'single'; piece: BuilderPieceDraft }
    > = [];

    for (const piece of pieces) {
      if (piece.group_id) {
        if (emittedGroupIds.has(piece.group_id)) continue;
        const grp = groups.find((g) => g.id === piece.group_id);
        if (grp) {
          emittedGroupIds.add(grp.id);
          const members = pieces.filter((p) => p.group_id === grp.id);
          items.push({
            kind: 'group',
            group: grp,
            colorIdx: groupColorById.get(grp.id) ?? 0,
            members,
          });
          continue;
        }
      }
      items.push({ kind: 'single', piece });
    }
    return items;
  }, [groups, pieces]);

  // Save handler (API PUT for existing model OR draft callback for new model)
  const handleSave = async () => {
    if (readOnly || saving) return;
    if (allErrors.length > 0) {
      setSaveError(allErrors[0]);
      return;
    }
    const payload = buildPayloadFromDraft(groups, pieces);
    setSaveError(null);

    if (!modelId) {
      onSaveDraft?.(payload);
      addFlashMessage('تم تجهيز خط سير الموديل وسيُحفظ فور إنشاء الموديل');
      onClose();
      return;
    }

    setSaving(true);
    try {
      const preview = await api.previewRoutingConversion(modelId, payload);
      if (preview.is_legacy_with_progress) {
        const initPlacements: Record<number, number> = {};
        for (const p of preview.pieces || []) {
          initPlacements[p.piece_index] = p.default_step_index;
        }
        setPiecePlacements(initPlacements);
        setConversionMode(null);
        setConversionError(null);
        setConversionPendingPayload(payload);
        setConversionPreview(preview);
        setSaving(false);
        return;
      }

      const saved = await api.saveModelRouting(modelId, payload);
      addFlashMessage(`تم حفظ خط سير الموديل ${saved.model_code} بنجاح`);
      await refreshState();
      onSaved?.(saved);
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || 'فشل حفظ خط سير الموديل. يرجى مراجعة الرسمة والمحاولة مرة أخرى.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmConversion = async () => {
    if (!modelId || !conversionPreview || !conversionPendingPayload || converting) return;
    if (!conversionMode) {
      setConversionError('يرجى اختيار طريقة التحويل أولاً.');
      return;
    }

    if (conversionMode === 'preserve_and_place') {
      const blockedPiece = conversionPreview.pieces.find((p) => p.allowed_steps.length === 0);
      if (blockedPiece) {
        setConversionError(
          `القطعة «${blockedPiece.piece_name}» لا تحتوي على خطوات متاحة حتى مرحلة «${conversionPreview.highest_reached_stage_label}». أضف مرحلة أبكر أو اختر البدء من الصفر.`
        );
        return;
      }
    }

    setConverting(true);
    setConversionError(null);
    try {
      const placements =
        conversionMode === 'preserve_and_place'
          ? conversionPreview.pieces.map((p) => ({
              piece_index: p.piece_index,
              piece_name: p.piece_name,
              target_step_index: piecePlacements[p.piece_index] ?? p.default_step_index,
            }))
          : undefined;

      const saved = await api.convertToDynamicRouting(modelId, {
        mode: conversionMode,
        routing_payload: conversionPendingPayload,
        ...(placements ? { piece_placements: placements } : {}),
      });
      addFlashMessage(
        conversionMode === 'reset_and_refund'
          ? `تم تحويل الموديل ${saved.model_code} واسترداد الخامات وإعادة البدء من التصميم`
          : `تم تحويل الموديل ${saved.model_code} مع الإبقاء على الخامات وتحديد مراحل القطع`
      );
      setConversionPreview(null);
      setConversionPendingPayload(null);
      await refreshState();
      onSaved?.(saved);
      onClose();
    } catch (err: any) {
      setConversionError(err?.message || 'تعذّر إتمام التحويل. يرجى مراجعة الاختيارات والمحاولة مرة أخرى.');
    } finally {
      setConverting(false);
    }
  };

  const activeNodeMap = useMemo(() => {
    const map = new Map<string, RoutingCanvasNode>();
    for (const n of activePiece?.canvas_layout.nodes || []) {
      map.set(n.id, n);
    }
    return map;
  }, [activePiece]);

  const connectingFromNode = connectingFromNodeId ? activeNodeMap.get(connectingFromNodeId) || null : null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/80 backdrop-blur-xs">
      <div
        dir="rtl"
        className="fixed inset-2 sm:inset-4 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
      >
        {/* 1) Top Header + Centered Pieces/Folder Bar + Top-Right Help (❓) */}
        <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* أقصى أعلى اليمين (في RTL = البداية اليمنى): زر علامة الاستفهام ❓ + عنوان اللوحة */}
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowHelpPanel((v) => !v)}
                title="تعليمات وشرح استخدام لوحة خط سير الموديل"
                className={`w-9 h-9 rounded-full border flex items-center justify-center text-sm font-black transition cursor-pointer ${
                  showHelpPanel
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:border-indigo-400'
                }`}
              >
                <HelpCircle className="w-4 h-4" />
              </button>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <span>🔀 خط سير الموديل</span>
                  </h2>
                  {modelCode && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                      {modelCode}
                    </span>
                  )}
                  {readOnly && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      عرض فقط
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:block">
                  ارسم مسار كل قطعة ومجموعات التجميع قبل المكن بمرونة كاملة
                </p>
              </div>
            </div>

            {/* المنتصف: شريط القطع + زر + الدائري + أيقونة الفولدر 📁 */}
            <div className="flex-1 flex flex-col items-center justify-center min-w-[260px]">
              <div className="flex flex-wrap items-start justify-center gap-2.5">
                {/* القطع والمجموعات */}
                {topBarItems.map((item) => {
                  if (item.kind === 'group') {
                    const palette = GROUP_PALETTE[item.colorIdx];
                    return (
                      <div key={item.group.id} className="flex flex-col items-center">
                        {/* حاوية المجموعة بإطار موحّد وحواف متلامسة مسطحة */}
                        <div
                          className={`inline-flex items-stretch rounded-xl border p-0.5 shadow-2xs transition ${palette.container}`}
                        >
                          <div className={`inline-flex items-stretch divide-x divide-x-reverse ${palette.divider}`}>
                            {item.members.map((member, mIdx) => {
                              const isFirst = mIdx === 0;
                              const isLast = mIdx === item.members.length - 1;
                              const isActive = member.id === activePieceId;
                              const isSelectedForGrp = selectedPieceIdsForGroup.includes(member.id);
                              const memberErr = Boolean(pieceCompileMap.get(member.id)?.error);

                              // الحواف المتلامسة مسطحة تماماً (rounded-none)، والخارجية فقط مدورة
                              const edgeRounding =
                                isFirst && isLast
                                  ? 'rounded-[10px]'
                                  : isFirst
                                  ? 'rounded-s-[10px] rounded-e-none'
                                  : isLast
                                  ? 'rounded-e-[10px] rounded-s-none'
                                  : 'rounded-none';

                              return (
                                <div
                                  key={member.id}
                                  className={`relative flex items-center transition ${edgeRounding} ${
                                    isGroupSelectMode && isSelectedForGrp
                                      ? 'ring-2 ring-indigo-500 z-10 bg-indigo-600 text-white'
                                      : isActive
                                      ? palette.activePill
                                      : palette.idlePill
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (isGroupSelectMode) {
                                        togglePieceForGroup(member.id);
                                      } else {
                                        setActivePieceId(member.id);
                                        setPresetHint(null);
                                        setSelectedEdgeId(null);
                                        setSelectedNodeId(null);
                                      }
                                    }}
                                    className="px-3 py-1.5 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                                  >
                                    {isGroupSelectMode && (
                                      <span
                                        className={`w-3.5 h-3.5 rounded flex items-center justify-center border text-[9px] ${
                                          isSelectedForGrp
                                            ? 'bg-white text-indigo-700 border-white'
                                            : 'border-slate-400 dark:border-slate-500'
                                        }`}
                                      >
                                        {isSelectedForGrp && <Check className="w-2.5 h-2.5" />}
                                      </span>
                                    )}
                                    <span>{member.name}</span>
                                    {memberErr && !isActive && (
                                      <span
                                        className="w-1.5 h-1.5 rounded-full bg-amber-500"
                                        title="يحتاج إكمال المسار"
                                      />
                                    )}
                                  </button>
                                  {!readOnly && !isGroupSelectMode && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleDeletePiece(member.id);
                                      }}
                                      title="حذف القطعة"
                                      className={`pe-1.5 ps-0.5 py-1 opacity-60 hover:opacity-100 cursor-pointer ${
                                        isActive ? 'text-white' : 'text-slate-400 hover:text-rose-600'
                                      }`}
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {/* اسم المجموعة مباشرة أسفل القطع + تعديل / فك التجميع */}
                        <div className="mt-1 flex items-center gap-1">
                          <span className={`text-[11px] font-black leading-none ${palette.label}`}>
                            {item.group.name}
                          </span>
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenRenameGroup(item.group)}
                                title="تعديل اسم المجموعة"
                                className="p-0.5 rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
                              >
                                <Pencil className="w-2.5 h-2.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUngroup(item.group.id)}
                                title="فك تجميع المجموعة"
                                className="p-0.5 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                              >
                                <Unlink className="w-2.5 h-2.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  }

                  // قطعة مستقلة غير مجمّعة
                  const piece = item.piece;
                  const isActive = piece.id === activePieceId;
                  const isSelectedForGrp = selectedPieceIdsForGroup.includes(piece.id);
                  const pieceErr = Boolean(pieceCompileMap.get(piece.id)?.error);

                  return (
                    <div
                      key={piece.id}
                      className={`inline-flex items-center rounded-xl border transition shadow-2xs ${
                        isGroupSelectMode && isSelectedForGrp
                          ? 'bg-indigo-600 text-white border-indigo-600 ring-2 ring-indigo-300 dark:ring-indigo-500/60'
                          : isActive
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-300 dark:border-slate-700 hover:border-indigo-400'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (isGroupSelectMode) {
                            togglePieceForGroup(piece.id);
                          } else {
                            setActivePieceId(piece.id);
                            setPresetHint(null);
                            setSelectedEdgeId(null);
                            setSelectedNodeId(null);
                          }
                        }}
                        className="px-3.5 py-2 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                      >
                        {isGroupSelectMode && (
                          <span
                            className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${
                              isSelectedForGrp
                                ? 'bg-white text-indigo-700 border-white'
                                : 'border-slate-400 dark:border-slate-500'
                            }`}
                          >
                            {isSelectedForGrp && <Check className="w-2.5 h-2.5" />}
                          </span>
                        )}
                        <span>{piece.name}</span>
                        {pieceErr && !isActive && (
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="يحتاج إكمال المسار" />
                        )}
                      </button>
                      {!readOnly && !isGroupSelectMode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeletePiece(piece.id);
                          }}
                          title="حذف القطعة"
                          className={`pe-2 ps-0.5 py-1.5 opacity-60 hover:opacity-100 cursor-pointer ${
                            isActive ? 'text-white' : 'text-slate-400 hover:text-rose-600'
                          }`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}

                {/* زر + الدائري البارز لإضافة قطعة + Popover أنيق */}
                {!readOnly && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddPiecePopover((v) => !v);
                        setIsGroupSelectMode(false);
                      }}
                      title="إضافة قطعة جديدة"
                      className="w-9 h-9 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm flex items-center justify-center transition cursor-pointer"
                    >
                      <Plus className="w-5 h-5" />
                    </button>

                    {showAddPiecePopover && (
                      <div className="absolute top-11 start-1/2 translate-x-1/2 z-40 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl p-3.5 space-y-2.5 animate-in fade-in zoom-in-95 duration-100">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-extrabold text-slate-900 dark:text-slate-100">
                            إضافة قطعة جديدة
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowAddPiecePopover(false)}
                            className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            maxLength={100}
                            value={newPieceName}
                            onChange={(e) => setNewPieceName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleCreatePiece(newPieceName);
                              }
                            }}
                            placeholder="مثال: صدر، كم، ضهر، بنطلون..."
                            className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                          />
                          <button
                            type="button"
                            onClick={() => handleCreatePiece(newPieceName)}
                            disabled={!newPieceName.trim()}
                            className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                          >
                            إضافة
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {QUICK_PIECE_SUGGESTIONS.map((sug) => (
                            <button
                              key={sug}
                              type="button"
                              onClick={() => handleCreatePiece(sug)}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-950/60 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition cursor-pointer"
                            >
                              + {sug}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* أيقونة الفولدر 📁 — تظهر تلقائياً بجانب + بمجرد وجود قطعتين أو أكثر */}
                {!readOnly && pieces.length >= 2 && (
                  <button
                    type="button"
                    onClick={handleFolderButtonClick}
                    title={
                      isGroupSelectMode
                        ? selectedPieceIdsForGroup.length > 0
                          ? 'اضغط مرة ثانية لتسمية المجموعة وتأكيد التجميع'
                          : 'إلغاء وضع التجميع'
                        : 'تجميع القطع في مجموعة قص/مكن واحدة (📁)'
                    }
                    className={`h-9 px-3 rounded-full border flex items-center gap-1.5 text-xs font-extrabold transition cursor-pointer ${
                      isGroupSelectMode
                        ? selectedPieceIdsForGroup.length > 0
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 shadow-sm'
                          : 'bg-amber-500 hover:bg-amber-600 text-white border-amber-500 shadow-sm'
                        : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    <Folder className="w-4 h-4" />
                    <span>
                      {isGroupSelectMode
                        ? selectedPieceIdsForGroup.length > 0
                          ? `تأكيد المجموعة (${selectedPieceIdsForGroup.length})`
                          : 'إلغاء التجميع'
                        : '📁'}
                    </span>
                  </button>
                )}
              </div>

              {/* الرسالة الواضحة مباشرة تحت الفولدر عند تفعيل وضع اختيار القطع */}
              {isGroupSelectMode && (
                <div className="mt-2 px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-bold text-indigo-800 dark:text-indigo-200 text-center animate-in fade-in duration-150">
                  Please select pieces you want to add to the group — يرجى اختيار القطع لإضافتها إلى المجموعة
                </div>
              )}
            </div>

            {/* أقصى اليسار (في RTL): زر إغلاق النافذة */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="p-2 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* شريط قوالب القطعة الواحدة + الإضافة السريعة للمجموعات (بدون مسح العناصر الموجودة) */}
          {!readOnly && (
            <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* 3 قوالب على مستوى القطعة المختارة فقط */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-slate-600 dark:text-slate-300">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    <span>
                      قوالب القطعة
                      {activePiece ? ` (${activePiece.name})` : ''}:
                    </span>
                  </span>
                  {PIECE_ROUTING_PRESETS.map((preset, idx) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleApplyTemplate(preset.id)}
                      title={preset.subtitle}
                      className="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-800 dark:text-slate-100 hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-slate-700 text-[11px] font-bold transition cursor-pointer"
                    >
                      {idx + 1}. {preset.title}
                    </button>
                  ))}
                </div>

                {/* إضافة سريعة بضغطة زر دون مسح الموجود */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
                    إضافة سريعة:
                  </span>
                  {QUICK_GROUP_STARTERS.map((starter) => (
                    <button
                      key={starter.id}
                      type="button"
                      onClick={() => handleQuickGroupStarter(starter.id)}
                      title={starter.subtitle}
                      className="px-2.5 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-extrabold transition cursor-pointer"
                    >
                      {starter.label}
                    </button>
                  ))}
                </div>
              </div>

              {presetHint && (
                <div
                  role="status"
                  className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 text-[11px] font-extrabold flex items-center justify-between gap-2"
                >
                  <span>⚠️ {presetHint}</span>
                  <button
                    type="button"
                    onClick={() => setPresetHint(null)}
                    className="p-0.5 rounded hover:bg-amber-200/50 dark:hover:bg-amber-900/50 cursor-pointer"
                    aria-label="إغلاق التنبيه"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2) Split Workspace: Stage Palette on the LEFT + Freeform Dotted Canvas in the CENTER (+ Optional Help Drawer) */}
        <div dir="ltr" className="flex-1 min-h-0 flex overflow-hidden relative">
          {/* العمود الأيسر: كروت المراحل مقسّمة ومنظّمة */}
          <aside
            dir="rtl"
            className="w-56 sm:w-64 shrink-0 bg-slate-50 dark:bg-slate-900 border-e border-slate-200 dark:border-slate-800 overflow-y-auto p-3 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-slate-800 dark:text-slate-100">
                مراحل خط الإنتاج
              </span>
              <span className="text-[10px] font-bold text-slate-400">اسحب أو اضغط</span>
            </div>

            {ROUTING_STAGE_CATEGORIES.map((cat) => (
              <div key={cat.id} className="space-y-1.5">
                <h4 className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400 px-1">
                  {cat.title}
                </h4>
                <div className="space-y-1.5">
                  {cat.stages.map((st) => (
                    <div
                      key={st.key}
                      draggable={!readOnly}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-routing-stage', st.key);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => addStageNode(st.key, undefined, true)}
                      className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs font-extrabold transition select-none ${
                        readOnly
                          ? 'opacity-70 cursor-default'
                          : 'cursor-grab active:cursor-grabbing hover:shadow-sm'
                      } ${st.accentClass}`}
                      title="اسحب إلى الورقة المنقّطة أو اضغط للإضافة السريعة"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm shrink-0">{st.emoji}</span>
                        <span className="truncate">{st.label}</span>
                      </div>
                      {!readOnly && (
                        <Plus className="w-3.5 h-3.5 opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </aside>

          {/* الوسط: الورقة المنقّطة الحرة (Dotted Freeform Canvas مثل Apple Freeform) */}
          <div className="flex-1 min-w-0 relative flex flex-col bg-slate-50 dark:bg-slate-950">
            {/* شريط أدوات عائم فوق الورقة المنقّطة */}
            <div
              dir="rtl"
              className="absolute top-3 end-3 z-20 flex flex-wrap items-center gap-1.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border border-slate-200 dark:border-slate-700 rounded-xl p-1.5 shadow-sm"
            >
              {activePiece && (
                <span className="px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[11px] font-black">
                  القطعة: {activePiece.name}
                </span>
              )}
              {!readOnly && activePiece && (
                <button
                  type="button"
                  onClick={() => updateActiveCanvas((prev) => autoLayoutCanvas(prev))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition cursor-pointer"
                  title="ترتيب الكروت تلقائياً"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>ترتيب تلقائي</span>
                </button>
              )}
              <div className="flex items-center gap-0.5 border-s border-slate-200 dark:border-slate-700 ps-1.5">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
                  className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                  title="تصغير"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-black text-slate-700 dark:text-slate-200 w-10 text-center tabular-nums">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
                  className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                  title="تكبير"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                  title="إعادة ضبط التكبير (100%)"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
              {!readOnly && activePiece && activePiece.canvas_layout.nodes.length > 0 && (
                <button
                  type="button"
                  onClick={() => updateActiveCanvas(() => ({ nodes: [], edges: [] }))}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-bold cursor-pointer"
                  title="مسح مراحل القطعة الحالية"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>مسح</span>
                </button>
              )}
            </div>

            {connectingFromNodeId && (
              <div
                dir="rtl"
                className="absolute top-3 start-3 z-20 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold shadow-md"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>اضغط على المرحلة المستهدفة لوصل السهم (الرجوع لمرحلة سابقة يُنشئ سهم تكرار تلقائياً)</span>
                <button
                  type="button"
                  onClick={() => {
                    setConnectingFromNodeId(null);
                    setConnectingPointer(null);
                  }}
                  className="ms-1 px-1.5 py-0.5 rounded bg-white/20 hover:bg-white/30 text-[10px] cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            )}

            {/* مساحة الورقة المنقّطة القابلة للتمرير */}
            <div
              ref={canvasViewportRef}
              onDragOver={handleCanvasDragOver}
              onDrop={handleCanvasDrop}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onClick={() => {
                setSelectedEdgeId(null);
                setSelectedNodeId(null);
                if (connectingFromNodeId) {
                  setConnectingFromNodeId(null);
                  setConnectingPointer(null);
                }
              }}
              className="flex-1 overflow-auto relative select-none"
              style={{
                backgroundImage:
                  'radial-gradient(circle, rgba(148, 163, 184, 0.42) 1.3px, transparent 1.3px)',
                backgroundSize: `${Math.round(22 * zoom)}px ${Math.round(22 * zoom)}px`,
              }}
            >
              {loading ? (
                <div dir="rtl" className="h-full flex items-center justify-center text-sm font-bold text-slate-500 dark:text-slate-400">
                  جارٍ تحميل مخطط خط سير الموديل...
                </div>
              ) : !activePiece ? (
                <div dir="rtl" className="h-full flex flex-col items-center justify-center text-center p-8 gap-3">
                  <div className="w-14 h-14 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-center text-2xl">
                    🔀
                  </div>
                  <h3 className="text-base font-black text-slate-800 dark:text-slate-100">
                    ابدأ برسم خط سير الموديل
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md leading-relaxed">
                    اضغط على زر <strong className="text-indigo-600 dark:text-indigo-400">+</strong> بالأعلى لإضافة قطعة (مثل: صدر، كم، بنطلون)، أو اختر أحد القوالب الجاهزة لتعبئة المخطط فوراً وتعديله كما تشاء.
                  </p>
                </div>
              ) : (
                <div
                  className="relative origin-top-left"
                  style={{
                    width: canvasDimensions.width,
                    height: canvasDimensions.height,
                    transform: `scale(${zoom})`,
                  }}
                >
                  {/* طبقة أسهم الـ SVG المنحنية */}
                  <svg
                    width={canvasDimensions.width}
                    height={canvasDimensions.height}
                    className="absolute inset-0 pointer-events-none"
                  >
                    <defs>
                      <marker
                        id="routing-arrow-fwd"
                        markerWidth="10"
                        markerHeight="10"
                        refX="8.5"
                        refY="5"
                        orient="auto"
                      >
                        <path d="M 0 1 L 9 5 L 0 9 z" fill="#4f46e5" />
                      </marker>
                      <marker
                        id="routing-arrow-fwd-selected"
                        markerWidth="10"
                        markerHeight="10"
                        refX="8.5"
                        refY="5"
                        orient="auto"
                      >
                        <path d="M 0 1 L 9 5 L 0 9 z" fill="#e11d48" />
                      </marker>
                      <marker
                        id="routing-arrow-loop"
                        markerWidth="10"
                        markerHeight="10"
                        refX="8.5"
                        refY="5"
                        orient="auto"
                      >
                        <path d="M 0 1 L 9 5 L 0 9 z" fill="#d97706" />
                      </marker>
                    </defs>

                    {activePiece.canvas_layout.edges.map((edge) => {
                      const fromNode = activeNodeMap.get(edge.from);
                      const toNode = activeNodeMap.get(edge.to);
                      if (!fromNode || !toNode) return null;
                      const geom = computeEdgeGeometry(edge, fromNode, toNode);
                      const isSelected = selectedEdgeId === edge.id;
                      const strokeColor = edge.is_loop
                        ? '#d97706'
                        : isSelected
                        ? '#e11d48'
                        : '#4f46e5';

                      return (
                        <g key={edge.id} className="pointer-events-auto">
                          {/* مسار غير مرئي عريض لتسهيل الضغط على السهم */}
                          <path
                            d={geom.path}
                            fill="none"
                            stroke="transparent"
                            strokeWidth={18}
                            className="cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEdgeId(edge.id);
                              setSelectedNodeId(null);
                            }}
                          />
                          <path
                            d={geom.path}
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={isSelected ? 3.2 : edge.is_loop ? 2.8 : 2.4}
                            strokeDasharray={edge.is_loop ? '7 4' : undefined}
                            markerEnd={
                              edge.is_loop
                                ? 'url(#routing-arrow-loop)'
                                : isSelected
                                ? 'url(#routing-arrow-fwd-selected)'
                                : 'url(#routing-arrow-fwd)'
                            }
                            className="pointer-events-none transition-colors"
                          />
                        </g>
                      );
                    })}

                    {/* خط المعاينة المباشر أثناء سحب سهم جديد */}
                    {connectingFromNode && connectingPointer && (
                      <path
                        d={`M ${connectingFromNode.x + NODE_W} ${connectingFromNode.y + NODE_H / 2} L ${connectingPointer.x} ${connectingPointer.y}`}
                        fill="none"
                        stroke="#6366f1"
                        strokeWidth={2.5}
                        strokeDasharray="6 4"
                        markerEnd="url(#routing-arrow-fwd)"
                      />
                    )}
                  </svg>

                  {/* شارات التحكم فوق الأسهم (سهم التكرار: تكرار [1] مرة + حذف السهم) */}
                  {activePiece.canvas_layout.edges.map((edge) => {
                    const fromNode = activeNodeMap.get(edge.from);
                    const toNode = activeNodeMap.get(edge.to);
                    if (!fromNode || !toNode) return null;
                    const geom = computeEdgeGeometry(edge, fromNode, toNode);
                    const isSelected = selectedEdgeId === edge.id;

                    if (edge.is_loop) {
                      return (
                        <div
                          key={`ctrl-${edge.id}`}
                          dir="rtl"
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            left: geom.midX,
                            top: geom.midY - 14,
                            transform: 'translate(-50%, -50%)',
                          }}
                          className="absolute z-20 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/90 border-2 border-amber-400 dark:border-amber-600 shadow-md text-[11px] font-black text-amber-900 dark:text-amber-200 whitespace-nowrap"
                        >
                          <RefreshCw className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                          <span>تكرار:</span>
                          {readOnly ? (
                            <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 tabular-nums">
                              {edge.loop_count}
                            </span>
                          ) : (
                            <div className="inline-flex items-center gap-0.5 bg-white dark:bg-slate-900 rounded-lg border border-amber-300 dark:border-amber-700 px-0.5">
                              <button
                                type="button"
                                onClick={() => handleUpdateLoopCount(edge.id, edge.loop_count - 1)}
                                disabled={edge.loop_count <= 1}
                                className="w-4 h-4 flex items-center justify-center text-xs font-black text-amber-800 dark:text-amber-200 disabled:opacity-30 cursor-pointer"
                              >
                                -
                              </button>
                              <span className="px-1.5 text-xs font-black tabular-nums text-amber-950 dark:text-amber-100">
                                {edge.loop_count}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleUpdateLoopCount(edge.id, edge.loop_count + 1)}
                                disabled={edge.loop_count >= 5}
                                className="w-4 h-4 flex items-center justify-center text-xs font-black text-amber-800 dark:text-amber-200 disabled:opacity-30 cursor-pointer"
                              >
                                +
                              </button>
                            </div>
                          )}
                          <span>مرة</span>
                          {!readOnly && (
                            <button
                              type="button"
                              onClick={() => handleDeleteEdge(edge.id)}
                              title="حذف سهم التكرار"
                              className="ms-0.5 p-0.5 rounded-full hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-600 dark:text-rose-400 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    }

                    if (!isSelected || readOnly) return null;
                    return (
                      <button
                        key={`del-${edge.id}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteEdge(edge.id);
                        }}
                        style={{
                          left: geom.midX,
                          top: geom.midY,
                          transform: 'translate(-50%, -50%)',
                        }}
                        title="حذف السهم"
                        className="absolute z-20 w-6 h-6 rounded-full bg-rose-600 hover:bg-rose-700 text-white shadow-md flex items-center justify-center cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    );
                  })}

                  {/* كروت المراحل داخل الورقة المنقّطة */}
                  {activePiece.canvas_layout.nodes.map((node) => {
                    const meta = ROUTING_STAGE_MAP[node.stage_key];
                    const isSelected = selectedNodeId === node.id;
                    const isConnectingSource = connectingFromNodeId === node.id;

                    return (
                      <div
                        key={node.id}
                        dir="rtl"
                        style={{
                          left: node.x,
                          top: node.y,
                          width: NODE_W,
                          height: NODE_H,
                        }}
                        onPointerDown={(e) => {
                          if (readOnly) return;
                          // تجاهل البدء بالسحب عند الضغط على الأزرار أو نقاط الوصل
                          if ((e.target as HTMLElement).closest('[data-port],[data-node-action]')) {
                            return;
                          }
                          e.stopPropagation();
                          setSelectedNodeId(node.id);
                          setSelectedEdgeId(null);
                          dragNodeRef.current = {
                            nodeId: node.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origX: node.x,
                            origY: node.y,
                          };
                        }}
                        onPointerUp={(e) => {
                          if (connectingFromNodeId) {
                            e.stopPropagation();
                            connectNodes(connectingFromNodeId, node.id);
                            setConnectingFromNodeId(null);
                            setConnectingPointer(null);
                          }
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (connectingFromNodeId) {
                            connectNodes(connectingFromNodeId, node.id);
                            setConnectingFromNodeId(null);
                            setConnectingPointer(null);
                          } else {
                            setSelectedNodeId(node.id);
                            setSelectedEdgeId(null);
                          }
                        }}
                        className={`absolute z-10 rounded-2xl border-2 px-3.5 py-2 shadow-sm flex items-center justify-between gap-2 transition-shadow ${
                          readOnly ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                        } ${
                          isConnectingSource
                            ? 'ring-2 ring-indigo-500 border-indigo-600 bg-white dark:bg-slate-800'
                            : isSelected
                            ? 'ring-2 ring-indigo-400/70 shadow-md ' + meta.accentClass
                            : meta.accentClass
                        }`}
                      >
                        {/* نقطة الدخول (Input Port — يسار الكارت في إحداثيات اللوحة) */}
                        <button
                          type="button"
                          data-port="in"
                          title="نقطة دخول السهم"
                          onPointerUp={(e) => {
                            e.stopPropagation();
                            if (connectingFromNodeId) {
                              connectNodes(connectingFromNodeId, node.id);
                              setConnectingFromNodeId(null);
                              setConnectingPointer(null);
                            }
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (connectingFromNodeId) {
                              connectNodes(connectingFromNodeId, node.id);
                              setConnectingFromNodeId(null);
                              setConnectingPointer(null);
                            }
                          }}
                          className={`absolute -left-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-white dark:border-slate-900 shadow-xs flex items-center justify-center transition ${
                            connectingFromNodeId
                              ? 'bg-emerald-500 scale-125 cursor-pointer'
                              : 'bg-slate-400 dark:bg-slate-500'
                          }`}
                        />

                        {/* محتوى الكارت */}
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-lg shrink-0">{meta.emoji}</span>
                          <div className="min-w-0">
                            <div className="text-xs font-black truncate">{meta.label}</div>
                            <div className="text-[10px] opacity-70 font-bold truncate">
                              {node.stage_key}
                            </div>
                          </div>
                        </div>

                        {!readOnly && (
                          <button
                            type="button"
                            data-node-action="delete"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteNode(node.id);
                            }}
                            title="حذف المرحلة من اللوحة"
                            className="p-1 rounded-lg opacity-55 hover:opacity-100 hover:bg-rose-100 dark:hover:bg-rose-950/60 hover:text-rose-600 transition cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {/* نقطة الخروج (Output Port — يمين الكارت في إحداثيات اللوحة) */}
                        {!readOnly && (
                          <button
                            type="button"
                            data-port="out"
                            title="اسحب أو اضغط هنا لوصل سهم إلى مرحلة أخرى"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setConnectingFromNodeId(node.id);
                              setConnectingPointer(clientToCanvas(e.clientX, e.clientY));
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConnectingFromNodeId((prev) => (prev === node.id ? null : node.id));
                              setConnectingPointer(null);
                            }}
                            className={`absolute -right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-white dark:border-slate-900 shadow-xs flex items-center justify-center transition cursor-crosshair hover:scale-125 ${
                              isConnectingSource
                                ? 'bg-indigo-600 scale-125'
                                : 'bg-indigo-500 hover:bg-indigo-600'
                            }`}
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* رسالة إرشادية عندما تكون لوحة القطعة الحالية فارغة */}
                  {activePiece.canvas_layout.nodes.length === 0 && (
                    <div
                      dir="rtl"
                      className="absolute inset-0 flex items-center justify-center pointer-events-none"
                    >
                      <div className="bg-white/90 dark:bg-slate-900/90 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl px-6 py-5 text-center max-w-sm shadow-xs">
                        <p className="text-xs font-black text-slate-800 dark:text-slate-100">
                          الورقة فارغة للقطعة «{activePiece.name}»
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                          اسحب أي مرحلة من العمود الأيسر وأفلتها هنا، أو اضغط عليها لإضافتها ووصلها تلقائياً.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* لوح التعليمات الجانبي المدمج عند الضغط على ❓ */}
          {showHelpPanel && (
            <aside
              dir="rtl"
              className="w-72 shrink-0 bg-white dark:bg-slate-900 border-s border-slate-200 dark:border-slate-800 overflow-y-auto p-4 space-y-3 animate-in slide-in-from-right duration-150"
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
                <span className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <HelpCircle className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>دليل استخدام خط السير</span>
                </span>
                <button
                  type="button"
                  onClick={() => setShowHelpPanel(false)}
                  className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2.5 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                  <p className="font-black text-slate-900 dark:text-slate-100 mb-0.5">
                    1. إضافة القطع بزر (+)
                  </p>
                  <p>
                    اضغط على الزر الدائري <strong>+</strong> بالأعلى لإضافة كل قطعة تمشي بكارت مستقل قبل المكن (مثل: صدر، كم، ضهر، بنطلون).
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                  <p className="font-black text-slate-900 dark:text-slate-100 mb-0.5">
                    2. تجميع قطع القص والمكِن بالفولدر (📁)
                  </p>
                  <p>
                    عند وجود قطعتين أو أكثر، اضغط على <strong>📁</strong>، ثم حدد القطع التي تُقص وتُجمّع معاً في المكن (مثل الصدر والكم)، واضغط <strong>📁</strong> مرة ثانية لاختيار اسم المجموعة (مثل: تيشرت).
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                  <p className="font-black text-slate-900 dark:text-slate-100 mb-0.5">
                    3. سحب المراحل للورقة المنقّطة
                  </p>
                  <p>
                    اسحب أي مرحلة من العمود الأيسر وأفلتها في أي مكان على الورقة، أو اضغط عليها للإضافة السريعة المتسلسلة. لاحظ أن مراحل الفرز والعد منفصلة بالكامل.
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                  <p className="font-black text-amber-900 dark:text-amber-300 mb-0.5">
                    4. وصل الأسهم وسهم الرجوع / التكرار
                  </p>
                  <p>
                    اسحب من النقطة الزرقاء يمين أي كارت إلى الكارت التالي. وإذا وصلت سهماً من مرحلة لاحقة إلى سابقة (مثل <strong>عد بعد الطباعة ← المطابع / التطريز</strong>)، يتحول تلقائياً لسهم تكرار مع خانة <strong>تكرار: [1] مرة</strong> (من 1 إلى 5).
                  </p>
                </div>

                <div className="p-2.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60">
                  <p className="font-black text-indigo-900 dark:text-indigo-300 mb-0.5">
                    5. القوالب الجاهزة ومعاينة الخطوات
                  </p>
                  <p>
                    يمكنك اختيار أحد القوالب الجاهزة بالأعلى بضغطة زر وتعديله، وتُعرض الترجمة الخطية المرقّمة فوراً في الشريط السفلي قبل الحفظ.
                  </p>
                </div>
              </div>
            </aside>
          )}
        </div>

        {/* 3) Bottom Live Compiled Preview Bar + Action Footer */}
        <div className="shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-3 sm:px-5 py-3 space-y-2.5">
          {/* شريط المعاينة الخطية المترجمة */}
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 px-3 py-2">
            {activeCompile && !activeCompile.error && activeCompile.steps.length > 0 ? (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <span className="text-[11px] font-black text-emerald-700 dark:text-emerald-400 shrink-0 me-1">
                  المعاينة ({activeCompile.steps.length} خطوة):
                </span>
                {activeCompile.steps.map((st, idx) => (
                  <React.Fragment key={`${st.step_index}-${st.source_node_id}`}>
                    <span
                      className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-bold tabular-nums ${
                        st.cycle_number > 1
                          ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      <span className="font-black text-indigo-600 dark:text-indigo-400">
                        {st.step_index}.
                      </span>
                      <span>{st.label}</span>
                    </span>
                    {idx < activeCompile.steps.length - 1 && (
                      <ArrowLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs font-bold text-amber-700 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {activeCompile?.error ||
                    'أضف قطعة ومراحل داخل الورقة المنقّطة لمعاينة التسلسل المرقّم قبل الحفظ.'}
                </span>
              </div>
            )}
          </div>

          {saveError && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          {/* أزرار الحفظ والإلغاء + ملخص العدد */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 tabular-nums">
              <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                القطع: {pieces.length}
              </span>
              <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                المجموعات: {groups.filter((g) => pieces.some((p) => p.group_id === g.id)).length}
              </span>
              {allErrors.length > 0 && pieces.length > 0 && (
                <span className="text-[11px] text-amber-700 dark:text-amber-300">
                  • {allErrors[0]}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-5 py-2.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
              >
                {readOnly ? 'إغلاق' : 'إلغاء'}
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || loading || allErrors.length > 0}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-extrabold shadow-sm transition cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>
                    {saving
                      ? 'جارٍ الحفظ والترجمة...'
                      : modelId
                      ? 'حفظ خط سير الموديل'
                      : 'اعتماد خط السير للموديل الجديد'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* نافذة منبثقة لتسمية المجموعة عند الضغط الثاني على الفولدر 📁 أو تعديل اسم المجموعة */}
        {showGroupNameModal && (
          <div className="fixed inset-0 z-[60] bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-5 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Folder className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>{editingGroupId ? 'تعديل اسم المجموعة' : 'تسمية مجموعة القطع'}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGroupNameModal(false)}
                  className="p-1 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                    اختيارات جاهزة سريعة:
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {GARMENT_GROUP_PRESETS.map((preset) => {
                      const active = groupNameInput.trim() === preset.label;
                      return (
                        <button
                          key={preset.garment_type}
                          type="button"
                          onClick={() => {
                            setGroupNameInput(preset.label);
                            setGroupGarmentType(preset.garment_type);
                          }}
                          className={`px-3 py-2 rounded-xl border text-xs font-extrabold transition cursor-pointer ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                              : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:border-indigo-400'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    أو اكتب اسماً مخصصاً للمجموعة:
                  </label>
                  <input
                    type="text"
                    maxLength={100}
                    value={groupNameInput}
                    onChange={(e) => {
                      setGroupNameInput(e.target.value);
                      const matched = GARMENT_GROUP_PRESETS.find((p) => p.label === e.target.value.trim());
                      setGroupGarmentType(matched ? matched.garment_type : 'custom');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleConfirmGroupModal();
                      }
                    }}
                    placeholder="مثال: تيشرت، سويتشرت، بنطلون..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 text-sm font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  disabled={!groupNameInput.trim()}
                  onClick={handleConfirmGroupModal}
                  className="flex-1 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-extrabold transition cursor-pointer"
                >
                  {editingGroupId ? 'حفظ الاسم' : 'تأكيد تجميع القطع'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowGroupNameModal(false)}
                  className="px-4 py-2.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        )}

        {/* نافذة التحويل الآمن من النظام التقليدي (Legacy) إلى خط السير الديناميكي */}
        {conversionPreview && (
          <div className="fixed inset-0 z-[70] bg-slate-900/65 dark:bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
            <div
              dir="rtl"
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150 my-auto"
            >
              {/* رأس التحذير + ملخص الخامات والمراحل المسجلة */}
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                      تحويل آمن من النظام التقليدي إلى خط السير الديناميكي
                    </h3>
                    <p className="text-xs font-bold text-amber-800 dark:text-amber-300 mt-1 leading-relaxed">
                      تنبيه: هذا الموديل ({toLatinDigits(conversionPreview.model_code)}) يعمل بالنظام القديم وله خامات/مراحل مسجلة:{' '}
                      <span className="font-black">
                        {toLatinDigits(conversionPreview.consumed_summary.fabric_kg_used)} كجم قماش
                      </span>{' '}
                      •{' '}
                      <span className="font-black">
                        {toLatinDigits(conversionPreview.consumed_summary.issued_accessories_count)} إكسسوار مصروف
                      </span>{' '}
                      •{' '}
                      <span className="font-black">
                        {toLatinDigits(conversionPreview.consumed_summary.spreads_count)} فرشة قص
                      </span>{' '}
                      • أعلى مرحلة:{' '}
                      <span className="underline">{conversionPreview.highest_reached_stage_label}</span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={converting}
                  onClick={() => {
                    setConversionPreview(null);
                    setConversionPendingPayload(null);
                    setConversionError(null);
                  }}
                  className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* الخيار الأول: البدء من الصفر واسترداد الخامات للمخازن */}
              <button
                type="button"
                disabled={converting}
                onClick={() => {
                  setConversionMode('reset_and_refund');
                  setConversionError(null);
                }}
                className={`w-full text-right p-4 rounded-2xl border-2 transition cursor-pointer ${
                  conversionMode === 'reset_and_refund'
                    ? 'border-rose-600 bg-rose-50/70 dark:bg-rose-950/35'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:border-rose-300 dark:hover:border-rose-700'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <span>1. البدء من الصفر واسترداد الخامات للمخازن</span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      يتم إرجاع كل القماش والإكسسوارات المصروفة إلى أرصدة المخازن ذرياً مع تسجيل حركات الاسترداد، ومسح سجلات القص والفرز والورش السابقة، والبدء بجميع القطع في خط السير الجديد من مرحلة التصميم.
                    </p>
                  </div>
                  <span
                    className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 mt-0.5 ${
                      conversionMode === 'reset_and_refund'
                        ? 'border-rose-600 bg-rose-600 text-white'
                        : 'border-slate-400 dark:border-slate-500'
                    }`}
                  >
                    {conversionMode === 'reset_and_refund' && <Check className="w-3 h-3" />}
                  </span>
                </div>
              </button>

              {/* الخيار الثاني: الإبقاء على الخامات وتحديد المرحلة الحالية لكل قطعة */}
              <div
                className={`rounded-2xl border-2 transition ${
                  conversionMode === 'preserve_and_place'
                    ? 'border-indigo-600 bg-indigo-50/60 dark:bg-indigo-950/30'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:border-indigo-300 dark:hover:border-indigo-700'
                }`}
              >
                <button
                  type="button"
                  disabled={converting}
                  onClick={() => {
                    setConversionMode('preserve_and_place');
                    setConversionError(null);
                  }}
                  className="w-full text-right p-4 cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-sm font-black text-slate-900 dark:text-slate-100">
                        2. الإبقاء على الخامات وتحديد المرحلة الحالية لكل قطعة
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                        تبقى الخامات والإكسسوارات المصروفة كما هي بدون استرداد، وتحدد المرحلة الحالية لكل قطعة جديدة بشرط ألا تتجاوز أعلى مرحلة وصل إليها الموديل ({conversionPreview.highest_reached_stage_label}).
                      </p>
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 mt-0.5 ${
                        conversionMode === 'preserve_and_place'
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-400 dark:border-slate-500'
                      }`}
                    >
                      {conversionMode === 'preserve_and_place' && <Check className="w-3 h-3" />}
                    </span>
                  </div>
                </button>

                {conversionMode === 'preserve_and_place' && (
                  <div className="px-4 pb-4 pt-1 space-y-2.5 border-t border-indigo-200/70 dark:border-indigo-800/50">
                    <div className="flex items-center justify-between text-[11px] font-bold text-indigo-800 dark:text-indigo-300 pt-2">
                      <span>اختر المرحلة الحالية لكل قطعة:</span>
                      <span className="px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800">
                        الحد الأقصى: {conversionPreview.highest_reached_stage_label}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {conversionPreview.pieces.map((p) => {
                        const selectedVal = piecePlacements[p.piece_index] ?? p.default_step_index;
                        return (
                          <div
                            key={`${p.piece_index}-${p.piece_name}`}
                            className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                                {p.piece_name}
                              </span>
                              {p.group_name && (
                                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold">
                                  {p.group_name}
                                </span>
                              )}
                            </div>

                            {p.allowed_steps.length > 0 ? (
                              <select
                                value={selectedVal}
                                disabled={converting}
                                onChange={(e) =>
                                  setPiecePlacements((prev) => ({
                                    ...prev,
                                    [p.piece_index]: Number(e.target.value),
                                  }))
                                }
                                className="min-w-[210px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                              >
                                {p.allowed_steps.map((st) => (
                                  <option key={st.step_index} value={st.step_index}>
                                    {toLatinDigits(st.step_index)}. {st.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                                لا توجد خطوات مسموحة حتى {conversionPreview.highest_reached_stage_label}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {conversionError && (
                <div
                  role="alert"
                  className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{conversionError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={converting}
                  onClick={() => {
                    setConversionPreview(null);
                    setConversionPendingPayload(null);
                    setConversionError(null);
                  }}
                  className="px-5 py-2.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={converting || !conversionMode}
                  onClick={handleConfirmConversion}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-extrabold shadow-sm transition cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>{converting ? 'جارٍ التنفيذ...' : 'تأكيد التحويل والحفظ'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
