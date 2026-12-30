export type VideoStatus = 'pending' | 'processing' | 'ready' | 'failed' | 'draft' | 'canceled';

export interface VideoItem {
  id: string;
  title: string;
  durationSec: number;
  sizeLabel: string;
  rawKey: string;
  hlsUrl: string;
  fallbackUrl?: string;
  localBlobId?: string;
  thumbnailUrl: string;
  status: VideoStatus;
  createdAt: string;
  views?: number;
  totalWatchSec?: number;
  completions?: number;
  lastViewedAt?: string;
}

export type ThemeMode = 'dark' | 'light';
export type BorderRadiusPreset = 'none' | 'sm' | 'md' | 'lg';
export type FontPreset = 'sans' | 'display' | 'mono';
export type GridColumnsPreset = 2 | 3 | 4;

export interface ThemeSettings {
  mode: ThemeMode;
  bgColor: string;
  surfaceColor: string;
  textColor: string;
  accentColor: string;
  accentTextColor: string;
  borderRadius: BorderRadiusPreset;
  fontFamily: FontPreset;
  gridColumns: GridColumnsPreset;
}

export type AdPlacement = 'head' | 'body';

export interface AdScriptEntry {
  id: string;
  name: string;
  placement: AdPlacement;
  src: string;
  async: boolean;
  dataAttrs: Record<string, string>;
  inlineCode?: string;
  enabled: boolean;
}

export interface AdSettings {
  enabled: boolean;
  monetagMetaContent: string;
  customMetaTags: Array<{id: string; name: string; content: string}>;
  scripts: AdScriptEntry[];
}

export interface SiteSettings {
  siteName: string;
  siteTagline: string;
  homeHeading: string;
  emptyText: string;
  showBrandDot: boolean;
  footerText: string;
  theme: ThemeSettings;
  ads: AdSettings;
}

export const DEFAULT_THEME_DARK: ThemeSettings = {
  mode: 'dark',
  bgColor: '#09090b',
  surfaceColor: '#18181b',
  textColor: '#f4f4f5',
  accentColor: '#f4f4f5',
  accentTextColor: '#09090b',
  borderRadius: 'md',
  fontFamily: 'sans',
  gridColumns: 3,
};

export const DEFAULT_THEME_LIGHT: ThemeSettings = {
  mode: 'light',
  bgColor: '#fafafa',
  surfaceColor: '#ffffff',
  textColor: '#09090b',
  accentColor: '#18181b',
  accentTextColor: '#fafafa',
  borderRadius: 'md',
  fontFamily: 'sans',
  gridColumns: 3,
};

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  siteName: 'Vid',
  siteTagline: 'Video Minimalis',
  homeHeading: 'Terbaru',
  emptyText: 'Belum ada video.',
  showBrandDot: true,
  footerText: '',
  theme: DEFAULT_THEME_DARK,
  ads: {
    enabled: false,
    monetagMetaContent: '',
    customMetaTags: [],
    scripts: [],
  },
};

export interface UploadJobState {
  stage: 'idle' | 'presigning' | 'uploading' | 'queuing' | 'ready' | 'failed';
  progress: number;
  videoId?: string;
  message?: string;
  error?: string;
}

export interface AdminAuthStatus {
  configured: boolean;
  authenticated: boolean;
  role: 'admin' | null;
  exp: number | null;
}

export interface QueueJob {
  id: string;
  videoId: string;
  title: string;
  stage: 'pending' | 'processing' | 'ready' | 'failed' | 'canceled';
  progress: number;
  message: string;
  enqueuedAt: string;
  updatedAt: string;
}

export interface QueueSnapshot {
  mode: 'internal' | 'external';
  goApiConnected: boolean;
  counts: {
    pending: number;
    processing: number;
    ready: number;
    failed: number;
  };
  jobs: QueueJob[];
}

export interface AnalyticsSummary {
  totalVideos: number;
  readyVideos: number;
  draftVideos: number;
  queuedVideos: number;
  failedVideos: number;
  totalViews: number;
  totalWatchSec: number;
  totalCompletions: number;
  avgWatchSec: number;
  topVideos: Array<{
    id: string;
    title: string;
    views: number;
    totalWatchSec: number;
    completions: number;
    status: VideoStatus;
  }>;
}
