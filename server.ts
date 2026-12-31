import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Session signing secret: env var when provided, random in-memory fallback otherwise.
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 8; // 8 hours

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'videos.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

function getConfiguredGoApiUrl(): string | null {
  const raw = (process.env.GO_API_URL || 'http://localhost:8080').trim().replace(/\/$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, ''));
    }
    return null;
  } catch {
    return null;
  }
}

const GO_API_URL = getConfiguredGoApiUrl();

let goHealthCache: {checkedAt: number; active: boolean} = {checkedAt: 0, active: false};

async function isGoApiActive(): Promise<boolean> {
  if (!GO_API_URL) return false;
  const now = Date.now();
  if (now - goHealthCache.checkedAt < 5000) {
    return goHealthCache.active;
  }
  try {
    const res = await fetch(`${GO_API_URL}/videos`, {
      signal: AbortSignal.timeout(700),
    });
    const active = res.ok;
    goHealthCache = {checkedAt: now, active};
    return active;
  } catch {
    goHealthCache = {checkedAt: now, active: false};
    return false;
  }
}

interface GoApiVideo {
  id: string;
  title: string;
  raw_key?: string;
  hls_url?: string | null;
  status?: string;
  created_at?: string;
}

function mapGoVideo(g: GoApiVideo, existingById: Map<string, ServerVideo>): ServerVideo {
  const prev = existingById.get(g.id);
  const safeHls =
    typeof g.hls_url === 'string' && g.hls_url && g.status === 'ready'
      ? `/api/videos/${encodeURIComponent(g.id)}/hls`
      : '';
  return {
    id: g.id,
    title: g.title || 'Tanpa Judul',
    durationSec: prev?.durationSec ?? 0,
    sizeLabel: prev?.sizeLabel ?? '—',
    rawKey: g.raw_key || `raw/${g.id}.mp4`,
    hlsUrl: safeHls,
    localBlobId: prev?.localBlobId,
    thumbnailUrl: prev?.thumbnailUrl ?? '',
    status:
      typeof g.status === 'string' && ALLOWED_STATUSES.has(g.status)
        ? (g.status as VideoStatus)
        : 'ready',
    createdAt: g.created_at || prev?.createdAt || new Date().toISOString(),
    views: prev?.views ?? 0,
    lastViewedAt: prev?.lastViewedAt,
  };
}

async function getMergedCatalog(): Promise<ServerVideo[]> {
  if (!GO_API_URL || !(await isGoApiActive())) return catalog;
  try {
    const goRes = await fetch(`${GO_API_URL}/videos?status=all`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!goRes.ok) return catalog;
    const data = (await goRes.json()) as GoApiVideo[];
    if (!Array.isArray(data)) return catalog;
    const byId = new Map(catalog.map((v) => [v.id, v]));
    const remote = data.map((item) => mapGoVideo(item, byId));
    const remoteIds = new Set(remote.map((v) => v.id));
    return [...remote, ...catalog.filter((v) => !remoteIds.has(v.id))];
  } catch {
    goHealthCache = {checkedAt: Date.now(), active: false};
    return catalog;
  }
}

