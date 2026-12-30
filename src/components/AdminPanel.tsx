import {useCallback, useEffect, useState} from 'react';
import axios from 'axios';
import {
  Activity,
  BarChart3,
  Edit3,
  Lock,
  LogOut,
  Play,
  RefreshCw,
  RotateCw,
  Settings,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AdminAuthStatus,
  AnalyticsSummary,
  QueueSnapshot,
  SiteSettings,
  VideoItem,
  VideoStatus,
} from '../types/vod';
import {formatDuration, formatRelativeDate, formatViews, formatWatchTime} from '../utils/format';
import {deleteLocalVideoBlob} from '../utils/localVideoStore';
import {SettingsView} from './SettingsView';
import {UploadView} from './UploadView';

interface AdminPanelProps {
  settings: SiteSettings;
  authStatus: AdminAuthStatus | null;
  authLoading: boolean;
  adminToken: string | null;
  adminVideos: VideoItem[];
  onSettingsUpdated: (next: SiteSettings) => void;
  onAuthSuccess: (token: string, exp: number) => void;
  onLogout: () => void;
  onUnauthorized: () => void;
  onRefreshVideos: () => Promise<void>;
  onVideoQueued: (video: VideoItem) => void;
  onVideoUpdated: (video: VideoItem) => void;
  onVideoDeleted: (videoId: string) => void;
  onWatchVideo: (video: VideoItem) => void;
  onBackHome: () => void;
}

const STATUS_LABELS: Record<VideoStatus, string> = {
  ready: 'Tayang',
  processing: 'Proses',
  pending: 'Antre',
  draft: 'Draf',
  failed: 'Gagal',
  canceled: 'Dibatalkan',
};

const STATUS_DOT: Record<VideoStatus, string> = {
  ready: 'bg-emerald-400',
  processing: 'bg-amber-400 animate-pulse',
  pending: 'bg-zinc-400',
  draft: 'bg-zinc-600',
  failed: 'bg-red-400',
  canceled: 'bg-zinc-600',
};

