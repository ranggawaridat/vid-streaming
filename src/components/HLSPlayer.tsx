import {useCallback, useEffect, useRef, useState} from 'react';
import Hls from 'hls.js';
import {
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  Settings,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {formatDuration} from '../utils/format';

export interface PlayerQualityLevel {
  index: number;
  label: string;
  bitrate: number;
}

interface HLSPlayerProps {
  src: string;
  poster?: string;
  title: string;
  initialTimeSec?: number;
  onProgress?: (timeSec: number, durationSec: number) => void;
  onStreamInfo?: (info: {activeQuality: string; engine: string}) => void;
  onFatalError?: () => void;
  theaterMode?: boolean;
  onToggleTheater?: () => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

export function HLSPlayer({
  src,
  poster,
  title,
  initialTimeSec = 0,
  onProgress,
  onStreamInfo,
  onFatalError,
  theaterMode = false,
  onToggleTheater,
}: HLSPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const didSeekInitialRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [levels, setLevels] = useState<PlayerQualityLevel[]>([]);
  const [selectedLevel, setSelectedLevel] = useState(-1); // -1 = Auto
  const [activeLevelLabel, setActiveLevelLabel] = useState('Auto');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);

  const isHlsSource = src.includes('.m3u8') || /\/hls(?:[/?#]|$)/i.test(src);

  const scheduleHideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setShowControls(true);
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setShowControls(false);
        setShowSettings(false);
      }
    }, 2800);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    didSeekInitialRef.current = false;
    setErrorMessage(null);
    setIsBuffering(true);
    setLevels([]);
    setSelectedLevel(-1);
    setActiveLevelLabel(isHlsSource ? 'Auto' : 'Sumber Asli');

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    if (isHlsSource && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        capLevelToPlayerSize: true,
      });
      hlsRef.current = hls;

      hls.loadSource(src);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        setIsBuffering(false);
        const mapped = data.levels
          .map((lvl, idx) => ({
            index: idx,
            label: lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)} kbps`,
            bitrate: lvl.bitrate,
          }))
          .sort((a, b) => b.bitrate - a.bitrate);
        setLevels(mapped);
        onStreamInfo?.({activeQuality: 'Auto', engine: 'hls.js (MSE)'});
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        const lvl = hls.levels[data.level];
        if (!lvl) return;
        const label = lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)} kbps`;
        setActiveLevelLabel(label);
        onStreamInfo?.({activeQuality: label, engine: 'hls.js (MSE)'});
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          setErrorMessage(
            'Stream HLS tidak dapat dijangkau. Periksa koneksi internet atau konfigurasi CORS pada MinIO/S3.'
          );
          setIsBuffering(false);
          onFatalError?.();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setErrorMessage('Terjadi kesalahan saat mendekode aliran video HLS.');
          setIsBuffering(false);
        }
      });
    } else if (isHlsSource && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;
      onStreamInfo?.({activeQuality: 'Adaptif', engine: 'Native HLS (Safari)'});
    } else {
      video.src = src;
      onStreamInfo?.({activeQuality: 'Langsung', engine: 'HTML5 Video'});
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, [src, isHlsSource, retrySeed, onStreamInfo, onFatalError]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {
        // Autoplay restriction or network failure
      });
    } else {
      video.pause();
    }
    scheduleHideControls();
  }, [scheduleHideControls]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
    scheduleHideControls();
  }, [scheduleHideControls]);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP rejection
    }
  }, []);

  const handleSeek = (value: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = value;
    setCurrentTime(value);
  };

  const handleVolumeChange = (val: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = val;
    video.muted = val === 0;
    setVolume(val);
    setIsMuted(val === 0);
  };

  const handleSpeedChange = (rate: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = rate;
    setPlaybackRate(rate);
    setShowSettings(false);
  };

  const handleQualityChange = (levelIndex: number) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
    setSelectedLevel(levelIndex);
    setShowSettings(false);
  };

  // Keyboard shortcuts when player is focused or mounted
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const video = videoRef.current;
      if (!video) return;
      if (e.code === 'Space' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'm') {
        toggleMute();
      } else if (e.key.toLowerCase() === 'f') {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'j' || e.key === 'ArrowLeft') {
        video.currentTime = Math.max(0, video.currentTime - 10);
        scheduleHideControls();
      } else if (e.key.toLowerCase() === 'l' || e.key === 'ArrowRight') {
        video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
        scheduleHideControls();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, toggleMute, toggleFullscreen, scheduleHideControls]);

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPct = duration > 0 ? (bufferedEnd / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      onMouseMove={scheduleHideControls}
      onMouseLeave={() => {
        if (isPlaying && !showSettings) setShowControls(false);
      }}
      className="relative w-full aspect-video bg-black rounded-2xl overflow-hidden border border-zinc-800 select-none group"
    >
      <video
        ref={videoRef}
        poster={poster}
        playsInline
        preload="metadata"
        aria-label={title}
        onClick={togglePlay}
        onPlay={() => {
          setIsPlaying(true);
          scheduleHideControls();
        }}
        onPause={() => {
          setIsPlaying(false);
          setShowControls(true);
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => setIsBuffering(false)}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration || 0);
          setIsBuffering(false);
          if (!didSeekInitialRef.current && initialTimeSec > 3 && initialTimeSec < (v.duration || 0) - 5) {
            v.currentTime = initialTimeSec;
            didSeekInitialRef.current = true;
          }
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setCurrentTime(v.currentTime);
          if (v.buffered.length > 0) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
          onProgress?.(v.currentTime, v.duration || 0);
        }}
        onError={() => {
          if (!isHlsSource) {
            setErrorMessage('Berkas video tidak dapat diputar oleh browser ini.');
            setIsBuffering(false);
          }
        }}
        className="w-full h-full object-contain bg-black cursor-pointer"
      />

      {/* Buffering indicator */}
      {isBuffering && !errorMessage && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30">
          <div className="w-10 h-10 rounded-full border-2 border-zinc-500/40 border-t-zinc-100 animate-spin" />
        </div>
      )}

      {/* Center play trigger when paused */}
      {!isPlaying && !isBuffering && !errorMessage && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label="Putar video"
          className="absolute inset-0 flex items-center justify-center bg-black/25 hover:bg-black/35 transition-colors cursor-pointer"
        >
          <span className="w-16 h-16 rounded-full bg-zinc-100 text-zinc-950 flex items-center justify-center shadow-2xl transition-transform hover:scale-105">
            <Play className="w-7 h-7 fill-current ml-1" />
          </span>
        </button>
      )}

      {/* Error state */}
      {errorMessage && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950/95 p-6 text-center gap-4">
          <p className="text-sm text-zinc-200 max-w-md leading-relaxed">{errorMessage}</p>
          <button
            type="button"
            onClick={() => setRetrySeed((s) => s + 1)}
            className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-zinc-100 text-zinc-950 text-sm font-medium hover:bg-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Muat Ulang Stream</span>
          </button>
        </div>
      )}

      {/* Bottom controls overlay */}
      <div
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-10 pb-3 px-3 sm:px-4 transition-opacity duration-200 ${
          showControls || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Scrubber */}
        <div className="relative flex items-center h-5 mb-1.5">
          <div className="absolute inset-x-0 h-1 rounded-full bg-zinc-700/80 overflow-hidden">
            <div className="h-full bg-zinc-400/50" style={{width: `${bufferedPct}%`}} />
          </div>
          <div
            className="absolute left-0 h-1 rounded-full bg-zinc-100 pointer-events-none"
            style={{width: `${progressPct}%`}}
          />
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.1}
            value={currentTime}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label="Posisi putar"
            className="vod-range relative z-10 w-full h-5"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Jeda' : 'Putar'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-100 hover:bg-white/10 transition-colors cursor-pointer"
            >
              {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 fill-current" />}
            </button>

            <div className="flex items-center gap-1 group/vol">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? 'Nyalakan suara' : 'Bisukan suara'}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-100 hover:bg-white/10 transition-colors cursor-pointer"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="w-5 h-5" />
                ) : (
                  <Volume2 className="w-5 h-5" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                aria-label="Volume"
                className="vod-range hidden sm:block w-16"
              />
            </div>

            <span className="font-mono tabular-nums text-xs text-zinc-200 whitespace-nowrap ml-1">
              {formatDuration(currentTime)} <span className="text-zinc-500">/</span>{' '}
              {formatDuration(duration)}
            </span>
          </div>

          <div className="relative flex items-center gap-1 shrink-0">
            {/* Quality & Speed menu button */}
            <button
              type="button"
              onClick={() => setShowSettings((prev) => !prev)}
              aria-label="Pengaturan kualitas dan kecepatan"
              className="min-h-[40px] px-2.5 inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Settings className="w-4 h-4" />
              <span className="hidden sm:inline font-mono tabular-nums">
                {selectedLevel === -1 ? activeLevelLabel : levels.find((l) => l.index === selectedLevel)?.label || activeLevelLabel}
              </span>
            </button>

            {showSettings && (
              <div className="absolute right-0 bottom-12 w-56 rounded-xl bg-zinc-950/95 border border-zinc-800 p-3 shadow-2xl space-y-3 z-20">
                <div>
                  <p className="text-xs font-medium text-zinc-400 mb-1.5">Kecepatan Putar</p>
                  <div className="grid grid-cols-5 gap-1">
                    {SPEED_OPTIONS.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => handleSpeedChange(rate)}
                        className={`py-1.5 rounded-md text-xs font-mono tabular-nums transition-colors cursor-pointer ${
                          playbackRate === rate
                            ? 'bg-zinc-100 text-zinc-950'
                            : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                        }`}
                      >
                        {rate}x
                      </button>
                    ))}
                  </div>
                </div>

                {levels.length > 0 && (
                  <div className="border-t border-zinc-800 pt-2.5">
                    <p className="text-xs font-medium text-zinc-400 mb-1.5">Kualitas HLS</p>
                    <div className="flex flex-col gap-0.5 max-h-36 overflow-y-auto">
                      <button
                        type="button"
                        onClick={() => handleQualityChange(-1)}
                        className={`text-left px-2.5 py-1.5 rounded-md text-xs flex items-center justify-between cursor-pointer ${
                          selectedLevel === -1
                            ? 'bg-zinc-800 text-white font-medium'
                            : 'text-zinc-300 hover:bg-zinc-900'
                        }`}
                      >
                        <span>Otomatis (ABR)</span>
                        <span className="font-mono text-[11px] text-zinc-400">{activeLevelLabel}</span>
                      </button>
                      {levels.map((lvl) => (
                        <button
                          key={lvl.index}
                          type="button"
                          onClick={() => handleQualityChange(lvl.index)}
                          className={`text-left px-2.5 py-1.5 rounded-md text-xs flex items-center justify-between cursor-pointer ${
                            selectedLevel === lvl.index
                              ? 'bg-zinc-800 text-white font-medium'
                              : 'text-zinc-300 hover:bg-zinc-900'
                          }`}
                        >
                          <span className="font-mono tabular-nums">{lvl.label}</span>
                          <span className="font-mono tabular-nums text-[11px] text-zinc-500">
                            {Math.round(lvl.bitrate / 1000)} kbps
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
              <button
                type="button"
                onClick={togglePiP}
                aria-label="Picture in Picture"
                className="hidden sm:flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-zinc-100 hover:bg-white/10 transition-colors cursor-pointer"
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>
            )}

            {onToggleTheater && (
              <button
                type="button"
                onClick={onToggleTheater}
                aria-label={theaterMode ? 'Keluar mode teater' : 'Mode teater'}
                className="hidden lg:flex min-h-[40px] px-2.5 items-center justify-center rounded-lg text-xs font-medium text-zinc-200 hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
              >
                {theaterMode ? 'Standar' : 'Teater'}
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-100 hover:bg-white/10 transition-colors cursor-pointer"
            >
              {isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
