import React from 'react';
import {
  ArrowUpLeft,
  Building2,
  CheckCircle2,
  Clock,
  GitBranch,
  Hourglass,
  Layers,
  RefreshCw,
  X
} from 'lucide-react';
import {
  DesignModel,
  ModelRoutingLivePiece,
  ModelRoutingLiveTracker
} from '../types';
import {
  getPartStageNavigationTarget,
  type NavigablePartStage,
  type StageNavigateFn
} from '../utils/stageNavigation';

const STATUS_BADGE_STYLES: Record<ModelRoutingLivePiece['status'], string> = {
  completed:
    'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
  in_progress:
    'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
  ready:
    'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
};

const PROGRESS_BAR_STYLES: Record<ModelRoutingLivePiece['status'], string> = {
  completed: 'bg-emerald-500',
  in_progress: 'bg-amber-500',
  ready: 'bg-indigo-600'
};

const toPartStageKey = (stageKey: string): NavigablePartStage | null => {
  if (stageKey === 'dozens') return 'dest';
  const valid: NavigablePartStage[] = [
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
    'dest',
    'completed'
  ];
  return valid.includes(stageKey as NavigablePartStage)
    ? (stageKey as NavigablePartStage)
    : null;
};

const fmtNum = (val: unknown): string => {
  const n = Number(val || 0);
  return Math.round(Number.isFinite(n) ? n : 0).toLocaleString('en-US');
};

