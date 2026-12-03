import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { formatDurationMMSS, resolveChatMediaUrl } from '../utils/chatMedia';

interface VoiceMessagePlayerProps {
  src: string;
  durationSeconds?: number | null;
  isMine?: boolean;
}

const PLAYBACK_RATES = [1, 1.5, 2] as const;

export const VoiceMessagePlayer: React.FC<VoiceMessagePlayerProps> = ({
  src,
  durationSeconds,
  isMine = false
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(Math.max(1, Number(durationSeconds || 0)));
  const [rateIndex, setRateIndex] = useState(0);

  const resolvedUrl = resolveChatMediaUrl(src);
  const needsAuthBlob =
    resolvedUrl.includes('/api/chat/local-media/') ||
    resolvedUrl.includes('/api/tasks/local-media/');
  const [effectiveAudioUrl, setEffectiveAudioUrl] = useState<string>(() =>
    needsAuthBlob ? '' : resolvedUrl
  );
  const rate = PLAYBACK_RATES[rateIndex];

  // في بيئة التخزين المحلي (/api/chat/local-media/ أو /api/tasks/local-media/) نجلب الريكورد بترويسة المصادقة كـ Blob URL،
  // بينما روابط Cloudflare R2 (https://...) تعمل مباشرة بدون أي تغيير.
  useEffect(() => {
    if (!resolvedUrl) {
      setEffectiveAudioUrl('');
      return;
    }
    if (!needsAuthBlob) {
      setEffectiveAudioUrl(resolvedUrl);
      return;
    }
    let cancelled = false;
    let blobUrl = '';
    const token =
      typeof window !== 'undefined' ? localStorage.getItem('factory_erp_auth_token') || '' : '';
    fetch(resolvedUrl, {
      headers: token ? { Authorization: `Bearer ${token}`, 'X-Auth-Token': token } : {}
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        blobUrl = URL.createObjectURL(blob);
        setEffectiveAudioUrl(blobUrl);
      })
      .catch(() => {
        if (!cancelled) setEffectiveAudioUrl('');
      });
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [resolvedUrl]);

  useEffect(() => {
    if (durationSeconds && durationSeconds > 0) {
      setDuration(durationSeconds);
    }
  }, [durationSeconds]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = rate;
  }, [rate]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime || 0);
    };
    const onEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };
    const onPause = () => setIsPlaying(false);
    const onPlay = () => setIsPlaying(true);

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('play', onPlay);
    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('play', onPlay);
    };
  }, [effectiveAudioUrl]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
    } else {
      audio.playbackRate = rate;
      audio.play().catch(() => {
        setIsPlaying(false);
      });
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    const audio = audioRef.current;
    if (audio && Number.isFinite(next)) {
      audio.currentTime = next;
      setCurrentTime(next);
    }
  };

  const cycleRate = () => {
    setRateIndex((prev) => (prev + 1) % PLAYBACK_RATES.length);
  };

  const safeDuration = Math.max(1, duration || 1);
  const progressPct = Math.min(100, Math.max(0, (currentTime / safeDuration) * 100));

  return (
    <div className="flex items-center gap-2.5 min-w-[215px] sm:min-w-[245px] py-0.5" dir="ltr">
      <audio ref={audioRef} src={effectiveAudioUrl || undefined} preload="metadata" />

      <button
        type="button"
        onClick={togglePlay}
        aria-label={isPlaying ? 'إيقاف الريكورد' : 'تشغيل الريكورد'}
        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition cursor-pointer shadow-xs ${
          isMine
            ? 'bg-white text-indigo-600 hover:bg-indigo-50'
            : 'bg-indigo-600 text-white hover:bg-indigo-700'
        }`}
      >
        {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ms-0.5" />}
      </button>

      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <div className="relative h-4 flex items-center">
          <div
            className={`w-full h-1.5 rounded-full overflow-hidden ${
              isMine ? 'bg-white/30' : 'bg-slate-200 dark:bg-slate-700'
            }`}
          >
            <div
              className={`h-full rounded-full transition-[width] duration-75 ${
                isMine ? 'bg-white' : 'bg-indigo-600 dark:bg-indigo-400'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={safeDuration}
            step={0.1}
            value={Math.min(currentTime, safeDuration)}
            onChange={handleSeek}
            aria-label="تقدم التسجيل الصوتي"
            className="absolute inset-0 w-full opacity-0 cursor-pointer"
          />
        </div>

        <div
          className={`flex items-center justify-between text-[10px] font-bold tabular-nums ${
            isMine ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <span>{formatDurationMMSS(currentTime)}</span>
          <span>{formatDurationMMSS(duration)}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={cycleRate}
        title="تغيير سرعة التشغيل"
        className={`px-2 py-1 rounded-lg text-[10px] font-black tabular-nums shrink-0 transition cursor-pointer ${
          isMine
            ? 'bg-white/20 hover:bg-white/30 text-white'
            : 'bg-slate-100 dark:bg-slate-900/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-slate-700'
        }`}
      >
        {rate}x
      </button>
    </div>
  );
};