async function ensureReadyCatalogVideo(id: string): Promise<ServerVideo | null> {
  const existing = catalog.find((v) => v.id === id);
  if (existing?.status === 'ready') return existing;
  if (!GO_API_URL || !(await isGoApiActive())) return null;
  try {
    const goRes = await fetch(`${GO_API_URL}/videos/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!goRes.ok) return null;
    const data = (await goRes.json()) as GoApiVideo;
    const mapped = mapGoVideo(data, existing ? new Map([[id, existing]]) : new Map());
    if (mapped.status !== 'ready') return null;
    catalog = existing
      ? catalog.map((v) => (v.id === id ? mapped : v))
      : [...catalog, mapped];
    saveCatalog(catalog);
    return mapped;
  } catch {
    goHealthCache = {checkedAt: Date.now(), active: false};
    return null;
  }
}

type ThemeMode = 'dark' | 'light';
type BorderRadiusPreset = 'none' | 'sm' | 'md' | 'lg';
type FontPreset = 'sans' | 'display' | 'mono';
type GridColumnsPreset = 2 | 3 | 4;

interface ThemeSettings {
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

interface AdScriptEntry {
  id: string;
  name: string;
  placement: 'head' | 'body';
  src: string;
  async: boolean;
  dataAttrs: Record<string, string>;
  inlineCode?: string;
  enabled: boolean;
}

interface AdSettings {
  enabled: boolean;
  monetagMetaContent: string;
  customMetaTags: Array<{id: string; name: string; content: string}>;
  scripts: AdScriptEntry[];
}

interface SiteSettings {
  siteName: string;
  siteTagline: string;
  homeHeading: string;
  emptyText: string;
  showBrandDot: boolean;
  footerText: string;
  theme: ThemeSettings;
  ads: AdSettings;
}

const DEFAULT_THEME: ThemeSettings = {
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

const DEFAULT_SETTINGS: SiteSettings = {
  siteName: 'Vid',
  siteTagline: 'Video',
  homeHeading: 'Terbaru',
  emptyText: 'Belum ada video.',
  showBrandDot: true,
  footerText: '',
  theme: DEFAULT_THEME,
  ads: {
    enabled: false,
    monetagMetaContent: '',
    customMetaTags: [],
    scripts: [],
  },
};

function sanitizeHexColor(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim().toLowerCase();
  }
  return fallback;
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeTheme(raw: unknown, fallback: ThemeSettings): ThemeSettings {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Partial<ThemeSettings>;
  const mode: ThemeMode = t.mode === 'light' ? 'light' : t.mode === 'dark' ? 'dark' : fallback.mode;
  const borderRadius: BorderRadiusPreset =
    t.borderRadius === 'none' || t.borderRadius === 'sm' || t.borderRadius === 'md' || t.borderRadius === 'lg'
      ? t.borderRadius
      : fallback.borderRadius;
  const fontFamily: FontPreset =
    t.fontFamily === 'sans' || t.fontFamily === 'display' || t.fontFamily === 'mono'
      ? t.fontFamily
      : fallback.fontFamily;
  const gridColumns: GridColumnsPreset =
    t.gridColumns === 2 || t.gridColumns === 3 || t.gridColumns === 4
      ? t.gridColumns
      : fallback.gridColumns;

  return {
    mode,
    bgColor: sanitizeHexColor(t.bgColor, fallback.bgColor),
    surfaceColor: sanitizeHexColor(t.surfaceColor, fallback.surfaceColor),
    textColor: sanitizeHexColor(t.textColor, fallback.textColor),
    accentColor: sanitizeHexColor(t.accentColor, fallback.accentColor),
    accentTextColor: sanitizeHexColor(t.accentTextColor, fallback.accentTextColor),
    borderRadius,
    fontFamily,
    gridColumns,
  };
}

function sanitizeAds(raw: unknown, fallback: AdSettings): AdSettings {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Partial<AdSettings>;
  const enabled = typeof a.enabled === 'boolean' ? a.enabled : fallback.enabled;
  const monetagMetaContent =
    typeof a.monetagMetaContent === 'string'
      ? a.monetagMetaContent.trim().replace(/[\r\n"<>]/g, '').slice(0, 200)
      : fallback.monetagMetaContent;

  const customMetaTags: Array<{id: string; name: string; content: string}> = [];
  if (Array.isArray(a.customMetaTags)) {
    for (const item of a.customMetaTags.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const m = item as {id?: unknown; name?: unknown; content?: unknown};
      const name =
        typeof m.name === 'string'
          ? m.name.trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 80)
          : '';
      const content =
        typeof m.content === 'string'
          ? m.content.trim().replace(/[\r\n"<>]/g, '').slice(0, 300)
          : '';
      if (!name || !content) continue;
      customMetaTags.push({
        id: typeof m.id === 'string' && m.id.trim() ? m.id.trim().slice(0, 64) : crypto.randomUUID(),
        name,
        content,
      });
    }
  } else {
    customMetaTags.push(...fallback.customMetaTags);
  }

  const scripts: AdScriptEntry[] = [];
  if (Array.isArray(a.scripts)) {
    for (const item of a.scripts.slice(0, 15)) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Partial<AdScriptEntry>;
      const rawSrc = typeof s.src === 'string' ? s.src.trim() : '';
      const src = rawSrc ? sanitizeSafeMediaUrl(rawSrc, false) || '' : '';
      const inlineCode =
        !src && typeof s.inlineCode === 'string' ? s.inlineCode.trim().slice(0, 12000) : '';
      if (!src && !inlineCode) continue;

      const dataAttrs: Record<string, string> = {};
      if (s.dataAttrs && typeof s.dataAttrs === 'object') {
        for (const [k, v] of Object.entries(s.dataAttrs)) {
          if (/^data-[a-z0-9-]+$/i.test(k) && typeof v === 'string') {
            dataAttrs[k.toLowerCase()] = v.trim().slice(0, 200);
          }
        }
      }

      scripts.push({
        id: typeof s.id === 'string' && s.id.trim() ? s.id.trim().slice(0, 64) : crypto.randomUUID(),
        name:
          typeof s.name === 'string' && s.name.trim()
            ? s.name.trim().slice(0, 80)
            : 'Script Iklan',
        placement: s.placement === 'body' ? 'body' : 'head',
        src,
        async: typeof s.async === 'boolean' ? s.async : Boolean(src),
        dataAttrs,
        inlineCode: inlineCode || undefined,
        enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
      });
    }
  } else {
    scripts.push(...fallback.scripts);
  }

  return {
    enabled,
    monetagMetaContent,
    customMetaTags,
    scripts,
  };
}

function mergeSettings(raw: Partial<SiteSettings>, base: SiteSettings): SiteSettings {
  return {
    siteName:
      typeof raw.siteName === 'string' && raw.siteName.trim()
        ? raw.siteName.trim().slice(0, 40)
        : base.siteName,
    siteTagline:
      typeof raw.siteTagline === 'string' && raw.siteTagline.trim()
        ? raw.siteTagline.trim().slice(0, 80)
        : base.siteTagline,
    homeHeading:
      typeof raw.homeHeading === 'string' && raw.homeHeading.trim()
        ? raw.homeHeading.trim().slice(0, 40)
        : base.homeHeading,
    emptyText:
      typeof raw.emptyText === 'string' && raw.emptyText.trim()
        ? raw.emptyText.trim().slice(0, 80)
        : base.emptyText,
    showBrandDot: typeof raw.showBrandDot === 'boolean' ? raw.showBrandDot : base.showBrandDot,
    footerText: typeof raw.footerText === 'string' ? raw.footerText.trim().slice(0, 120) : base.footerText,
    theme: raw.theme !== undefined ? sanitizeTheme(raw.theme, base.theme) : base.theme,
    ads: raw.ads !== undefined ? sanitizeAds(raw.ads, base.ads) : base.ads,
  };
}

function loadSettings(): SiteSettings {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return {...DEFAULT_SETTINGS};
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Partial<SiteSettings>;
    return mergeSettings(raw, DEFAULT_SETTINGS);
  } catch {
    return {...DEFAULT_SETTINGS};
  }
}

function saveSettings(next: SiteSettings) {
  ensureDataDir();
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), {encoding: 'utf8', mode: 0o600});
}

let siteSettings: SiteSettings = loadSettings();

const ALLOWED_STATUSES = new Set(['pending', 'processing', 'ready', 'failed', 'draft', 'canceled']);
type VideoStatus = 'pending' | 'processing' | 'ready' | 'failed' | 'draft' | 'canceled';

interface ServerVideo {
  id: string;
  title: string;
  durationSec: number;
  sizeLabel: string;
  rawKey: string;
  hlsUrl: string;
  localBlobId?: string;
  thumbnailUrl: string;
  status: VideoStatus;
  createdAt: string;
  views: number;
  lastViewedAt?: string;
}

interface QueueJob {
  id: string;
  videoId: string;
  title: string;
  stage: 'pending' | 'processing' | 'ready' | 'failed' | 'canceled';
  progress: number;
  message: string;
  enqueuedAt: string;
  updatedAt: string;
}

interface TokenPayload {
  sub: string;
  role: 'admin';
  jti: string;
  exp: number;
}

const revokedTokens = new Set<string>();
const loginAttempts = new Map<string, {count: number; resetAt: number}>();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, {recursive: true, mode: 0o700});
  }
}

function getEnvAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || '').trim();
}

function verifyEnvPassword(password: string, envPass: string): boolean {
  const a = crypto.createHash('sha256').update(password).digest();
  const b = crypto.createHash('sha256').update(envPass).digest();
  return crypto.timingSafeEqual(a, b);
}

function signToken(payload: TokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    if (
      parsed.role !== 'admin' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now() ||
      typeof parsed.jti !== 'string' ||
      revokedTokens.has(parsed.jti)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function checkRateLimit(ip: string, maxRequests = 12, windowMs = 60_000): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(ip, {count: 1, resetAt: now + windowMs});
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

function sanitizeSafeMediaUrl(url: string, allowEmpty = true): string | null {
  const trimmed = url.trim();
  if (!trimmed) return allowEmpty ? '' : null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

// No dummy data: catalog starts completely empty.
function normalizeVideo(raw: Partial<ServerVideo>): ServerVideo {
  return {
    id: String(raw.id || crypto.randomUUID()),
    title: String(raw.title || 'Tanpa Judul'),
    durationSec: typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) ? raw.durationSec : 0,
    sizeLabel: typeof raw.sizeLabel === 'string' && raw.sizeLabel ? raw.sizeLabel : '—',
    rawKey: typeof raw.rawKey === 'string' ? raw.rawKey : `raw/${raw.id || 'video'}.mp4`,
    hlsUrl: typeof raw.hlsUrl === 'string' ? raw.hlsUrl : '',
    localBlobId: typeof raw.localBlobId === 'string' ? raw.localBlobId : undefined,
    thumbnailUrl: typeof raw.thumbnailUrl === 'string' ? raw.thumbnailUrl : '',
    status:
      typeof raw.status === 'string' && ALLOWED_STATUSES.has(raw.status)
        ? (raw.status as VideoStatus)
        : 'ready',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    views: typeof raw.views === 'number' && Number.isFinite(raw.views) && raw.views >= 0 ? Math.floor(raw.views) : 0,
    lastViewedAt: typeof raw.lastViewedAt === 'string' ? raw.lastViewedAt : undefined,
  };
}

function loadCatalog(): ServerVideo[] {
  try {
    if (!fs.existsSync(CATALOG_FILE)) {
      return [];
    }
    const raw = fs.readFileSync(CATALOG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((item) => normalizeVideo(item as Partial<ServerVideo>)) : [];
  } catch {
    return [];
  }
}

function saveCatalog(items: ServerVideo[]) {
  ensureDataDir();
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(items, null, 2), {encoding: 'utf8', mode: 0o600});
}

let catalog: ServerVideo[] = loadCatalog();

// In-process async job queue mirroring worker stages (pending -> processing -> ready/failed).
const queueJobs: QueueJob[] = [];
let activeQueueTimer = false;

function updateVideoStatus(videoId: string, status: VideoStatus) {
  let changed = false;
  catalog = catalog.map((v) => {
    if (v.id === videoId && v.status !== status) {
      changed = true;
      return {...v, status};
    }
    return v;
  });
  if (changed) saveCatalog(catalog);
}

function runQueueWorker() {
  if (activeQueueTimer) return;
  const nextJob = queueJobs.find((j) => j.stage === 'pending');
  if (!nextJob) return;

  activeQueueTimer = true;
  nextJob.stage = 'processing';
  nextJob.progress = 15;
  nextJob.message = 'Memproses berkas video...';
  nextJob.updatedAt = new Date().toISOString();
  updateVideoStatus(nextJob.videoId, 'processing');

  const steps = [
    {delay: 700, progress: 45, message: 'Memeriksa metadata & thumbnail...'},
    {delay: 700, progress: 78, message: 'Menyiapkan pemutaran adaptif...'},
    {delay: 650, progress: 100, message: 'Selesai diproses dan tayang.'},
  ];

  let idx = 0;
  const advance = () => {
    if (nextJob.stage === 'canceled') {
      activeQueueTimer = false;
      runQueueWorker();
      return;
    }
    const stillExists = catalog.some((v) => v.id === nextJob.videoId);
    if (!stillExists) {
      nextJob.stage = 'failed';
      nextJob.progress = 0;
      nextJob.message = 'Video dihapus saat dalam antrean.';
      nextJob.updatedAt = new Date().toISOString();
      activeQueueTimer = false;
      runQueueWorker();
      return;
    }

    const step = steps[idx];
    nextJob.progress = step.progress;
    nextJob.message = step.message;
    nextJob.updatedAt = new Date().toISOString();

    if (idx === steps.length - 1) {
      nextJob.stage = 'ready';
      updateVideoStatus(nextJob.videoId, 'ready');
      activeQueueTimer = false;
      runQueueWorker();
      return;
    }

    idx += 1;
    setTimeout(advance, step.delay);
  };

  setTimeout(advance, steps[0].delay);
}

function enqueueVideoJob(video: ServerVideo): QueueJob {
  const now = new Date().toISOString();
  const job: QueueJob = {
    id: crypto.randomUUID(),
    videoId: video.id,
    title: video.title,
    stage: 'pending',
    progress: 0,
    message: 'Menunggu giliran di antrean...',
    enqueuedAt: now,
    updatedAt: now,
  };
  queueJobs.unshift(job);
  if (queueJobs.length > 30) {
    queueJobs.length = 30;
  }

  updateVideoStatus(video.id, 'pending');
  setTimeout(runQueueWorker, 300);
  return job;
}

function cancelVideoJob(videoId: string): boolean {
  const job = queueJobs.find((j) => j.videoId === videoId && (j.stage === 'pending' || j.stage === 'processing'));
  if (job) {
    job.stage = 'canceled';
    job.progress = 0;
    job.message = 'Pemrosesan dibatalkan.';
    job.updatedAt = new Date().toISOString();
  }
  updateVideoStatus(videoId, 'canceled');
  if (job?.stage === 'canceled' && activeQueueTimer) {
    activeQueueTimer = false;
    setTimeout(runQueueWorker, 0);
  }
  return Boolean(job);
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({error: 'Akses ditolak.'});
    return;
  }
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({error: 'Sesi tidak valid atau sudah berakhir.'});
    return;
  }
  (req as Request & {admin?: TokenPayload}).admin = payload;
  next();
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({limit: '2mb'}));

  app.get('/api/auth/status', (req: Request, res: Response) => {
    const envSet = Boolean(getEnvAdminPassword());
    const token = extractBearerToken(req);
    const payload = token ? verifyToken(token) : null;

    res.json({
      configured: envSet,
      authenticated: Boolean(payload),
      role: payload ? payload.role : null,
      exp: payload ? payload.exp : null,
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(ip, 12, 60_000)) {
      res.status(429).json({error: 'Terlalu banyak percobaan login. Tunggu sebentar.'});
      return;
    }

    const envPass = getEnvAdminPassword();
    if (!envPass) {
      res.status(503).json({
        error: 'ADMIN_PASSWORD belum diatur di .env / Secrets. Atur lalu restart server.',
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) {
      res.status(400).json({error: 'Masukkan kata sandi.'});
      return;
    }

    if (!verifyEnvPassword(password, envPass)) {
      res.status(401).json({error: 'Kata sandi salah.'});
      return;
    }

    const payload: TokenPayload = {
      sub: 'admin',
      role: 'admin',
      jti: crypto.randomUUID(),
      exp: Date.now() + TOKEN_TTL_MS,
    };

    res.json({
      token: signToken(payload),
      role: 'admin',
      exp: payload.exp,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const payload = token ? verifyToken(token) : null;
    if (payload) {
      revokedTokens.add(payload.jti);
    }
    res.json({ok: true});
  });

  // Public site settings (editable via /admin)
  app.get('/api/settings', (_req: Request, res: Response) => {
    res.json(siteSettings);
  });

  app.patch('/api/admin/settings', requireAdmin, (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Partial<SiteSettings>;
    if (body.siteName !== undefined && (typeof body.siteName !== 'string' || !body.siteName.trim())) {
      res.status(400).json({error: 'Nama situs wajib diisi (1–40 karakter).'});
      return;
    }
    siteSettings = mergeSettings(body, siteSettings);
    saveSettings(siteSettings);
    res.json(siteSettings);
  });

  // Public catalog (no auth required) — automatically reads from Go API when reachable
  app.get('/api/videos', async (_req: Request, res: Response) => {
    if (GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos`, {signal: AbortSignal.timeout(2500)});
        if (goRes.ok) {
          const data = (await goRes.json()) as GoApiVideo[];
          if (Array.isArray(data)) {
            const byId = new Map(catalog.map((v) => [v.id, v]));
            const remote = data.map((item) => mapGoVideo(item, byId));
            const remoteById = new Map(remote.map((v) => [v.id, v]));
            const localReady = catalog.filter((v) => v.status === 'ready' && !remoteById.has(v.id));
            res.json([...remote, ...localReady]);
            return;
          }
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }
    const published = catalog.filter((v) => v.status === 'ready');
    res.json(published);
  });

  app.get('/api/videos/:id/hls', async (req: Request, res: Response) => {
    if (!GO_API_URL) {
      res.status(503).json({error: 'API Go tidak tersedia.'});
      return;
    }
    try {
      const goRes = await fetch(`${GO_API_URL}/videos/${encodeURIComponent(req.params.id)}/hls`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!goRes.ok) {
        res.status(goRes.status).json({error: 'Playlist HLS tidak tersedia.'});
        return;
      }
      const playlist = await goRes.text();
      const storageUrl = process.env.PUBLIC_S3_URL || process.env.S3_ENDPOINT || '';
      const storageBucket = process.env.S3_BUCKET || '';
      let storageOrigin = '';
      try {
        storageOrigin = new URL(storageUrl).origin;
      } catch {
        storageOrigin = '';
      }
      const id = encodeURIComponent(req.params.id);
      const body = playlist
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) return line;
          try {
            const parsed = new URL(trimmed);
            const pathPrefix = `/${storageBucket}/`;
            if (
              storageOrigin &&
              parsed.origin === storageOrigin &&
              storageBucket &&
              parsed.pathname.startsWith(pathPrefix)
            ) {
              return `/api/videos/${id}/hls-proxy?url=${encodeURIComponent(trimmed)}`;
            }
          } catch {
            // Keep relative playlist entries unchanged.
          }
          return line;
        })
        .join('\n');
      res
        .status(200)
        .set('Content-Type', 'application/vnd.apple.mpegurl')
        .set('Cache-Control', 'no-store')
        .send(body);
    } catch {
      res.status(503).json({error: 'API Go tidak tersedia.'});
    }
  });

  app.get('/api/videos/:id/hls-proxy', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const storageUrl = process.env.PUBLIC_S3_URL || process.env.S3_ENDPOINT || '';
    const storageBucket = process.env.S3_BUCKET || '';
    try {
      const parsed = new URL(rawUrl);
      const configured = new URL(storageUrl);
      const pathPrefix = `/${storageBucket}/`;
      if (
        parsed.origin !== configured.origin ||
        !storageBucket ||
        !parsed.pathname.startsWith(pathPrefix)
      ) {
        res.status(400).json({error: 'URL media tidak valid.'});
        return;
      }
      const upstream = await fetch(parsed, {
        headers: typeof req.headers.range === 'string' ? {Range: req.headers.range} : undefined,
        signal: AbortSignal.timeout(10000),
      });
      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status).json({error: 'Segmen video tidak tersedia.'});
        return;
      }
      const contentType = upstream.headers.get('content-type');
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');
      const etag = upstream.headers.get('etag');
      const lastModified = upstream.headers.get('last-modified');
      if (contentType) res.set('Content-Type', contentType);
      if (contentLength) res.set('Content-Length', contentLength);
      if (contentRange) res.set('Content-Range', contentRange);
      if (acceptRanges) res.set('Accept-Ranges', acceptRanges);
      if (etag) res.set('ETag', etag);
      if (lastModified) res.set('Last-Modified', lastModified);
      res.set('Cache-Control', 'public, max-age=3600');
      res.status(upstream.status).send(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      res.status(503).json({error: 'Segmen video tidak dapat dijangkau.'});
    }
  });

  // Public analytics tracking (minimal, real counters)
  app.post('/api/videos/:id/view', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    const id = req.params.id;
    if (!checkRateLimit(`view:${ip}:${id}`, 20, 60_000)) {
      res.status(429).json({error: 'Terlalu banyak permintaan.'});
      return;
    }
    const video = await ensureReadyCatalogVideo(id);
    if (!video) {
      res.status(404).json({error: 'Video tidak ditemukan.'});
      return;
    }
    const idx = catalog.findIndex((v) => v.id === id && v.status === 'ready');
    if (idx === -1) {
      res.status(404).json({error: 'Video tidak ditemukan.'});
      return;
    }
    const updated: ServerVideo = {
      ...catalog[idx],
      views: (catalog[idx].views || 0) + 1,
      lastViewedAt: new Date().toISOString(),
    };
    catalog = catalog.map((v, i) => (i === idx ? updated : v));
    saveCatalog(catalog);
    res.json({ok: true, views: updated.views});
  });

  // Admin endpoints (hidden behind /admin & protected by Bearer token)
  app.get('/api/admin/videos', requireAdmin, async (_req: Request, res: Response) => {
    if (GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos?status=all`, {
          signal: AbortSignal.timeout(2500),
        });
        if (goRes.ok) {
          const data = (await goRes.json()) as GoApiVideo[];
          if (Array.isArray(data)) {
            const byId = new Map(catalog.map((v) => [v.id, v]));
            const remote = data.map((item) => mapGoVideo(item, byId));
            const remoteIds = new Set(remote.map((v) => v.id));
            const localOnly = catalog.filter((v) => !remoteIds.has(v.id));
            res.json([...remote, ...localOnly]);
            return;
          }
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }
    res.json(catalog);
  });

  app.get('/api/admin/queue', requireAdmin, async (_req: Request, res: Response) => {
    const goActive = await isGoApiActive();
    let queueCatalog = catalog;
    let remoteIds = new Set<string>();
    if (goActive && GO_API_URL) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos?status=all`, {
          signal: AbortSignal.timeout(2500),
        });
        if (goRes.ok) {
          const data = (await goRes.json()) as GoApiVideo[];
          if (Array.isArray(data)) {
            const byId = new Map(catalog.map((v) => [v.id, v]));
            const remote = data.map((item) => mapGoVideo(item, byId));
            remoteIds = new Set(remote.map((v) => v.id));
            queueCatalog = [...remote, ...catalog.filter((v) => !remoteIds.has(v.id))];
          }
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }
    const counts = {
      pending: queueCatalog.filter((v) => v.status === 'pending').length,
      processing: queueCatalog.filter((v) => v.status === 'processing').length,
      ready: queueCatalog.filter((v) => v.status === 'ready').length,
      failed: queueCatalog.filter((v) => v.status === 'failed').length,
    };
    const externalJobs: QueueJob[] = [];
    if (goActive && GO_API_URL) {
      for (const video of queueCatalog) {
        if (
          !remoteIds.has(video.id) ||
          (video.status !== 'pending' && video.status !== 'processing' && video.status !== 'canceled')
        ) {
          continue;
        }
        let progress = video.status === 'pending' ? 0 : 10;
        let message = video.status === 'pending' ? 'Menunggu worker...' : 'Worker memproses video...';
        try {
          const progressRes = await fetch(
            `${GO_API_URL}/videos/${encodeURIComponent(video.id)}/progress`,
            {signal: AbortSignal.timeout(1200)}
          );
          if (progressRes.ok) {
            const data = (await progressRes.json()) as {
              progress?: number;
              message?: string;
            };
            if (typeof data.progress === 'number') progress = Math.max(0, Math.min(100, data.progress));
            if (typeof data.message === 'string') message = data.message;
          }
        } catch {
          // Keep the default stage progress when Redis/Go progress is temporarily unavailable.
        }
        externalJobs.push({
          id: `external-${video.id}`,
          videoId: video.id,
          title: video.title,
          stage: video.status,
          progress,
          message,
          enqueuedAt: video.createdAt,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    res.json({
      mode: goActive ? 'external' : 'internal',
      goApiConnected: goActive,
      counts,
      jobs: goActive ? [...externalJobs, ...queueJobs] : queueJobs,
    });
  });

  app.get('/api/admin/analytics', requireAdmin, async (_req: Request, res: Response) => {
    const analyticsCatalog = await getMergedCatalog();
    const totalWatch = analyticsCatalog.reduce((sum, v) => sum + (v.views || 0), 0);
    const videos = [...analyticsCatalog]
      .sort((a, b) => (b.views || 0) - (a.views || 0) || a.title.localeCompare(b.title))
      .map((v) => ({
        id: v.id,
        title: v.title,
        watch: v.views || 0,
      }));

    res.json({totalWatch, videos});
  });

  app.post('/api/admin/videos/upload-url', requireAdmin, async (req: Request, res: Response) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > 200) {
      res.status(400).json({error: 'Judul video wajib diisi (maksimal 200 karakter).'});
      return;
    }
    if (GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos/upload-url`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({title}),
          signal: AbortSignal.timeout(4000),
        });
        if (goRes.ok) {
          const data = await goRes.json();
          res.json(data);
          return;
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }
    const videoId = crypto.randomUUID();
    const rawKey = `raw/${videoId}.mp4`;
    res.json({
      video_id: videoId,
      raw_key: rawKey,
      upload_url: `http://localhost:9000/videos/${rawKey}?X-Amz-Expires=900`,
    });
  });

  app.post('/api/admin/videos', requireAdmin, async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
    if (!title) {
      res.status(400).json({error: 'Judul video wajib diisi.'});
      return;
    }

    const shouldEnqueue = Boolean(body.enqueue);
    const status: VideoStatus = shouldEnqueue
      ? 'pending'
      : typeof body.status === 'string' && ALLOWED_STATUSES.has(body.status)
        ? (body.status as VideoStatus)
        : 'ready';
    const durationSec =
      typeof body.durationSec === 'number' && Number.isFinite(body.durationSec) && body.durationSec >= 0
        ? Math.min(86400, Math.round(body.durationSec))
        : 0;
    const sizeLabel =
      typeof body.sizeLabel === 'string' && body.sizeLabel.trim()
        ? body.sizeLabel.trim().slice(0, 40)
        : '—';

    const hlsUrl = sanitizeSafeMediaUrl(typeof body.hlsUrl === 'string' ? body.hlsUrl : '', true);
    if (hlsUrl === null) {
      res.status(400).json({error: 'URL HLS tidak valid.'});
      return;
    }

    const rawThumb = typeof body.thumbnailUrl === 'string' ? body.thumbnailUrl : '';
    const thumbnailUrl =
      rawThumb.startsWith('data:image/jpeg;base64,') && rawThumb.length <= 500_000
        ? rawThumb
        : sanitizeSafeMediaUrl(rawThumb, true) || '';

    const id =
      typeof body.id === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(body.id)
        ? body.id
        : crypto.randomUUID();
    const rawKey =
      typeof body.rawKey === 'string' && body.rawKey.startsWith('raw/') && !body.rawKey.includes('..')
        ? body.rawKey.slice(0, 160)
        : `raw/${id}.mp4`;

    const newVideo: ServerVideo = {
      id,
      title,
      durationSec,
      sizeLabel,
      rawKey,
      hlsUrl,
      localBlobId:
        typeof body.localBlobId === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(body.localBlobId)
          ? body.localBlobId
          : undefined,
      thumbnailUrl,
      status,
      createdAt: new Date().toISOString(),
      views: 0,
    };

    let createdVideo = newVideo;
    if (shouldEnqueue && GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos/${encodeURIComponent(id)}/process`, {
          method: 'POST',
          signal: AbortSignal.timeout(4000),
        });
        if (goRes.ok) {
          createdVideo = {...newVideo, status: 'processing'};
        } else {
          goHealthCache = {checkedAt: Date.now(), active: false};
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }

    catalog = [createdVideo, ...catalog.filter((v) => v.id !== createdVideo.id)];
    saveCatalog(catalog);
    if (shouldEnqueue && createdVideo.status === 'pending') {
      enqueueVideoJob(createdVideo);
    }
    res.status(201).json(createdVideo);
  });

  app.post('/api/admin/videos/:id/requeue', requireAdmin, async (req: Request, res: Response) => {
    const id = req.params.id;
    if (GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos/${encodeURIComponent(id)}/process`, {
          method: 'POST',
          signal: AbortSignal.timeout(4000),
        });

        if (goRes.ok) {
          const existing = catalog.find((v) => v.id === id);
          if (existing) {
            updateVideoStatus(id, 'processing');
          }
          res.json({
            video: existing ? {...existing, status: 'processing'} : {id, status: 'processing'},
            remote: true,
          });
          return;
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }
    const video = catalog.find((v) => v.id === id);
    if (!video) {
      res.status(404).json({error: 'Video tidak ditemukan.'});
      return;
    }
    const job = enqueueVideoJob(video);
    const updated = catalog.find((v) => v.id === id) || video;
    res.json({video: updated, job});
  });

  app.post('/api/admin/videos/:id/cancel', requireAdmin, async (req: Request, res: Response) => {
    const id = req.params.id;
    if (GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos/${encodeURIComponent(id)}/cancel`, {
          method: 'POST',
          signal: AbortSignal.timeout(4000),
        });
        if (goRes.ok) {
          updateVideoStatus(id, 'canceled');
          res.json({ok: true, id, remote: true});
          return;
        }
        if (goRes.status === 409) {
          res.status(409).json({error: 'Video tidak sedang diproses.'});
          return;
        }
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
      }
    }
    const video = catalog.find((v) => v.id === id);
    if (!video) {
      res.status(404).json({error: 'Video tidak ditemukan.'});
      return;
    }
    cancelVideoJob(id);
    res.json({ok: true, id, remote: false});
  });

  app.patch('/api/admin/videos/:id', requireAdmin, (req: Request, res: Response) => {
    const id = req.params.id;
    const idx = catalog.findIndex((v) => v.id === id);
    if (idx === -1) {
      res.status(404).json({error: 'Video tidak ditemukan.'});
      return;
    }

    const current = catalog[idx];
    const body = req.body ?? {};
    const updated: ServerVideo = {
      ...current,
      title:
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim().slice(0, 200)
          : current.title,
      status:
        typeof body.status === 'string' && ALLOWED_STATUSES.has(body.status)
          ? (body.status as VideoStatus)
          : current.status,
    };

    catalog = catalog.map((v, i) => (i === idx ? updated : v));
    saveCatalog(catalog);
    res.json(updated);
  });

  app.delete('/api/admin/videos/:id', requireAdmin, async (req: Request, res: Response) => {
    const id = req.params.id;
    let deletedRemote = false;
    let remoteDeleteFailed = false;
    if (GO_API_URL && (await isGoApiActive())) {
      try {
        const goRes = await fetch(`${GO_API_URL}/videos/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          signal: AbortSignal.timeout(4000),
        });
        deletedRemote = goRes.ok;
        remoteDeleteFailed = !goRes.ok && goRes.status !== 404;
      } catch {
        goHealthCache = {checkedAt: Date.now(), active: false};
        remoteDeleteFailed = true;
      }
    }
    if (remoteDeleteFailed) {
      res.status(503).json({error: 'API Go tidak tersedia atau gagal menghapus object storage.'});
      return;
    }
    const exists = catalog.some((v) => v.id === id);
    if (!exists && !deletedRemote) {
      res.status(404).json({error: 'Video tidak ditemukan.'});
      return;
    }
    catalog = catalog.filter((v) => v.id !== id);
    saveCatalog(catalog);
    res.json({ok: true, id});
  });

  if (!IS_PROD) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, {index: false}));
    app.get('*', (req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      try {
        let html = fs.readFileSync(indexPath, 'utf8');
        const fullTitle = escapeHtmlAttr(`${siteSettings.siteName} — ${siteSettings.siteTagline}`);
        html = html.replace(/<title>.*?<\/title>/i, `<title>${fullTitle}</title>`);
        html = html.replace(
          /<meta name="theme-color" content="[^"]*"\s*\/?>/i,
          `<meta name="theme-color" content="${escapeHtmlAttr(siteSettings.theme.bgColor)}" />`
        );

        // Inject verification meta tags server-side on public pages only (never /admin)
        if (!req.path.startsWith('/admin')) {
          const metaInjections: string[] = [];
          if (siteSettings.ads.monetagMetaContent) {
            metaInjections.push(
              `<meta name="monetag" content="${escapeHtmlAttr(siteSettings.ads.monetagMetaContent)}" />`
            );
          }
          for (const tag of siteSettings.ads.customMetaTags) {
            metaInjections.push(
              `<meta name="${escapeHtmlAttr(tag.name)}" content="${escapeHtmlAttr(tag.content)}" />`
            );
          }
          if (metaInjections.length > 0) {
            html = html.replace('</head>', `    ${metaInjections.join('\n    ')}\n  </head>`);
          }
        }
        res.type('html').send(html);
      } catch {
        res.sendFile(indexPath);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`${siteSettings.siteName} server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
