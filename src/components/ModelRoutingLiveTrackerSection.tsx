import React from 'react';
import { CheckCircle2, Clock, GitBranch, Layers, RefreshCw, X } from 'lucide-react';
import {
  DesignModel,
  ModelRoutingLivePiece,
  ModelRoutingLiveTracker
} from '../types';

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

const PieceProgressRow: React.FC<{ piece: ModelRoutingLivePiece }> = ({ piece }) => {
  const pct = Math.max(0, Math.min(100, Number(piece.progress_pct || 0)));
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/90 p-3 space-y-2 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="text-xs font-black text-slate-900 dark:text-slate-100">
            {piece.piece_name}
          </span>
          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-bold border border-slate-200 dark:border-slate-700">
            {piece.current_stage_label}
          </span>
          {Number(piece.cycle_number || 1) > 1 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-black">
              <RefreshCw className="w-2.5 h-2.5" />
              <span>🔄 دورة {piece.cycle_number}</span>
            </span>
          )}
        </div>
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
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 dark:text-slate-400">
          <span>
            خطوة <strong className="font-mono text-slate-800 dark:text-slate-200">{piece.current_step_index}</strong> من{' '}
            <strong className="font-mono text-slate-800 dark:text-slate-200">{piece.total_steps}</strong>
          </span>
          <span className="font-mono font-black text-slate-700 dark:text-slate-300">{pct}%</span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${PROGRESS_BAR_STYLES[piece.status]}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </div>
  );
};

export const ModelRoutingLiveTrackerPanel: React.FC<{
  model: DesignModel;
  className?: string;
}> = ({ model, className = '' }) => {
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
              🔀 موقف كل قطعة / خط سير الموديل حالياً
            </h3>
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              تتبع حيّ لكل مجموعة وكل قطعة فرعية وموقعها الدقيق ونسبة التقدم
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black">
            مكتمل {tracker.completed_pieces} / {tracker.total_pieces}
          </span>
          <span className="px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-mono font-black">
            {tracker.overall_progress_pct}%
          </span>
        </div>
      </div>

      {/* Groups */}
      {tracker.groups.length > 0 && (
        <div className="space-y-3">
          {tracker.groups.map((grp) => (
            <div
              key={grp.group_id}
              className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                    مجموعة: {grp.group_name}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                    {grp.pieces.length} قطع فرعية
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {grp.is_converged_for_sewing && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 text-[10px] font-black">
                      ✅ جاهزة ومجمّعة للمكن
                    </span>
                  )}
                  <span className="text-[11px] font-mono font-black text-indigo-700 dark:text-indigo-300">
                    {grp.progress_pct}%
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {grp.pieces.map((pc) => (
                  <PieceProgressRow key={pc.piece_id} piece={pc} />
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
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {tracker.standalone_pieces.map((pc) => (
              <PieceProgressRow key={pc.piece_id} piece={pc} />
            ))}
          </div>
        </div>
      )}
    </section>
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
          <span>موقف خطوط القطع ({tracker.overall_progress_pct}%)</span>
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
            {pc.cycle_number > 1 && <span className="font-black">🔄{pc.cycle_number}</span>}
            <span className="font-mono opacity-80">
              ({pc.current_step_index}/{pc.total_steps})
            </span>
          </span>
        ))}
        {tracker.pieces.length > 4 && (
          <button
            type="button"
            onClick={() => onOpenDetails(model)}
            className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-[10px] font-black cursor-pointer"
          >
            +{tracker.pieces.length - 4} أخرى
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
