import {useCallback, useEffect, useRef, useState} from 'react';
import axios from 'axios';
import {ArrowLeft, Bookmark, BookmarkCheck} from 'lucide-react';
import type {VideoItem} from '../types/vod';
import {formatRelativeDate, formatViews} from '../utils/format';
import {getLocalVideoBlob} from '../utils/localVideoStore';
import {HLSPlayer} from './HLSPlayer';
import {VideoCard} from './VideoCard';

interface WatchViewProps {
  video: VideoItem;
  upNext: VideoItem[];
  isBookmarked: boolean;
  initialTimeSec: number;
  watchProgress: Record<string, number>;
  onBack: () => void;
  onSelectVideo: (video: VideoItem) => void;
  onToggleBookmark: (videoId: string) => void;
  onProgressUpdate: (videoId: string, timeSec: number) => void;
}

export function WatchView({
  video,
  upNext,
  isBookmarked,
  initialTimeSec,
  watchProgress,
  onBack,
  onSelectVideo,
  onToggleBookmark,
  onProgressUpdate,
}: WatchViewProps) {
  const [resolvedSrc, setResolvedSrc] = useState(video.hlsUrl || video.fallbackUrl || '');
  const [blobMissing, setBlobMissing] = useState(false);
  const blobUrlRef = useRef<string | null>(null);

  const countedViewIdRef = useRef<string | null>(null);

  // Count one view when opening a published video
  useEffect(() => {
    if (video.status === 'ready' && countedViewIdRef.current !== video.id) {
      countedViewIdRef.current = video.id;
      axios.post(`/api/videos/${encodeURIComponent(video.id)}/view`).catch(() => {
        // Ignore analytics errors silently
      });
    }
  }, [video.id, video.status]);

  const loadLocalBlob = useCallback(async () => {
    if (video.localBlobId) {
      const blob = await getLocalVideoBlob(video.localBlobId);
      if (blob) {
        if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = URL.createObjectURL(blob);
        setResolvedSrc(blobUrlRef.current);
        setBlobMissing(false);
        return;
      }
    }
    if (video.fallbackUrl) {
      setResolvedSrc(video.fallbackUrl);
      setBlobMissing(false);
    } else {
      setResolvedSrc('');
      setBlobMissing(true);
    }
  }, [video.localBlobId, video.fallbackUrl]);

  useEffect(() => {
    let cancelled = false;
    setBlobMissing(false);

    const fallback = async () => {
      if (!cancelled) await loadLocalBlob();
    };

    if (video.hlsUrl) {
      fetch(video.hlsUrl, {cache: 'no-store'})
        .then((res) => {
          if (!cancelled && res.ok) setResolvedSrc(video.hlsUrl);
          else fallback();
        })
        .catch(fallback);
    } else {
      fallback();
    }

    return () => {
      cancelled = true;
    };
  }, [video.id, video.hlsUrl, loadLocalBlob]);

  useEffect(() => {
    return () => {
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    };
  }, []);

  const handleProgress = useCallback(
    (timeSec: number) => {
      if (timeSec > 2) {
        onProgressUpdate(video.id, timeSec);
      }
    },
    [onProgressUpdate, video.id]
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 pb-24 md:pb-12 space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 min-h-[40px] -ml-2 px-3 app-radius text-sm transition-opacity hover:opacity-80 cursor-pointer"
        style={{color: 'var(--app-muted)'}}
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Kembali</span>
      </button>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-8 space-y-4">
          {blobMissing ? (
            <div className="aspect-video w-full app-radius border app-surface flex items-center justify-center p-6 text-center">
              <p className="text-sm" style={{color: 'var(--app-muted)'}}>
                Berkas video tidak tersedia di browser ini.
              </p>
            </div>
          ) : (
            <HLSPlayer
              src={resolvedSrc}
              poster={video.thumbnailUrl}
              title={video.title}
              initialTimeSec={initialTimeSec}
              onProgress={handleProgress}
              onFatalError={loadLocalBlob}
            />
          )}

          <div className="flex items-start justify-between gap-4 pt-1">
            <div className="space-y-1 min-w-0">
              <h1
                className="text-xl sm:text-2xl font-semibold tracking-tight leading-snug"
                style={{color: 'var(--app-text)'}}
              >
                {video.title}
              </h1>
              <div className="flex items-center gap-2 text-xs" style={{color: 'var(--app-muted)'}}>
                <span>{formatRelativeDate(video.createdAt)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatViews(video.views || 0)}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onToggleBookmark(video.id)}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 app-radius text-xs font-medium border transition-opacity hover:opacity-90 shrink-0 cursor-pointer"
              style={
                isBookmarked
                  ? {
                      backgroundColor: 'var(--app-accent)',
                      color: 'var(--app-accent-fg)',
                      borderColor: 'var(--app-accent)',
                    }
                  : {
                      backgroundColor: 'var(--app-surface)',
                      color: 'var(--app-text)',
                      borderColor: 'var(--app-border)',
                    }
              }
            >
              {isBookmarked ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
              <span>{isBookmarked ? 'Tersimpan' : 'Simpan'}</span>
            </button>
          </div>
        </div>

        {upNext.length > 0 && (
          <aside className="lg:col-span-4 space-y-3">
            <h2 className="text-sm font-medium" style={{color: 'var(--app-muted)'}}>
              Video Lainnya
            </h2>
            <div className="flex flex-col gap-3.5">
              {upNext.map((item) => (
                <VideoCard
                  key={item.id}
                  video={item}
                  compact
                  progressSec={watchProgress[item.id] || 0}
                  onSelect={onSelectVideo}
                />
              ))}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
