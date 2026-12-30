import {useRef, useState} from 'react';
import axios from 'axios';
import {CheckCircle2, Film, Lock, UploadCloud, XCircle} from 'lucide-react';
import type {UploadJobState, VideoItem} from '../types/vod';
import {extractVideoMetadata, formatBytes, formatDuration} from '../utils/format';
import {saveLocalVideoBlob} from '../utils/localVideoStore';

interface UploadViewProps {
  adminToken: string | null;
  onVideoQueued: (video: VideoItem) => void;
  onOpenQueue: () => void;
  onUnauthorized?: () => void;
}

export function UploadView({
  adminToken,
  onVideoQueued,
  onOpenQueue,
  onUnauthorized,
}: UploadViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewThumb, setPreviewThumb] = useState('');
  const [videoDuration, setVideoDuration] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const [job, setJob] = useState<UploadJobState>({
    stage: 'idle',
    progress: 0,
  });

  if (!adminToken) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-8 text-center space-y-2">
        <Lock className="w-5 h-5 text-zinc-500 mx-auto" />
        <p className="text-sm text-zinc-400">Login admin diperlukan untuk mengunggah video.</p>
      </div>
    );
  }

  const isBusy = ['presigning', 'uploading', 'queuing'].includes(job.stage);

  const handleFileSelect = async (selected: File | null) => {
    if (!selected) return;
    if (!selected.type.startsWith('video/')) {
      setJob({
        stage: 'failed',
        progress: 0,
        error: 'Pilih berkas video (MP4, WebM, atau MOV).',
      });
      return;
    }

    setFile(selected);
    setJob({stage: 'idle', progress: 0});

    const meta = await extractVideoMetadata(selected);
    setVideoDuration(meta.durationSec || 0);
    setPreviewThumb(meta.thumbnailDataUrl);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !title.trim() || isBusy) return;

    try {
      setJob({
        stage: 'presigning',
        progress: 15,
        message: 'Menyiapkan unggahan...',
      });

      const presignRes = await axios.post<{
        video_id: string;
        raw_key: string;
        upload_url: string;
      }>(
        '/api/admin/videos/upload-url',
        {title: title.trim()},
        {headers: {Authorization: `Bearer ${adminToken}`}}
      );

      const {video_id: videoId, raw_key: rawKey, upload_url: uploadUrl} = presignRes.data;

      setJob({
        stage: 'uploading',
        progress: 45,
        videoId,
        message: 'Menyimpan berkas video...',
      });

      await axios.put(uploadUrl, file, {
        headers: {'Content-Type': file.type || 'application/octet-stream'},
        timeout: 120_000,
      });
      await saveLocalVideoBlob(videoId, file);

      setJob({
        stage: 'queuing',
        progress: 80,
        videoId,
        message: 'Memasukkan ke antrean pemrosesan...',
      });

      const createRes = await axios.post<VideoItem>(
        '/api/admin/videos',
        {
          id: videoId,
          rawKey,
          title: title.trim(),
          durationSec: videoDuration,
          sizeLabel: formatBytes(file.size),
          hlsUrl: '',
          localBlobId: videoId,
          thumbnailUrl: previewThumb,
          enqueue: true,
        },
        {headers: {Authorization: `Bearer ${adminToken}`}}
      );

      onVideoQueued(createRes.data);
      setJob({
        stage: 'ready',
        progress: 100,
        videoId,
        message: 'Video masuk antrean pemrosesan.',
      });
      setTitle('');
      setFile(null);
      setPreviewThumb('');
      setVideoDuration(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized?.();
        return;
      }
      const msg =
        axios.isAxiosError(err) && err.response?.data?.error
          ? String(err.response.data.error)
          : err instanceof Error
            ? err.message
            : 'Upload gagal.';
      setJob({stage: 'failed', progress: 0, error: msg});
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-lg space-y-5">
      <div>
        <label htmlFor="upload-title" className="block text-sm font-medium text-zinc-200 mb-1.5">
          Judul Video
        </label>
        <input
          id="upload-title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          disabled={isBusy}
          placeholder="Masukkan judul..."
          required
          className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500 disabled:opacity-60"
        />
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFileSelect(e.dataTransfer.files?.[0] || null);
        }}
        className={`rounded-xl border border-dashed p-6 text-center transition-colors ${
          isDragging
            ? 'border-zinc-400 bg-zinc-900'
            : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime,video/*"
          onChange={(e) => handleFileSelect(e.target.files?.[0] || null)}
          disabled={isBusy}
          className="hidden"
          id="vod-file-input"
        />

        {!file ? (
          <label
            htmlFor="vod-file-input"
            className="flex flex-col items-center justify-center gap-2 cursor-pointer"
          >
            <UploadCloud className="w-6 h-6 text-zinc-400" />
            <span className="text-sm text-zinc-200">Pilih berkas video</span>
            <span className="text-xs text-zinc-500">MP4, WebM, atau MOV</span>
          </label>
        ) : (
          <div className="flex items-center gap-3 text-left">
            <div className="w-24 aspect-video rounded-md overflow-hidden bg-zinc-950 border border-zinc-800 shrink-0 flex items-center justify-center">
              {previewThumb ? (
                <img src={previewThumb} alt="Pratinjau" className="w-full h-full object-cover" />
              ) : (
                <Film className="w-4 h-4 text-zinc-600" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-sm text-zinc-100 truncate">{file.name}</p>
              <p className="font-mono tabular-nums text-xs text-zinc-500">
                {formatBytes(file.size)}
                {videoDuration > 0 ? ` · ${formatDuration(videoDuration)}` : ''}
              </p>
              {!isBusy && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs text-zinc-300 underline underline-offset-4 hover:text-white cursor-pointer"
                >
                  Ganti berkas
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {isBusy && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>{job.message}</span>
            <span className="font-mono tabular-nums">{job.progress}%</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-zinc-100 transition-all duration-150"
              style={{width: `${job.progress}%`}}
            />
          </div>
        </div>
      )}

      {job.stage === 'failed' && job.error && (
        <div className="flex items-center gap-2 text-xs text-red-400">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{job.error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={!file || !title.trim() || isBusy}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-500 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          <UploadCloud className="w-4 h-4" />
          <span>{isBusy ? 'Mengunggah...' : 'Upload'}</span>
        </button>

        {job.stage === 'ready' && (
          <button
            type="button"
            onClick={onOpenQueue}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-lg border border-zinc-700 text-sm text-zinc-200 hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            <span>Lihat Status Antrean</span>
          </button>
        )}
      </div>

      {job.stage === 'ready' && job.message && (
        <div className="flex items-center gap-2 text-xs text-emerald-400">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{job.message}</span>
        </div>
      )}
    </form>
  );
}