export function AdminPanel({
  settings,
  authStatus,
  authLoading,
  adminToken,
  adminVideos,
  onSettingsUpdated,
  onAuthSuccess,
  onLogout,
  onUnauthorized,
  onRefreshVideos,
  onVideoQueued,
  onVideoUpdated,
  onVideoDeleted,
  onWatchVideo,
  onBackHome,
}: AdminPanelProps) {
  const [activeTab, setActiveTab] = useState<'upload' | 'videos' | 'analytics' | 'queue' | 'settings'>('upload');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [editingVideo, setEditingVideo] = useState<VideoItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editStatus, setEditStatus] = useState<VideoStatus>('ready');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [requeueingId, setRequeueingId] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);

  const [queueData, setQueueData] = useState<QueueSnapshot | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [loadingQueue, setLoadingQueue] = useState(false);

  const fetchQueue = useCallback(async () => {
    if (!adminToken) return;
    try {
      const res = await axios.get<QueueSnapshot>('/api/admin/queue', {
        headers: {Authorization: `Bearer ${adminToken}`},
      });
      setQueueData(res.data);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
      }
    }
  }, [adminToken, onUnauthorized]);

  const fetchAnalytics = useCallback(async () => {
    if (!adminToken) return;
    setLoadingAnalytics(true);
    try {
      const res = await axios.get<AnalyticsSummary>('/api/admin/analytics', {
        headers: {Authorization: `Bearer ${adminToken}`},
      });
      setAnalytics(res.data);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
      }
    } finally {
      setLoadingAnalytics(false);
    }
  }, [adminToken, onUnauthorized]);

  // Initial load when authenticated
  useEffect(() => {
    if (!adminToken) {
      setQueueData(null);
      setAnalytics(null);
      return;
    }
    fetchQueue();
    fetchAnalytics();
  }, [adminToken, fetchQueue, fetchAnalytics]);

  // Refresh analytics when switching to analytics tab
  useEffect(() => {
    if (adminToken && activeTab === 'analytics') {
      fetchAnalytics();
    }
    if (adminToken && activeTab === 'queue') {
      fetchQueue();
    }
  }, [adminToken, activeTab, fetchAnalytics, fetchQueue]);

  // Poll queue automatically while any job is pending or processing
  const hasActiveJobs = Boolean(
    queueData && (queueData.counts.pending > 0 || queueData.counts.processing > 0)
  );
  useEffect(() => {
    if (!adminToken || !hasActiveJobs) return;
    const timer = window.setInterval(async () => {
      await fetchQueue();
      await onRefreshVideos();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [adminToken, hasActiveJobs, fetchQueue, onRefreshVideos]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      const res = await axios.post<{token: string; exp: number}>('/api/auth/login', {password});
      setPassword('');
      onAuthSuccess(res.data.token, res.data.exp);
    } catch (err) {
      const msg =
        axios.isAxiosError(err) && err.response?.data?.error
          ? String(err.response.data.error)
          : 'Login gagal.';
      setAuthError(msg);
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingVideo || !adminToken) return;
    setActionError(null);
    try {
      const res = await axios.patch<VideoItem>(
        `/api/admin/videos/${editingVideo.id}`,
        {title: editTitle.trim(), status: editStatus},
        {headers: {Authorization: `Bearer ${adminToken}`}}
      );
      onVideoUpdated(res.data);
      setEditingVideo(null);
      fetchAnalytics();
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
        return;
      }
      setActionError('Gagal menyimpan perubahan.');
    }
  };

  const handleDelete = async (videoId: string) => {
    if (!adminToken) return;
    setActionError(null);
    try {
      await axios.delete(`/api/admin/videos/${videoId}`, {
        headers: {Authorization: `Bearer ${adminToken}`},
      });
      await deleteLocalVideoBlob(videoId);
      onVideoDeleted(videoId);
      setConfirmDeleteId(null);
      fetchQueue();
      fetchAnalytics();
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
        return;
      }
      setActionError('Gagal menghapus video.');
    }
  };

  const handleRequeue = async (videoId: string) => {
    if (!adminToken) return;
    setActionError(null);
    setRequeueingId(videoId);
    try {
      const res = await axios.post<{video: VideoItem}>(
        `/api/admin/videos/${videoId}/requeue`,
        {},
        {headers: {Authorization: `Bearer ${adminToken}`}}
      );
      onVideoUpdated(res.data.video);
      await fetchQueue();
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
        return;
      }
      setActionError('Gagal memasukkan ulang ke antrean.');
    } finally {
      setRequeueingId(null);
    }
  };

  const handleCancel = async (videoId: string) => {
    setCancelingId(videoId);
    setActionError(null);
    try {
      await axios.post(
        `/api/admin/videos/${encodeURIComponent(videoId)}/cancel`,
        {},
        {headers: {Authorization: `Bearer ${adminToken}`}}
      );
      await Promise.all([fetchQueue(), onRefreshVideos()]);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
      } else {
        setActionError(
          axios.isAxiosError(err) && err.response?.data?.error
            ? String(err.response.data.error)
            : 'Gagal membatalkan pemrosesan.'
        );
      }
    } finally {
      setCancelingId(null);
    }
  };

  const handleManualQueueRefresh = async () => {
    setLoadingQueue(true);
    await Promise.all([fetchQueue(), onRefreshVideos()]);
    setLoadingQueue(false);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-6 h-6 rounded-full border-2 border-zinc-700 border-t-zinc-200 animate-spin" />
      </div>
    );
  }

  if (!adminToken) {
    const isConfigured = authStatus?.configured ?? false;

    return (
      <div className="min-h-screen flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm rounded-2xl bg-zinc-900/60 border border-zinc-800 p-6 space-y-5">
          <div className="space-y-1.5">
            <Lock className="w-5 h-5 text-zinc-300" />
            <h1 className="text-xl font-semibold text-zinc-100">Admin</h1>
            <p className="text-xs text-zinc-400">
              {isConfigured
                ? 'Masukkan kata sandi admin untuk melanjutkan.'
                : 'Kata sandi admin belum diatur.'}
            </p>
          </div>

          {!isConfigured ? (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5 text-xs text-zinc-400 leading-relaxed">
              Tambahkan <span className="font-mono text-zinc-200">ADMIN_PASSWORD</span> di file{' '}
              <span className="font-mono text-zinc-200">.env</span> (atau panel{' '}
              <span className="text-zinc-200">Settings → Secrets</span>), lalu restart server untuk mengaktifkan akses admin.
            </div>
          ) : (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Kata sandi"
                required
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
              />

              {authError && (
                <p role="alert" className="text-xs text-red-400">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full min-h-[44px] rounded-lg bg-zinc-100 hover:bg-white disabled:opacity-60 text-zinc-950 text-sm font-semibold transition-colors cursor-pointer"
              >
                {submittingAuth ? 'Memverifikasi...' : 'Masuk'}
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={onBackHome}
            className="w-full text-xs text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
          >
            Kembali ke Beranda
          </button>
        </div>
      </div>
    );
  }

  const activeQueueCount = queueData
    ? queueData.counts.pending + queueData.counts.processing
    : 0;
  const maxTopViews = analytics?.topVideos?.[0]?.views || 1;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="flex items-center justify-between gap-4 border-b border-zinc-800 pb-4">
        <div className="flex items-center gap-4">
          <h1 className="text-xl font-semibold text-zinc-100">Admin</h1>
          <button
            type="button"
            onClick={onBackHome}
            className="text-xs text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer"
          >
            Lihat Beranda
          </button>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Keluar</span>
        </button>
      </div>

      {/* Tabs: Upload, Video, Analitik, Antrean (Backend tab removed) */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('upload')}
          className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'upload'
              ? 'bg-zinc-100 text-zinc-950'
              : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'
          }`}
        >
          Upload
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('videos')}
          className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'videos'
              ? 'bg-zinc-100 text-zinc-950'
              : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'
          }`}
        >
          Video ({adminVideos.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('analytics')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'analytics'
              ? 'bg-zinc-100 text-zinc-950'
              : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span>Analitik</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('queue')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'queue'
              ? 'bg-zinc-100 text-zinc-950'
              : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'
          }`}
        >
          <Activity className="w-3.5 h-3.5" />
          <span>Antrean</span>
          {activeQueueCount > 0 && (
            <span className="ml-0.5 inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'settings'
              ? 'bg-zinc-100 text-zinc-950'
              : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'
          }`}
        >
          <Settings className="w-3.5 h-3.5" />
          <span>Pengaturan</span>
        </button>
      </div>

      {actionError && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-2.5 text-xs text-red-300 flex items-center justify-between">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {activeTab === 'upload' && (
        <UploadView
          adminToken={adminToken}
          onVideoQueued={(video) => {
            onVideoQueued(video);
            fetchQueue();
            fetchAnalytics();
          }}
          onOpenQueue={() => setActiveTab('queue')}
          onUnauthorized={onUnauthorized}
        />
      )}

      {activeTab === 'videos' && (
        <div className="rounded-xl border border-zinc-800 overflow-hidden">
          {adminVideos.length === 0 ? (
            <div className="py-12 text-center text-sm text-zinc-500">
              Belum ada video. Gunakan tab Upload untuk menambahkan.
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/80">
              {adminVideos.map((video) => (
                <div
                  key={video.id}
                  className="p-3.5 flex items-center justify-between gap-4 hover:bg-zinc-900/40"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-20 aspect-video rounded-md bg-zinc-900 border border-zinc-800 overflow-hidden shrink-0">
                      {video.thumbnailUrl && (
                        <img
                          src={video.thumbnailUrl}
                          alt={video.title}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-medium text-zinc-100 truncate">{video.title}</p>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1.5 text-zinc-300">
                          <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[video.status]}`} />
                          {STATUS_LABELS[video.status]}
                        </span>
                        {video.durationSec > 0 && <span>· {formatDuration(video.durationSec)}</span>}
                        <span>· {formatViews(video.views || 0)}</span>
                        <span>· {formatWatchTime(video.totalWatchSec || 0)}</span>
                        <span className="font-sans">· {formatRelativeDate(video.createdAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onWatchVideo(video)}
                      aria-label={`Putar ${video.title}`}
                      className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                    >
                      <Play className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRequeue(video.id)}
                      disabled={requeueingId === video.id}
                      aria-label={`Proses ulang ${video.title}`}
                      title="Proses ulang di antrean"
                      className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                    >
                      <RotateCw className={`w-4 h-4 ${requeueingId === video.id ? 'animate-spin' : ''}`} />
                    </button>
                    {(video.status === 'pending' || video.status === 'processing') && (
                      <button
                        type="button"
                        onClick={() => handleCancel(video.id)}
                        disabled={cancelingId === video.id}
                        aria-label={`Batalkan ${video.title}`}
                        title="Batalkan antrean/pemrosesan"
                        className="p-2 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-950/40 disabled:opacity-40 cursor-pointer"
                      >
                        <XCircle className={`w-4 h-4 ${cancelingId === video.id ? 'animate-pulse' : ''}`} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingVideo(video);
                        setEditTitle(video.title);
                        setEditStatus(video.status);
                      }}
                      aria-label={`Edit ${video.title}`}
                      className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(video.id)}
                      aria-label={`Hapus ${video.title}`}
                      className="p-2 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-950/40 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'analytics' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <p className="text-xs text-zinc-400">Ringkasan performa seluruh video</p>
            <button
              type="button"
              onClick={fetchAnalytics}
              disabled={loadingAnalytics}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAnalytics ? 'animate-spin' : ''}`} />
              <span>Muat ulang</span>
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-1">
              <p className="text-xs text-zinc-500">Total Tayangan</p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
                {analytics?.totalViews ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-1">
              <p className="text-xs text-zinc-500">Waktu Tonton</p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
                {formatWatchTime(analytics?.totalWatchSec ?? 0)}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-1">
              <p className="text-xs text-zinc-500">Selesai Ditonton</p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
                {analytics?.totalCompletions ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-1">
              <p className="text-xs text-zinc-500">Rata-rata / Tayangan</p>
              <p className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
                {formatWatchTime(analytics?.avgWatchSec ?? 0)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-lg border border-zinc-800/80 px-3.5 py-2.5 flex items-center justify-between text-xs">
              <span className="text-zinc-500">Total Video</span>
              <span className="font-mono tabular-nums text-zinc-200">{analytics?.totalVideos ?? 0}</span>
            </div>
            <div className="rounded-lg border border-zinc-800/80 px-3.5 py-2.5 flex items-center justify-between text-xs">
              <span className="text-zinc-500">Tayang</span>
              <span className="font-mono tabular-nums text-zinc-200">{analytics?.readyVideos ?? 0}</span>
            </div>
            <div className="rounded-lg border border-zinc-800/80 px-3.5 py-2.5 flex items-center justify-between text-xs">
              <span className="text-zinc-500">Draf</span>
              <span className="font-mono tabular-nums text-zinc-200">{analytics?.draftVideos ?? 0}</span>
            </div>
            <div className="rounded-lg border border-zinc-800/80 px-3.5 py-2.5 flex items-center justify-between text-xs">
              <span className="text-zinc-500">Antre / Proses</span>
              <span className="font-mono tabular-nums text-zinc-200">{analytics?.queuedVideos ?? 0}</span>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800/80 text-xs font-medium text-zinc-300">
              Video Teratas
            </div>
            {!analytics || analytics.topVideos.length === 0 ? (
              <div className="py-10 text-center text-sm text-zinc-500">Belum ada data analitik.</div>
            ) : (
              <div className="divide-y divide-zinc-800/80">
                {analytics.topVideos.map((item) => {
                  const pct = Math.max(4, Math.round((item.views / Math.max(1, maxTopViews)) * 100));
                  return (
                    <div key={item.id} className="p-4 space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-sm text-zinc-100 truncate">{item.title}</span>
                        <span className="text-xs font-mono tabular-nums text-zinc-400 shrink-0">
                          {item.views}x · {formatWatchTime(item.totalWatchSec)}
                        </span>
                      </div>
                      <div className="w-full h-1 rounded-full bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full bg-zinc-200 rounded-full transition-all duration-300"
                          style={{width: item.views > 0 ? `${pct}%` : '0%'}}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'queue' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                <span
                  className={`w-2 h-2 rounded-full ${
                    queueData?.goApiConnected ? 'bg-emerald-400' : 'bg-zinc-500'
                  }`}
                />
                <span>
                  Antrean:{' '}
                  {queueData?.goApiConnected ? 'Terhubung ke server Go' : 'Internal'}
                </span>
              </div>
              <p className="text-xs text-zinc-500">
                Status pemrosesan video berubah otomatis dari Antre ke Proses lalu Tayang.
              </p>
            </div>
            <button
              type="button"
              onClick={handleManualQueueRefresh}
              disabled={loadingQueue}
              className="inline-flex items-center gap-1.5 self-start sm:self-auto px-3 py-1.5 rounded-lg border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingQueue ? 'animate-spin' : ''}`} />
              <span>Segarkan</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-1">
              <p className="text-xs text-zinc-500">Antre</p>
              <p className="text-xl font-semibold font-mono tabular-nums text-zinc-100">
                {queueData?.counts.pending ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-1">
              <p className="text-xs text-zinc-500">Proses</p>
              <p className="text-xl font-semibold font-mono tabular-nums text-zinc-100">
                {queueData?.counts.processing ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-1">
              <p className="text-xs text-zinc-500">Tayang</p>
              <p className="text-xl font-semibold font-mono tabular-nums text-zinc-100">
                {queueData?.counts.ready ?? 0}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5 space-y-1">
              <p className="text-xs text-zinc-500">Gagal</p>
              <p className="text-xl font-semibold font-mono tabular-nums text-zinc-100">
                {queueData?.counts.failed ?? 0}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800/80 text-xs font-medium text-zinc-300">
              Riwayat Pekerjaan Antrean
            </div>
            {!queueData || queueData.jobs.length === 0 ? (
              <div className="py-10 text-center text-sm text-zinc-500">
                Belum ada pekerjaan di antrean sesi ini.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/80">
                {queueData.jobs.map((job) => (
                  <div key={job.id} className="p-4 space-y-2">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[job.stage]}`} />
                        <span className="text-sm text-zinc-100 truncate">{job.title}</span>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-zinc-400 shrink-0">
                        {STATUS_LABELS[job.stage]} · {job.progress}%
                      </span>
                      {(job.stage === 'pending' || job.stage === 'processing') && (
                        <button
                          type="button"
                          onClick={() => handleCancel(job.videoId)}
                          disabled={cancelingId === job.videoId}
                          className="text-xs text-red-400 hover:text-red-300 disabled:opacity-40 cursor-pointer"
                        >
                          Batalkan
                        </button>
                      )}
                    </div>
                    <div className="w-full h-1 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-zinc-100 transition-all duration-300"
                        style={{width: `${job.progress}%`}}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-zinc-500">
                      <span>{job.message}</span>
                      <span>{formatRelativeDate(job.updatedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'settings' && (
        <SettingsView
          settings={settings}
          adminToken={adminToken}
          onSaved={onSettingsUpdated}
          onUnauthorized={onUnauthorized}
        />
      )}

      {editingVideo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-sm rounded-2xl bg-zinc-900 border border-zinc-800 p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-zinc-100">Edit Video</h2>
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              required
              className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
            <select
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as VideoStatus)}
              className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
            >
              <option value="ready">Tayang</option>
              <option value="draft">Draf</option>
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingVideo(null)}
                className="min-h-[38px] px-3.5 rounded-lg border border-zinc-700 text-xs text-zinc-300 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[38px] px-4 rounded-lg bg-zinc-100 text-zinc-950 text-xs font-semibold cursor-pointer"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmDeleteId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-zinc-900 border border-zinc-800 p-5 space-y-4">
            <h2 className="text-base font-semibold text-zinc-100">Hapus video ini?</h2>
            <p className="text-xs text-zinc-400">
              Video beserta statistik tayangannya akan dihapus permanen.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="min-h-[38px] px-3.5 rounded-lg border border-zinc-700 text-xs text-zinc-300 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => handleDelete(confirmDeleteId)}
                className="min-h-[38px] px-4 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer"
              >
                Hapus
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
