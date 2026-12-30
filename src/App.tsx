import {useCallback, useEffect, useMemo, useState} from 'react';
import axios from 'axios';
import {Bookmark, Film, Home} from 'lucide-react';
import {AdminPanel} from './components/AdminPanel';
import {OfflineIndicator, PWAInstallButton} from './components/PWAInstallButton';
import {PublicAdInjector} from './components/PublicAdInjector';
import {VideoCard} from './components/VideoCard';
import {WatchView} from './components/WatchView';
import type {AdminAuthStatus, SiteSettings, VideoItem} from './types/vod';
import {DEFAULT_SITE_SETTINGS} from './types/vod';
import {applyThemeToDocument} from './utils/theme';

type RouteState =
  | {view: 'home'}
  | {view: 'collection'}
  | {view: 'watch'; videoId: string}
  | {view: 'admin'};

const STORAGE_KEYS = {
  bookmarks: 'kinovod_bookmarks_v2',
  progress: 'kinovod_progress_v2',
};

function parsePathname(pathname: string): RouteState {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/admin') return {view: 'admin'};
  if (clean === '/koleksi') return {view: 'collection'};
  if (clean.startsWith('/watch/')) {
    const rawId = clean.slice('/watch/'.length);
    if (rawId) return {view: 'watch', videoId: decodeURIComponent(rawId)};
  }
  return {view: 'home'};
}

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function getGridClass(cols: number): string {
  if (cols === 2) return 'grid-cols-1 sm:grid-cols-2';
  if (cols === 4) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';
  return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
}

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => parsePathname(window.location.pathname));
  const [settings, setSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS);
  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [loadingVideos, setLoadingVideos] = useState(true);
  const [adminVideos, setAdminVideos] = useState<VideoItem[]>([]);

  // Admin auth stays strictly in memory — never persisted in localStorage/sessionStorage
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AdminAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [bookmarks, setBookmarks] = useState<string[]>(() =>
    readJsonStorage<string[]>(STORAGE_KEYS.bookmarks, [])
  );
  const [watchProgress, setWatchProgress] = useState<Record<string, number>>(() =>
    readJsonStorage<Record<string, number>>(STORAGE_KEYS.progress, {})
  );

  const navigate = useCallback((path: string, replace = false) => {
    if (replace) {
      window.history.replaceState(null, '', path);
    } else if (window.location.pathname !== path) {
      window.history.pushState(null, '', path);
    }
    setRoute(parsePathname(path));
    window.scrollTo({top: 0, behavior: 'instant'});
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parsePathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(bookmarks));
    } catch {
      // Ignore quota errors
    }
  }, [bookmarks]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.progress, JSON.stringify(watchProgress));
    } catch {
      // Ignore quota errors
    }
  }, [watchProgress]);

  // Apply document title & dynamic CSS variables from settings
  useEffect(() => {
    document.title = `${settings.siteName} — ${settings.siteTagline}`;
    if (route.view === 'admin') {
      // Keep admin panel crisp dark neutral so admins never lock themselves out with low-contrast themes
      applyThemeToDocument(DEFAULT_SITE_SETTINGS.theme);
    } else {
      applyThemeToDocument(settings.theme);
    }
  }, [settings, route.view]);

  useEffect(() => {
    axios
      .get<Partial<SiteSettings>>('/api/settings', {timeout: 5000})
      .then((res) => {
        const d = res.data || {};
        setSettings({
          ...DEFAULT_SITE_SETTINGS,
          ...d,
          theme: {...DEFAULT_SITE_SETTINGS.theme, ...(d.theme || {})},
          ads: {
            ...DEFAULT_SITE_SETTINGS.ads,
            ...(d.ads || {}),
            customMetaTags: Array.isArray(d.ads?.customMetaTags) ? d.ads.customMetaTags : [],
            scripts: Array.isArray(d.ads?.scripts) ? d.ads.scripts : [],
          },
        });
      })
      .catch(() => {
        // Keep defaults
      });
  }, []);

  const fetchPublicVideos = useCallback(async () => {
    try {
      const res = await axios.get<VideoItem[]>('/api/videos', {timeout: 8000});
      setVideos(Array.isArray(res.data) ? res.data : []);
    } catch {
      setVideos([]);
    } finally {
      setLoadingVideos(false);
    }
  }, []);

  useEffect(() => {
    fetchPublicVideos();
  }, [fetchPublicVideos]);

  const fetchAdminVideos = useCallback(async (token: string) => {
    try {
      const res = await axios.get<VideoItem[]>('/api/admin/videos', {
        headers: {Authorization: `Bearer ${token}`},
      });
      if (Array.isArray(res.data)) {
        setAdminVideos(res.data);
        setVideos(res.data.filter((v) => v.status === 'ready'));
      }
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        setAdminToken(null);
      }
    }
  }, []);

  useEffect(() => {
    if (route.view !== 'admin') return;
    let active = true;
    setAuthLoading(true);
    axios
      .get<AdminAuthStatus>('/api/auth/status', {
        headers: adminToken ? {Authorization: `Bearer ${adminToken}`} : undefined,
      })
      .then((res) => {
        if (!active) return;
        setAuthStatus(res.data);
        if (adminToken && !res.data.authenticated) {
          setAdminToken(null);
        }
      })
      .catch(() => {
        if (!active) return;
        setAuthStatus({
          configured: false,
          authenticated: false,
          role: null,
          exp: null,
        });
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });

    return () => {
      active = false;
    };
  }, [route.view, adminToken]);

  useEffect(() => {
    if (route.view === 'admin' && adminToken) {
      fetchAdminVideos(adminToken);
    }
  }, [route.view, adminToken, fetchAdminVideos]);

  const handleAuthSuccess = useCallback(
    (token: string, exp: number) => {
      setAdminToken(token);
      setAuthStatus({
        configured: true,
        authenticated: true,
        role: 'admin',
        exp,
      });
      fetchAdminVideos(token);
    },
    [fetchAdminVideos]
  );

  const handleLogout = useCallback(async () => {
    const token = adminToken;
    setAdminToken(null);
    setAdminVideos([]);
    setAuthStatus((prev) => (prev ? {...prev, authenticated: false, role: null, exp: null} : null));
    if (token) {
      try {
        await axios.post('/api/auth/logout', {}, {headers: {Authorization: `Bearer ${token}`}});
      } catch {
        // Ignore logout network errors
      }
    }
  }, [adminToken]);

  const handleUnauthorized = useCallback(() => {
    setAdminToken(null);
    setAdminVideos([]);
    setAuthStatus((prev) => (prev ? {...prev, authenticated: false, role: null, exp: null} : null));
  }, []);

  const handleRefreshAdminVideos = useCallback(async () => {
    if (adminToken) {
      await fetchAdminVideos(adminToken);
    }
  }, [adminToken, fetchAdminVideos]);

  const handleVideoQueued = useCallback((video: VideoItem) => {
    setAdminVideos((prev) => [video, ...prev.filter((v) => v.id !== video.id)]);
    if (video.status === 'ready') {
      setVideos((prev) => [video, ...prev.filter((v) => v.id !== video.id)]);
    }
  }, []);

  const handleVideoUpdated = useCallback((video: VideoItem) => {
    setAdminVideos((prev) => prev.map((v) => (v.id === video.id ? video : v)));
    setVideos((prev) => {
      const exists = prev.some((v) => v.id === video.id);
      if (video.status === 'ready') {
        return exists ? prev.map((v) => (v.id === video.id ? video : v)) : [video, ...prev];
      }
      return prev.filter((v) => v.id !== video.id);
    });
  }, []);

  const handleVideoDeleted = useCallback((videoId: string) => {
    setAdminVideos((prev) => prev.filter((v) => v.id !== videoId));
    setVideos((prev) => prev.filter((v) => v.id !== videoId));
    setBookmarks((prev) => prev.filter((id) => id !== videoId));
  }, []);

  const handleToggleBookmark = useCallback((videoId: string) => {
    setBookmarks((prev) =>
      prev.includes(videoId) ? prev.filter((id) => id !== videoId) : [videoId, ...prev]
    );
  }, []);

  const handleProgressUpdate = useCallback((videoId: string, timeSec: number) => {
    setWatchProgress((prev) => {
      const prevVal = prev[videoId] || 0;
      if (Math.abs(timeSec - prevVal) < 2) return prev;
      return {...prev, [videoId]: Math.floor(timeSec)};
    });
  }, []);

  const handleSelectVideo = useCallback(
    (video: VideoItem) => {
      navigate(`/watch/${encodeURIComponent(video.id)}`);
    },
    [navigate]
  );

  const continueWatching = useMemo(() => {
    return videos
      .filter((v) => {
        const t = watchProgress[v.id] || 0;
        return t > 5 && (v.durationSec === 0 || t < v.durationSec - 10);
      })
      .slice(0, 4);
  }, [videos, watchProgress]);

  const savedVideos = useMemo(() => {
    const byId = new Map(videos.map((v) => [v.id, v]));
    return bookmarks.map((id) => byId.get(id)).filter((v): v is VideoItem => Boolean(v));
  }, [videos, bookmarks]);

  const activeWatchVideo = useMemo(() => {
    if (route.view !== 'watch') return null;
    return (
      videos.find((v) => v.id === route.videoId) ||
      adminVideos.find((v) => v.id === route.videoId) ||
      null
    );
  }, [route, videos, adminVideos]);

  const upNextVideos = useMemo(() => {
    if (!activeWatchVideo) return [];
    return videos.filter((v) => v.id !== activeWatchVideo.id).slice(0, 8);
  }, [videos, activeWatchVideo]);

  if (route.view === 'admin') {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100">
        <AdminPanel
          settings={settings}
          authStatus={authStatus}
          authLoading={authLoading}
          adminToken={adminToken}
          adminVideos={adminVideos}
          onSettingsUpdated={setSettings}
          onAuthSuccess={handleAuthSuccess}
          onLogout={handleLogout}
          onUnauthorized={handleUnauthorized}
          onRefreshVideos={handleRefreshAdminVideos}
          onVideoQueued={handleVideoQueued}
          onVideoUpdated={handleVideoUpdated}
          onVideoDeleted={handleVideoDeleted}
          onWatchVideo={handleSelectVideo}
          onBackHome={() => {
            fetchPublicVideos();
            navigate('/');
          }}
        />
        <OfflineIndicator />
      </div>
    );
  }

  const gridClass = getGridClass(settings.theme.gridColumns);

  return (
    <div
      className="min-h-screen flex flex-col transition-colors duration-200"
      style={{backgroundColor: 'var(--app-bg)', color: 'var(--app-text)'}}
    >
      {/* Ads & verification meta tags load strictly on public routes */}
      <PublicAdInjector ads={settings.ads} />

      <header
        className="sticky top-0 z-40 h-14 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--app-bg) 88%, transparent)',
          borderColor: 'var(--app-border)',
        }}
      >
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-8 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex items-center gap-1.5 font-display text-lg font-semibold tracking-tight whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500 rounded"
              style={{color: 'var(--app-text)'}}
            >
              <span>{settings.siteName}</span>
              {settings.showBrandDot && (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{backgroundColor: 'var(--app-accent)'}}
                  aria-hidden="true"
                />
              )}
            </button>

            <nav className="hidden md:flex items-center gap-6" aria-label="Navigasi utama">
              <button
                type="button"
                onClick={() => navigate('/')}
                className="text-sm font-medium py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                style={{
                  color: route.view === 'home' ? 'var(--app-text)' : 'var(--app-muted)',
                  borderColor: route.view === 'home' ? 'var(--app-accent)' : 'transparent',
                }}
              >
                Beranda
              </button>
              <button
                type="button"
                onClick={() => navigate('/koleksi')}
                className="text-sm font-medium py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                style={{
                  color: route.view === 'collection' ? 'var(--app-text)' : 'var(--app-muted)',
                  borderColor: route.view === 'collection' ? 'var(--app-accent)' : 'transparent',
                }}
              >
                Koleksi
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
          </div>
        </div>
      </header>

      <main className="flex-1">
        {route.view === 'home' && (
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 pb-24 md:pb-14 space-y-10">
            {loadingVideos ? (
              <div className={`grid ${gridClass} gap-6`}>
                {[0, 1, 2].map((n) => (
                  <div key={n} className="space-y-2.5 animate-pulse">
                    <div className="aspect-video w-full border app-surface app-radius" />
                    <div className="h-4 w-3/4 rounded app-surface" />
                    <div className="h-3 w-1/3 rounded app-surface" />
                  </div>
                ))}
              </div>
            ) : videos.length === 0 ? (
              <div className="min-h-[58vh] flex flex-col items-center justify-center text-center gap-3">
                <Film className="w-8 h-8 opacity-40" strokeWidth={1.5} />
                <p className="text-sm" style={{color: 'var(--app-muted)'}}>
                  {settings.emptyText}
                </p>
              </div>
            ) : (
              <>
                {continueWatching.length > 0 && (
                  <section className="space-y-4">
                    <h2
                      className="text-base font-semibold tracking-tight"
                      style={{color: 'var(--app-text)'}}
                    >
                      Lanjutkan Menonton
                    </h2>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                      {continueWatching.map((video) => (
                        <VideoCard
                          key={video.id}
                          video={video}
                          progressSec={watchProgress[video.id] || 0}
                          onSelect={handleSelectVideo}
                        />
                      ))}
                    </div>
                  </section>
                )}

                <section className="space-y-4">
                  <h1
                    className="text-xl sm:text-2xl font-semibold tracking-tight"
                    style={{color: 'var(--app-text)'}}
                  >
                    {settings.homeHeading}
                  </h1>

                  <div className={`grid ${gridClass} gap-x-5 gap-y-8`}>
                    {videos.map((video) => (
                      <VideoCard
                        key={video.id}
                        video={video}
                        progressSec={watchProgress[video.id] || 0}
                        onSelect={handleSelectVideo}
                      />
                    ))}
                  </div>
                </section>
              </>
            )}
          </div>
        )}

        {route.view === 'collection' && (
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 pb-24 md:pb-14 space-y-6">
            <div className="space-y-1">
              <h1
                className="text-2xl font-semibold tracking-tight"
                style={{color: 'var(--app-text)'}}
              >
                Koleksi
              </h1>
              <p className="text-xs font-mono tabular-nums" style={{color: 'var(--app-muted)'}}>
                {savedVideos.length} tersimpan
              </p>
            </div>

            {loadingVideos ? (
              <div className={`grid ${gridClass} gap-6`}>
                {[0, 1, 2].map((n) => (
                  <div key={n} className="space-y-2.5 animate-pulse">
                    <div className="aspect-video w-full border app-surface app-radius" />
                    <div className="h-4 w-3/4 rounded app-surface" />
                  </div>
                ))}
              </div>
            ) : savedVideos.length === 0 ? (
              <div className="min-h-[45vh] flex flex-col items-center justify-center text-center gap-2.5">
                <Bookmark className="w-7 h-7 opacity-40" strokeWidth={1.5} />
                <p className="text-sm" style={{color: 'var(--app-muted)'}}>
                  Belum ada video tersimpan.
                </p>
              </div>
            ) : (
              <div className={`grid ${gridClass} gap-x-5 gap-y-8`}>
                {savedVideos.map((video) => (
                  <VideoCard
                    key={video.id}
                    video={video}
                    progressSec={watchProgress[video.id] || 0}
                    onSelect={handleSelectVideo}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {route.view === 'watch' &&
          (activeWatchVideo ? (
            <WatchView
              video={activeWatchVideo}
              upNext={upNextVideos}
              isBookmarked={bookmarks.includes(activeWatchVideo.id)}
              initialTimeSec={watchProgress[activeWatchVideo.id] || 0}
              watchProgress={watchProgress}
              onBack={() => navigate('/')}
              onSelectVideo={handleSelectVideo}
              onToggleBookmark={handleToggleBookmark}
              onProgressUpdate={handleProgressUpdate}
            />
          ) : (
            <div className="max-w-6xl mx-auto px-4 sm:px-6 min-h-[60vh] flex flex-col items-center justify-center text-center gap-4">
              <p className="text-sm" style={{color: 'var(--app-muted)'}}>
                {loadingVideos ? 'Memuat video...' : 'Video tidak ditemukan.'}
              </p>
              {!loadingVideos && (
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="min-h-[40px] px-4 app-radius app-accent-btn text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer"
                >
                  Kembali ke Beranda
                </button>
              )}
            </div>
          ))}
      </main>

      {settings.footerText && (
        <footer
          className="border-t py-6 px-4 text-center text-xs hidden md:block"
          style={{borderColor: 'var(--app-border)', color: 'var(--app-muted)'}}
        >
          {settings.footerText}
        </footer>
      )}

      {/* Mobile bottom navigation: Beranda & Koleksi only */}
      <nav
        aria-label="Navigasi seluler"
        className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t backdrop-blur-md pb-safe"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--app-bg) 92%, transparent)',
          borderColor: 'var(--app-border)',
        }}
      >
        <div className="grid grid-cols-2 h-14">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
            style={{color: route.view === 'home' ? 'var(--app-text)' : 'var(--app-muted)'}}
          >
            <Home className="w-4 h-4" />
            <span>Beranda</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/koleksi')}
            className="flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
            style={{color: route.view === 'collection' ? 'var(--app-text)' : 'var(--app-muted)'}}
          >
            <Bookmark className="w-4 h-4" />
            <span>Koleksi</span>
          </button>
        </div>
      </nav>

      <OfflineIndicator />
    </div>
  );
}
