export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function formatRelativeDate(isoDate: string): string {
  const date = new Date(isoDate);
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Baru saja';
  if (diffMin < 60) return `${diffMin} menit lalu`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} jam lalu`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} hari lalu`;
  return date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatViews(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace('.0', '')} jt tayangan`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace('.0', '')} rb tayangan`;
  return `${count} tayangan`;
}

export function formatWatchTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 dtk';
  const total = Math.floor(seconds);
  if (total < 60) return `${total} dtk`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return m > 0 ? `${h} j ${m} mnt` : `${h} j`;
  return `${m} mnt`;
}

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export interface ExtractedVideoMeta {
  durationSec: number;
  width: number;
  height: number;
  thumbnailDataUrl: string;
}

/**
 * Extract duration, resolution, and a real preview frame from a user-selected local video file.
 */
export function extractVideoMetadata(file: File): Promise<ExtractedVideoMeta> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let finished = false;
    const done = (result: ExtractedVideoMeta) => {
      if (finished) return;
      finished = true;
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };

    const timer = window.setTimeout(() => {
      done({
        durationSec: 0,
        width: 1280,
        height: 720,
        thumbnailDataUrl: '',
      });
    }, 6000);

    video.onloadedmetadata = () => {
      const targetTime = Math.min(1.5, Math.max(0.1, (video.duration || 0) * 0.15));
      try {
        video.currentTime = targetTime;
      } catch {
        window.clearTimeout(timer);
        done({
          durationSec: Math.round(video.duration || 0),
          width: video.videoWidth || 1280,
          height: video.videoHeight || 720,
          thumbnailDataUrl: '',
        });
      }
    };

    video.onseeked = () => {
      window.clearTimeout(timer);
      let thumb = '';
      try {
        const canvas = document.createElement('canvas');
        const targetW = 640;
        const ratio = video.videoWidth && video.videoHeight ? video.videoHeight / video.videoWidth : 9 / 16;
        canvas.width = targetW;
        canvas.height = Math.round(targetW * ratio);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          thumb = canvas.toDataURL('image/jpeg', 0.8);
        }
      } catch {
        thumb = '';
      }
      done({
        durationSec: Math.round(video.duration || 0),
        width: video.videoWidth || 1280,
        height: video.videoHeight || 720,
        thumbnailDataUrl: thumb,
      });
    };

    video.onerror = () => {
      window.clearTimeout(timer);
      done({
        durationSec: 0,
        width: 1280,
        height: 720,
        thumbnailDataUrl: '',
      });
    };

    video.src = objectUrl;
  });
}
