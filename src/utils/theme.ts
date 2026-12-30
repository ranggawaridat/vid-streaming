import type {
  AdScriptEntry,
  BorderRadiusPreset,
  FontPreset,
  ThemeSettings,
} from '../types/vod';
import {DEFAULT_THEME_DARK, DEFAULT_THEME_LIGHT} from '../types/vod';

export interface ThemePreset {
  id: string;
  label: string;
  theme: ThemeSettings;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'monochrome-dark',
    label: 'Obsidian',
    theme: DEFAULT_THEME_DARK,
  },
  {
    id: 'monochrome-light',
    label: 'Kertas',
    theme: DEFAULT_THEME_LIGHT,
  },
  {
    id: 'slate-indigo',
    label: 'Indigo',
    theme: {
      mode: 'dark',
      bgColor: '#0b0f19',
      surfaceColor: '#131a2a',
      textColor: '#f1f5f9',
      accentColor: '#6366f1',
      accentTextColor: '#ffffff',
      borderRadius: 'md',
      fontFamily: 'sans',
      gridColumns: 3,
    },
  },
  {
    id: 'forest-emerald',
    label: 'Emerald',
    theme: {
      mode: 'dark',
      bgColor: '#090f0c',
      surfaceColor: '#111c16',
      textColor: '#ecfdf5',
      accentColor: '#10b981',
      accentTextColor: '#052e16',
      borderRadius: 'md',
      fontFamily: 'sans',
      gridColumns: 3,
    },
  },
  {
    id: 'warm-amber',
    label: 'Amber',
    theme: {
      mode: 'dark',
      bgColor: '#0f0c09',
      surfaceColor: '#1c1611',
      textColor: '#fef3c7',
      accentColor: '#f59e0b',
      accentTextColor: '#1c1003',
      borderRadius: 'sm',
      fontFamily: 'display',
      gridColumns: 3,
    },
  },
  {
    id: 'rose-velvet',
    label: 'Rose',
    theme: {
      mode: 'dark',
      bgColor: '#0f0a0c',
      surfaceColor: '#1d1216',
      textColor: '#fff1f2',
      accentColor: '#f43f5e',
      accentTextColor: '#ffffff',
      borderRadius: 'lg',
      fontFamily: 'display',
      gridColumns: 3,
    },
  },
];

const RADIUS_MAP: Record<BorderRadiusPreset, string> = {
  none: '0px',
  sm: '6px',
  md: '12px',
  lg: '18px',
};

const FONT_MAP: Record<FontPreset, string> = {
  sans: '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
  display: '"Outfit", ui-sans-serif, system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
};

export function getContrastText(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#09090b';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.58 ? '#09090b' : '#fafafa';
}

export function applyThemeToDocument(theme: ThemeSettings): void {
  const root = document.documentElement;
  const isLight = theme.mode === 'light';

  root.classList.toggle('dark', !isLight);
  root.classList.toggle('light', isLight);

  root.style.setProperty('--app-bg', theme.bgColor);
  root.style.setProperty('--app-surface', theme.surfaceColor);
  root.style.setProperty('--app-text', theme.textColor);
  root.style.setProperty('--app-muted', isLight ? '#52525b' : '#a1a1aa');
  root.style.setProperty('--app-border', isLight ? '#e4e4e7' : '#27272a');
  root.style.setProperty('--app-accent', theme.accentColor);
  root.style.setProperty(
    '--app-accent-fg',
    theme.accentTextColor || getContrastText(theme.accentColor)
  );
  root.style.setProperty('--app-radius', RADIUS_MAP[theme.borderRadius] || '12px');
  root.style.setProperty('--app-font', FONT_MAP[theme.fontFamily] || FONT_MAP.sans);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme.bgColor);
  }
}

export function extractMonetagContent(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/content\s*=\s*["']([^"']+)["']/i);
  if (match && match[1]) return match[1].trim();
  return trimmed;
}

export interface ParsedScriptResult {
  src: string;
  async: boolean;
  dataAttrs: Record<string, string>;
  inlineCode: string;
}

/**
 * Safely parse a pasted HTML <script ...>...</script> snippet using DOMParser
 * so admins can paste Monetag / Adsterra / AdSense tags directly without editing JSON.
 */
export function parsePastedScriptTag(raw: string): ParsedScriptResult | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    return {
      src: trimmed,
      async: true,
      dataAttrs: {},
      inlineCode: '',
    };
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, 'text/html');
    const scriptEl = doc.querySelector('script');
    if (scriptEl) {
      const src = scriptEl.getAttribute('src')?.trim() || '';
      const dataAttrs: Record<string, string> = {};
      for (const attr of Array.from(scriptEl.attributes)) {
        if (/^data-[a-z0-9-]+$/i.test(attr.name)) {
          dataAttrs[attr.name.toLowerCase()] = attr.value;
        }
      }
      const inlineCode = src ? '' : (scriptEl.textContent || '').trim();
      if (!src && !inlineCode) return null;
      return {
        src,
        async: scriptEl.hasAttribute('async') || Boolean(src),
        dataAttrs,
        inlineCode,
      };
    }
  } catch {
    // Fallback below
  }

  return null;
}

export function parsePastedMetaTag(raw: string): {name: string; content: string} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, 'text/html');
    const metaEl = doc.querySelector('meta');
    if (!metaEl) return null;
    const name = metaEl.getAttribute('name')?.trim() || metaEl.getAttribute('property')?.trim() || '';
    const content = metaEl.getAttribute('content')?.trim() || '';
    if (!name || !content) return null;
    return {name, content};
  } catch {
    return null;
  }
}

export function createAdScriptId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ad_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function formatScriptSummary(entry: AdScriptEntry): string {
  if (entry.src) {
    try {
      const u = new URL(entry.src);
      const zone = entry.dataAttrs['data-zone'];
      return zone ? `${u.hostname} · zone ${zone}` : `${u.hostname}${u.pathname}`;
    } catch {
      return entry.src;
    }
  }
  if (entry.inlineCode) {
    return `Script inline (${entry.inlineCode.length} karakter)`;
  }
  return 'Kosong';
}