const PieceProgressRow: React.FC<{
  piece: ModelRoutingLivePiece;
  modelId?: string;
  onNavigateToStage?: StageNavigateFn;
  canAccessStage?: (permissionSection: string) => boolean;
  onBeforeNavigate?: () => void;
}> = ({ piece, modelId, onNavigateToStage, canAccessStage, onBeforeNavigate }) => {
  const pct = Math.max(0, Math.min(100, Number(piece.progress_pct || 0)));
  const completedSteps =
    typeof piece.completed_steps === 'number'
      ? piece.completed_steps
      : piece.is_completed
      ? piece.total_steps
      : Math.max(0, piece.current_step_index - 1);

  const mappedStage = toPartStageKey(piece.current_stage_key);
  const navTarget = mappedStage ? getPartStageNavigationTarget(mappedStage) : null;
  const canJump =
    Boolean(onNavigateToStage && navTarget && modelId) &&
    (!canAccessStage || canAccessStage(navTarget!.permissionSection));

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/95 p-3 space-y-2.5 shadow-2xs">
      {/* Row 1: Piece name, current stage/step, cycle, status */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="text-xs font-black text-slate-900 dark:text-slate-100">
            {piece.piece_name}
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-bold border border-slate-200 dark:border-slate-700">
            {piece.current_step_label || piece.current_stage_label}
          </span>
          {Number(piece.cycle_number || 1) > 1 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-black">
              <RefreshCw className="w-2.5 h-2.5" />
              <span>دورة {fmtNum(piece.cycle_number)}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border ${STATUS_BADGE_STYLES[piece.status]}`}
          >
            {piece.status === 'completed' ? (
              <CheckCircle2 className="w-3 h-3" />
            ) : (
              <Clock className="w-3 h-3" />
            )}
            <span>{piece.status_label}</span>
          </span>
          {canJump && navTarget && (
            <button
              type="button"
              onClick={() => {
                onBeforeNavigate?.();
                onNavigateToStage?.(
                  navTarget.tab,
                  navTarget.subTab,
                  navTarget.passModelId ? modelId : undefined
                );
              }}
              className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white dark:hover:bg-indigo-600 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[10px] font-bold transition cursor-pointer"
              title={`الانتقال إلى ${navTarget.sectionLabel}`}
            >
              <span>{navTarget.sectionLabel}</span>
              <ArrowUpLeft className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Active workshop / cycle badge if currently in printing or sewing */}
      {piece.active_workshop && (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200/80 dark:border-teal-800/60 text-[11px] font-bold text-teal-800 dark:text-teal-200">
          <Building2 className="w-3.5 h-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
          <span>
            {piece.current_stage_key === 'printing' ? 'المطبعة / الورشة النشطة:' : 'ورشة المكن النشطة:'}{' '}
            <strong className="font-black">{piece.active_workshop}</strong>
          </span>
          {piece.current_stage_key === 'printing' && (
            <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900 border border-teal-200 dark:border-teal-800 text-[10px] font-mono">
              دورة {fmtNum(piece.cycle_number || 1)}
            </span>
          )}
        </div>
      )}

      {/* Waiting for sibling convergence at Sewing */}
      {piece.waiting_for_siblings && (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-bold text-amber-900 dark:text-amber-200">
          <Hourglass className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            بانتظار التجميع في المكن مع:{' '}
            <strong className="font-black">
              {(piece.waiting_sibling_names || []).join('، ') || 'باقي قطع المجموعة'}
            </strong>
          </span>
        </div>
      )}

      {/* Progress Bar & Completed Steps */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold text-slate-500 dark:text-slate-400">
          <span>
            أُنجز{' '}
            <strong className="font-mono text-slate-800 dark:text-slate-200">
              {fmtNum(completedSteps)}/{fmtNum(piece.total_steps)}
            </strong>{' '}
            • الحالية:{' '}
            <strong className="font-mono text-slate-800 dark:text-slate-200">
              {fmtNum(piece.current_step_index)}/{fmtNum(piece.total_steps)}
            </strong>
            {piece.expected_quantity > 0 && (
              <>
                {' • '}الكمية:{' '}
                <strong className="font-mono text-slate-800 dark:text-slate-200">
                  {fmtNum(piece.expected_quantity)}
                </strong>
              </>
            )}
          </span>
          <span className="font-mono font-black text-slate-700 dark:text-slate-300">
            {fmtNum(pct)}%
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${PROGRESS_BAR_STYLES[piece.status]}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      {/* Compact step-by-step path pills */}
      {Array.isArray(piece.steps) && piece.steps.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          {piece.steps.map((st) => (
            <span
              key={st.step_index}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${
                st.status === 'completed'
                  ? 'bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                  : st.status === 'current'
                  ? 'bg-indigo-600 text-white border-indigo-600 font-black shadow-2xs'
                  : 'bg-slate-50 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
              }`}
            >
              <span className="font-mono text-[9px] opacity-80">{fmtNum(st.step_index)}</span>
              <span>{st.label}</span>
              {st.status === 'completed' && <span>✓</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const ModelRoutingLiveTrackerPanel: React.FC<{
  model: DesignModel;
  className?: string;
  onNavigateToStage?: StageNavigateFn;
  canAccessStage?: (permissionSection: string) => boolean;
  onBeforeNavigate?: () => void;
}> = ({ model, className = '', onNavigateToStage, canAccessStage, onBeforeNavigate }) => {
  const tracker: ModelRoutingLiveTracker | undefined = model.routing_live_tracker;
  if (model.routing_mode !== 'custom' || !tracker || tracker.total_pieces === 0) {
    return null;
  }

  return (
    <section
      className={`bg-white dark:bg-slate-900 rounded-2xl border border-indigo-200/80 dark:border-indigo-800/60 p-4 shadow-sm space-y-3.5 ${className}`}
      dir="rtl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <GitBranch className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
              موقف المجموعات والقطع الفرعية (خط السير الديناميكي)
            </h3>
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              تتبع حيّ لكل جروب وكل قطعة فرعية وموقعها الدقيق، الورشة النشطة، وحالة التجميع للمكن
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black font-mono">
            مكتمل {fmtNum(tracker.completed_pieces)} / {fmtNum(tracker.total_pieces)}
          </span>
          <span className="px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-mono font-black">
            {fmtNum(tracker.overall_progress_pct)}%
          </span>
        </div>
      </div>

      {/* Garment Groups with all sub-pieces */}
      {tracker.groups.length > 0 && (
        <div className="space-y-3">
          {tracker.groups.map((grp) => (
            <div
              key={grp.group_id}
              className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                    {grp.group_name}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-600 dark:text-slate-300 font-mono">
                    {fmtNum(grp.pieces.length)} {grp.pieces.length === 1 ? 'قطعة' : 'قطع فرعية'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {grp.active_sewing_workshop && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800 text-[10px] font-black">
                      <Building2 className="w-3 h-3" />
                      <span>ورشة المكن: {grp.active_sewing_workshop}</span>
                    </span>
                  )}
                  {grp.is_completed ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 text-[10px] font-black">
                      ✅ المجموعة مكتملة
                    </span>
                  ) : grp.is_converged_for_sewing ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 text-[10px] font-black">
                      ✅ متجمّعة وجاهزة للمكن
                    </span>
                  ) : grp.is_waiting_for_convergence ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-black">
                      <Hourglass className="w-3 h-3" />
                      <span>
                        بانتظار التجميع ({fmtNum(grp.ready_for_sewing_count || 0)}/{fmtNum(grp.pieces.length)})
                      </span>
                    </span>
                  ) : null}
                  <span className="text-[11px] font-mono font-black text-indigo-700 dark:text-indigo-300">
                    {fmtNum(grp.progress_pct)}%
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {grp.pieces.map((pc) => (
                  <PieceProgressRow
                    key={pc.piece_id}
                    piece={pc}
                    modelId={model.id}
                    onNavigateToStage={onNavigateToStage}
                    canAccessStage={canAccessStage}
                    onBeforeNavigate={onBeforeNavigate}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Standalone Pieces */}
      {tracker.standalone_pieces.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-black text-slate-600 dark:text-slate-300">
            قطع منفردة (بدون مجموعة):
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {tracker.standalone_pieces.map((pc) => (
              <PieceProgressRow
                key={pc.piece_id}
                piece={pc}
                modelId={model.id}
                onNavigateToStage={onNavigateToStage}
                canAccessStage={canAccessStage}
                onBeforeNavigate={onBeforeNavigate}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

export const ModelRoutingCardGroupsBreakdown: React.FC<{
  model: DesignModel;
}> = ({ model }) => {
  const tracker = model.routing_live_tracker;
  if (model.routing_mode !== 'custom' || !tracker || tracker.total_pieces === 0) {
    return null;
  }

  return (
    <div className="rounded-xl bg-indigo-50/55 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-800/50 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10px] font-black text-indigo-800 dark:text-indigo-300">
          <GitBranch className="w-3.5 h-3.5 shrink-0" />
          <span>خط السير ({fmtNum(tracker.total_pieces)} قطعة)</span>
        </span>
        <span className="px-1.5 py-0.5 rounded-md bg-white/90 dark:bg-slate-900 border border-indigo-200/80 dark:border-indigo-800/60 text-[10px] font-mono font-black text-indigo-700 dark:text-indigo-300">
          {fmtNum(tracker.overall_progress_pct)}%
        </span>
      </div>

      {/* Groups -> Sub-Pieces */}
      {tracker.groups.map((grp) => (
        <div
          key={grp.group_id}
          className="rounded-lg bg-white/85 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-700/80 p-2 space-y-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
            <span className="font-black text-slate-800 dark:text-slate-100 flex items-center gap-1">
              <Layers className="w-3 h-3 text-indigo-500 shrink-0" />
              <span>{grp.group_name}</span>
            </span>
            {grp.is_converged_for_sewing ? (
              <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold">
                جاهز للمكن ✓
              </span>
            ) : grp.is_waiting_for_convergence ? (
              <span className="px-1.5 py-0.2 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold">
                بانتظار التجميع ({fmtNum(grp.ready_for_sewing_count || 0)}/{fmtNum(grp.pieces.length)})
              </span>
            ) : null}
          </div>

          <div className="space-y-1">
            {grp.pieces.map((pc) => (
              <div
                key={pc.piece_id}
                className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] px-2 py-1 rounded-md bg-slate-50 dark:bg-slate-800/80 border border-slate-100 dark:border-slate-700/60"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-black text-slate-900 dark:text-slate-100 truncate">
                    {pc.piece_name}
                  </span>
                  {pc.active_workshop && (
                    <span className="text-[9px] text-teal-700 dark:text-teal-300 font-bold truncate max-w-[110px]">
                      ({pc.active_workshop})
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${STATUS_BADGE_STYLES[pc.status]}`}
                  >
                    {pc.current_stage_label}
                    {pc.cycle_number > 1 ? ` د${fmtNum(pc.cycle_number)}` : ''}
                  </span>
                  {pc.waiting_for_siblings && (
                    <span
                      title={`بانتظار: ${(pc.waiting_sibling_names || []).join('، ')}`}
                      className="text-amber-600 dark:text-amber-400"
                    >
                      ⏳
                    </span>
                  )}
                  <span className="font-mono text-[9px] font-bold text-slate-500 dark:text-slate-400">
                    {fmtNum(pc.current_step_index)}/{fmtNum(pc.total_steps)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}

      {/* Standalone pieces */}
      {tracker.standalone_pieces.length > 0 && (
        <div className="space-y-1">
          {tracker.standalone_pieces.map((pc) => (
            <div
              key={pc.piece_id}
              className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] px-2 py-1 rounded-lg bg-white/85 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-700/80"
            >
              <span className="font-black text-slate-900 dark:text-slate-100 truncate">
                {pc.piece_name}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <span
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${STATUS_BADGE_STYLES[pc.status]}`}
                >
                  {pc.current_stage_label}
                  {pc.cycle_number > 1 ? ` د${fmtNum(pc.cycle_number)}` : ''}
                </span>
                <span className="font-mono text-[9px] font-bold text-slate-500 dark:text-slate-400">
                  {fmtNum(pc.current_step_index)}/{fmtNum(pc.total_steps)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const ModelRoutingCompactCardStrip: React.FC<{
  model: DesignModel;
  onOpenDetails: (model: DesignModel) => void;
}> = ({ model, onOpenDetails }) => {
  const tracker = model.routing_live_tracker;
  if (model.routing_mode !== 'custom' || !tracker || tracker.total_pieces === 0) {
    return null;
  }

  return (
    <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-black text-indigo-800 dark:text-indigo-300">
          <GitBranch className="w-3.5 h-3.5 shrink-0" />
          <span>موقف خطوط القطع ({fmtNum(tracker.overall_progress_pct)}%)</span>
        </span>
        <button
          type="button"
          onClick={() => onOpenDetails(model)}
          className="px-2 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black transition cursor-pointer shrink-0"
        >
          تفاصيل كل قطعة
        </button>
      </div>
      <div className="flex flex-wrap gap-1">
        {tracker.pieces.slice(0, 4).map((pc) => (
          <span
            key={pc.piece_id}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${STATUS_BADGE_STYLES[pc.status]}`}
          >
            <span>{pc.piece_name}:</span>
            <span>{pc.current_stage_label}</span>
            {pc.cycle_number > 1 && <span className="font-black">🔄{fmtNum(pc.cycle_number)}</span>}
            <span className="font-mono opacity-80">
              ({fmtNum(pc.current_step_index)}/{fmtNum(pc.total_steps)})
            </span>
          </span>
        ))}
        {tracker.pieces.length > 4 && (
          <button
            type="button"
            onClick={() => onOpenDetails(model)}
            className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-[10px] font-black cursor-pointer"
          >
            +{fmtNum(tracker.pieces.length - 4)} أخرى
          </button>
        )}
      </div>
    </div>
  );
};

export const ModelRoutingTrackerModal: React.FC<{
  model: DesignModel | null;
  onClose: () => void;
}> = ({ model, onClose }) => {
  if (!model) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/65 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-slate-50 dark:bg-slate-950 rounded-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-150"
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 truncate">
              موديل {model.model_code} — تتبع خط السير الديناميكي
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold truncate">
              {model.model_type || 'ملابس جاهزة'} • {model.status}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 overflow-y-auto">
          <ModelRoutingLiveTrackerPanel model={model} />
        </div>
      </div>
    </div>
  );
};
