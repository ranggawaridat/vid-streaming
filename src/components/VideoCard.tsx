import {useState} from 'react';
import {Film, Play} from 'lucide-react';
import type {VideoItem} from '../types/vod';
import {formatDuration, formatRelativeDate} from '../utils/format';

interface VideoCardProps {
  video: VideoItem;
  progressSec?: number;
  onSelect: (video: VideoItem) => void;
  compact?: boolean;
}

export function VideoCard({video, progressSec = 0, onSelect, compact = false}: VideoCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const progressPct =
    video.durationSec > 0 ? Math.min(100, Math.round((progressSec / video.durationSec) * 100)) : 0;

  return (
    <button
      type="button"
      onClick={() => onSelect(video)}
      className={`group text-left w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 app-radius cursor-pointer ${
        compact ? 'flex gap-3.5 items-start' : 'flex flex-col gap-2.5'
      }`}
    >
      <div
        className={`relative overflow-hidden border transition-colors shrink-0 app-surface app-radius ${
          compact ? 'w-36 aspect-video' : 'w-full aspect-video'
        }`}
      >
        {!imgFailed && video.thumbnailUrl ? (
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.02]"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center app-surface">
            <Film className="w-6 h-6" style={{color: 'var(--app-muted)'}} />
          </div>
        )}

        <div className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/30 transition-colors">
          <span className="w-10 h-10 rounded-full app-accent-btn flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity shadow-lg">
            <Play className="w-4 h-4 fill-current ml-0.5" />
          </span>
        </div>

        {video.durationSec > 0 && (
          <span className="absolute bottom-2 right-2 font-mono tabular-nums text-[11px] text-zinc-100 bg-black/80 px-1.5 py-0.5 rounded">
            {formatDuration(video.durationSec)}
          </span>
        )}

        {progressPct > 2 && (
          <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-zinc-800/80">
            <div className="h-full" style={{width: `${progressPct}%`, backgroundColor: 'var(--app-accent)'}} />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-0.5 min-w-0 flex-1">
        <h3
          className={`font-medium transition-opacity group-hover:opacity-85 leading-snug line-clamp-2 ${
            compact ? 'text-sm' : 'text-[15px]'
          }`}
          style={{color: 'var(--app-text)'}}
        >
          {video.title}
        </h3>
        <div className="flex items-center gap-1.5 text-xs" style={{color: 'var(--app-muted)'}}>
          <span>{formatRelativeDate(video.createdAt)}</span>
          {video.sizeLabel && video.sizeLabel !== '—' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{video.sizeLabel}</span>
            </>
          )}
        </div>
      </div>
    </button>
  );
}
