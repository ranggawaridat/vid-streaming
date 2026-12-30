import {useEffect, useState} from 'react';
import axios from 'axios';
import {CheckCircle2, Plus, RotateCcw, ShieldAlert, Trash2} from 'lucide-react';
import type {
  AdPlacement,
  AdScriptEntry,
  BorderRadiusPreset,
  FontPreset,
  GridColumnsPreset,
  SiteSettings,
} from '../types/vod';
import {DEFAULT_SITE_SETTINGS, DEFAULT_THEME_DARK} from '../types/vod';
import {
  THEME_PRESETS,
  createAdScriptId,
  extractMonetagContent,
  formatScriptSummary,
  getContrastText,
  parsePastedMetaTag,
  parsePastedScriptTag,
} from '../utils/theme';

interface SettingsViewProps {
  settings: SiteSettings;
  adminToken: string;
  onSaved: (next: SiteSettings) => void;
  onUnauthorized: () => void;
}

export function SettingsView({
  settings,
  adminToken,
  onSaved,
  onUnauthorized,
}: SettingsViewProps) {
  const [section, setSection] = useState<'general' | 'theme' | 'ads'>('general');
  const [draft, setDraft] = useState<SiteSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Ad builder helper state
  const [newScriptName, setNewScriptName] = useState('');
  const [newScriptRaw, setNewScriptRaw] = useState('');
  const [newScriptPlacement, setNewScriptPlacement] = useState<AdPlacement>('head');
  const [newMetaRaw, setNewMetaRaw] = useState('');

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const handleSave = async (nextDraft: SiteSettings = draft) => {
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);
    try {
      const res = await axios.patch<SiteSettings>('/api/admin/settings', nextDraft, {
        headers: {Authorization: `Bearer ${adminToken}`},
      });
      setDraft(res.data);
      onSaved(res.data);
      setSavedMsg('Pengaturan disimpan.');
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        onUnauthorized();
        return;
      }
      const msg =
        axios.isAxiosError(err) && err.response?.data?.error
          ? String(err.response.data.error)
          : 'Gagal menyimpan pengaturan.';
      setErrorMsg(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleAddScript = () => {
    setErrorMsg(null);
    const parsed = parsePastedScriptTag(newScriptRaw);
    if (!parsed) {
      setErrorMsg('Tempel tag <script ...>...</script> atau URL https:// yang valid.');
      return;
    }
    const entry: AdScriptEntry = {
      id: createAdScriptId(),
      name: newScriptName.trim() || (parsed.dataAttrs['data-zone'] ? `Monetag #${parsed.dataAttrs['data-zone']}` : 'Script Iklan'),
      placement: newScriptPlacement,
      src: parsed.src,
      async: parsed.async,
      dataAttrs: parsed.dataAttrs,
      inlineCode: parsed.inlineCode || undefined,
      enabled: true,
    };
    setDraft((prev) => ({
      ...prev,
      ads: {
        ...prev.ads,
        scripts: [entry, ...prev.ads.scripts],
      },
    }));
    setNewScriptName('');
    setNewScriptRaw('');
    setSavedMsg(null);
  };

  const handleAddCustomMeta = () => {
    setErrorMsg(null);
    const parsed = parsePastedMetaTag(newMetaRaw);
    if (!parsed) {
      setErrorMsg('Format meta tag tidak valid. Contoh: <meta name="nama" content="kode">');
      return;
    }
    setDraft((prev) => ({
      ...prev,
      ads: {
        ...prev.ads,
        customMetaTags: [
          ...prev.ads.customMetaTags,
          {id: createAdScriptId(), name: parsed.name, content: parsed.content},
        ],
      },
    }));
    setNewMetaRaw('');
    setSavedMsg(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-lg bg-zinc-900 border border-zinc-800">
          {(
            [
              {id: 'general', label: 'Umum'},
              {id: 'theme', label: 'Tema & Tampilan'},
              {id: 'ads', label: 'Iklan & Verifikasi'},
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSection(item.id);
                setSavedMsg(null);
                setErrorMsg(null);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                section === item.id ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {savedMsg && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {savedMsg}
            </span>
          )}
          {errorMsg && <span className="text-xs text-red-400">{errorMsg}</span>}
          <button
            type="button"
            disabled={saving || !draft.siteName.trim()}
            onClick={() => handleSave()}
            className="min-h-[40px] px-4 rounded-lg bg-zinc-100 hover:bg-white disabled:opacity-50 text-zinc-950 text-xs font-semibold transition-colors cursor-pointer"
          >
            {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
          </button>
        </div>
      </div>

      {/* Section: Umum */}
      {section === 'general' && (
        <div className="max-w-lg space-y-4">
          <div>
            <label htmlFor="s-name" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Nama Situs
            </label>
            <input
              id="s-name"
              type="text"
              maxLength={40}
              value={draft.siteName}
              onChange={(e) => setDraft({...draft, siteName: e.target.value})}
              placeholder="Vid"
              className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
          </div>

          <div>
            <label htmlFor="s-tagline" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Subjudul Tab Browser
            </label>
            <input
              id="s-tagline"
              type="text"
              maxLength={80}
              value={draft.siteTagline}
              onChange={(e) => setDraft({...draft, siteTagline: e.target.value})}
              placeholder="Video Minimalis"
              className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="s-heading" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Judul Daftar Beranda
              </label>
              <input
                id="s-heading"
                type="text"
                maxLength={40}
                value={draft.homeHeading}
                onChange={(e) => setDraft({...draft, homeHeading: e.target.value})}
                placeholder="Terbaru"
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
              />
            </div>
            <div>
              <label htmlFor="s-empty" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Teks Saat Belum Ada Video
              </label>
              <input
                id="s-empty"
                type="text"
                maxLength={80}
                value={draft.emptyText}
                onChange={(e) => setDraft({...draft, emptyText: e.target.value})}
                placeholder="Belum ada video."
                className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
              />
            </div>
          </div>

          <div>
            <label htmlFor="s-footer" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Teks Footer (opsional)
            </label>
            <input
              id="s-footer"
              type="text"
              maxLength={120}
              value={draft.footerText}
              onChange={(e) => setDraft({...draft, footerText: e.target.value})}
              placeholder="Kosongkan agar tidak menampilkan footer"
              className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
          </div>

          <label className="flex items-center gap-2.5 text-sm text-zinc-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={draft.showBrandDot}
              onChange={(e) => setDraft({...draft, showBrandDot: e.target.checked})}
              className="w-4 h-4 rounded accent-zinc-100"
            />
            <span>Tampilkan titik aksen di samping nama situs</span>
          </label>
        </div>
      )}

      {/* Section: Tema & Tampilan */}
      {section === 'theme' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-zinc-300">Preset Tema</p>
                <button
                  type="button"
                  onClick={() => setDraft({...draft, theme: DEFAULT_THEME_DARK})}
                  className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {THEME_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setDraft({...draft, theme: preset.theme})}
                    className={`p-2.5 rounded-lg border text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                      draft.theme.bgColor === preset.theme.bgColor &&
                      draft.theme.accentColor === preset.theme.accentColor
                        ? 'border-zinc-300 bg-zinc-900'
                        : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600'
                    }`}
                  >
                    <span
                      className="w-6 h-6 rounded-full border border-zinc-700 shrink-0 flex items-center justify-center"
                      style={{backgroundColor: preset.theme.bgColor}}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{backgroundColor: preset.theme.accentColor}}
                      />
                    </span>
                    <span className="text-xs font-medium text-zinc-200">{preset.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  {key: 'bgColor', label: 'Latar'},
                  {key: 'surfaceColor', label: 'Kartu / Bar'},
                  {key: 'textColor', label: 'Teks'},
                  {key: 'accentColor', label: 'Aksen'},
                ] as const
              ).map(({key, label}) => (
                <div key={key} className="space-y-1">
                  <label htmlFor={`color-${key}`} className="block text-xs text-zinc-400">
                    {label}
                  </label>
                  <div className="flex items-center gap-2 rounded-lg bg-zinc-900 border border-zinc-800 px-2 py-1.5">
                    <input
                      id={`color-${key}`}
                      type="color"
                      value={draft.theme[key]}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraft((prev) => ({
                          ...prev,
                          theme: {
                            ...prev.theme,
                            [key]: val,
                            ...(key === 'accentColor' ? {accentTextColor: getContrastText(val)} : {}),
                          },
                        }));
                      }}
                      className="w-6 h-6 rounded cursor-pointer bg-transparent border-0"
                    />
                    <span className="font-mono text-[11px] text-zinc-300 uppercase">
                      {draft.theme[key]}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="t-mode" className="block text-xs text-zinc-400 mb-1.5">
                  Mode Dasar
                </label>
                <select
                  id="t-mode"
                  value={draft.theme.mode}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      theme: {...draft.theme, mode: e.target.value as 'dark' | 'light'},
                    })
                  }
                  className="w-full min-h-[40px] px-3 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100"
                >
                  <option value="dark">Gelap</option>
                  <option value="light">Terang</option>
                </select>
              </div>
              <div>
                <label htmlFor="t-radius" className="block text-xs text-zinc-400 mb-1.5">
                  Sudut Kartu
                </label>
                <select
                  id="t-radius"
                  value={draft.theme.borderRadius}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      theme: {
                        ...draft.theme,
                        borderRadius: e.target.value as BorderRadiusPreset,
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100"
                >
                  <option value="none">Tajam (0px)</option>
                  <option value="sm">Halus (6px)</option>
                  <option value="md">Standar (12px)</option>
                  <option value="lg">Bulat (18px)</option>
                </select>
              </div>
              <div>
                <label htmlFor="t-grid" className="block text-xs text-zinc-400 mb-1.5">
                  Kolom Desktop
                </label>
                <select
                  id="t-grid"
                  value={draft.theme.gridColumns}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      theme: {
                        ...draft.theme,
                        gridColumns: Number(e.target.value) as GridColumnsPreset,
                      },
                    })
                  }
                  className="w-full min-h-[40px] px-3 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100"
                >
                  <option value={2}>2 Kolom</option>
                  <option value={3}>3 Kolom</option>
                  <option value={4}>4 Kolom</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="t-font" className="block text-xs text-zinc-400 mb-1.5">
                Gaya Huruf
              </label>
              <select
                id="t-font"
                value={draft.theme.fontFamily}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    theme: {...draft.theme, fontFamily: e.target.value as FontPreset},
                  })
                }
                className="w-full sm:w-56 min-h-[40px] px-3 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100"
              >
                <option value="sans">Modern Sans</option>
                <option value="display">Outfit Display</option>
                <option value="mono">Monospace</option>
              </select>
            </div>
          </div>

          {/* Live mini preview */}
          <div className="lg:col-span-5">
            <p className="text-xs font-medium text-zinc-400 mb-2">Pratinjau Tema</p>
            <div
              className="rounded-xl border border-zinc-800 overflow-hidden p-4 space-y-4 transition-colors"
              style={{
                backgroundColor: draft.theme.bgColor,
                color: draft.theme.textColor,
              }}
            >
              <div
                className="flex items-center justify-between pb-2.5 border-b"
                style={{borderColor: draft.theme.mode === 'light' ? '#e4e4e7' : '#27272a'}}
              >
                <span className="font-semibold text-sm inline-flex items-center gap-1.5">
                  {draft.siteName || 'Vid'}
                  {draft.showBrandDot && (
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{backgroundColor: draft.theme.accentColor}}
                    />
                  )}
                </span>
                <span className="text-[11px] opacity-65">Beranda · Koleksi</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {[0, 1].map((n) => (
                  <div key={n} className="space-y-1.5">
                    <div
                      className="aspect-video w-full border"
                      style={{
                        backgroundColor: draft.theme.surfaceColor,
                        borderColor: draft.theme.mode === 'light' ? '#e4e4e7' : '#27272a',
                        borderRadius:
                          draft.theme.borderRadius === 'none'
                            ? 0
                            : draft.theme.borderRadius === 'sm'
                              ? 6
                              : draft.theme.borderRadius === 'lg'
                                ? 18
                                : 12,
                      }}
                    />
                    <div className="h-2.5 w-3/4 rounded-sm opacity-75" style={{backgroundColor: draft.theme.textColor}} />
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="px-3.5 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: draft.theme.accentColor,
                  color: draft.theme.accentTextColor || getContrastText(draft.theme.accentColor),
                  borderRadius:
                    draft.theme.borderRadius === 'none'
                      ? 0
                      : draft.theme.borderRadius === 'sm'
                        ? 6
                        : draft.theme.borderRadius === 'lg'
                          ? 18
                          : 10,
                }}
              >
                Tombol Utama
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Section: Iklan & Verifikasi */}
      {section === 'ads' && (
        <div className="space-y-6 max-w-2xl">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-zinc-100">Aktifkan Script Iklan</p>
              <p className="text-xs text-zinc-500">
                Hanya dijalankan di halaman publik (Beranda, Koleksi, Pemutar). Tidak pernah dimuat di /admin.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={draft.ads.enabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    ads: {...draft.ads, enabled: e.target.checked},
                  })
                }
                className="w-4 h-4 accent-zinc-100"
              />
              <span className="text-xs text-zinc-200">{draft.ads.enabled ? 'Aktif' : 'Nonaktif'}</span>
            </label>
          </div>

          <div className="space-y-2">
            <label htmlFor="monetag-meta" className="block text-xs font-medium text-zinc-200">
              Meta Verifikasi Monetag
            </label>
            <input
              id="monetag-meta"
              type="text"
              value={draft.ads.monetagMetaContent}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  ads: {
                    ...draft.ads,
                    monetagMetaContent: extractMonetagContent(e.target.value),
                  },
                })
              }
              placeholder='Tempel nilai content atau <meta name="monetag" content="...">'
              className="w-full min-h-[42px] px-3.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
            />
            <p className="text-[11px] text-zinc-500">
              Gunakan verifikasi Meta Tag agar tidak bentrok dengan service worker PWA situs.
            </p>
          </div>

          {/* Add Ad Script */}
          <div className="rounded-xl border border-zinc-800 p-4 space-y-3">
            <p className="text-xs font-medium text-zinc-200">Tambah Script Iklan (Monetag / Adsterra / AdSense)</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={newScriptName}
                onChange={(e) => setNewScriptName(e.target.value)}
                placeholder="Nama label (mis. MultiTag)"
                className="sm:col-span-2 min-h-[40px] px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
              />
              <select
                value={newScriptPlacement}
                onChange={(e) => setNewScriptPlacement(e.target.value as AdPlacement)}
                className="min-h-[40px] px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
              >
                <option value="head">Posisi: &lt;head&gt;</option>
                <option value="body">Posisi: &lt;body&gt;</option>
              </select>
            </div>
            <textarea
              rows={3}
              value={newScriptRaw}
              onChange={(e) => setNewScriptRaw(e.target.value)}
              placeholder={'Tempel tag <script src="https://..." data-zone="123456" async data-cfasync="false"></script>'}
              className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
            />
            <button
              type="button"
              onClick={handleAddScript}
              disabled={!newScriptRaw.trim()}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-lg border border-zinc-700 text-xs font-medium text-zinc-200 hover:bg-zinc-900 disabled:opacity-40 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambahkan ke Daftar</span>
            </button>
          </div>

          {/* Script List */}
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-zinc-800 text-xs font-medium text-zinc-300">
              Daftar Script ({draft.ads.scripts.length})
            </div>
            {draft.ads.scripts.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500">Belum ada script iklan.</div>
            ) : (
              <div className="divide-y divide-zinc-800/80">
                {draft.ads.scripts.map((entry) => (
                  <div key={entry.id} className="p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm text-zinc-100 truncate">{entry.name}</p>
                      <p className="text-xs font-mono text-zinc-500 truncate">
                        {entry.placement} · {formatScriptSummary(entry)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1.5 text-xs text-zinc-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={entry.enabled}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              ads: {
                                ...prev.ads,
                                scripts: prev.ads.scripts.map((s) =>
                                  s.id === entry.id ? {...s, enabled: e.target.checked} : s
                                ),
                              },
                            }))
                          }
                          className="w-3.5 h-3.5 accent-zinc-100"
                        />
                        <span>{entry.enabled ? 'On' : 'Off'}</span>
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            ads: {
                              ...prev.ads,
                              scripts: prev.ads.scripts.filter((s) => s.id !== entry.id),
                            },
                          }))
                        }
                        aria-label={`Hapus ${entry.name}`}
                        className="p-1.5 rounded-lg text-red-400 hover:bg-red-950/40 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Custom Meta Tags */}
          <div className="space-y-2.5">
            <p className="text-xs font-medium text-zinc-300">Meta Tag Verifikasi Tambahan</p>
            <div className="flex gap-2">
              <input
                type="text"
                value={newMetaRaw}
                onChange={(e) => setNewMetaRaw(e.target.value)}
                placeholder='<meta name="google-site-verification" content="...">'
                className="flex-1 min-h-[40px] px-3 rounded-lg bg-zinc-900 border border-zinc-800 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
              />
              <button
                type="button"
                onClick={handleAddCustomMeta}
                disabled={!newMetaRaw.trim()}
                className="px-3.5 rounded-lg border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-900 disabled:opacity-40 cursor-pointer"
              >
                Tambah
              </button>
            </div>
            {draft.ads.customMetaTags.length > 0 && (
              <div className="space-y-1.5">
                {draft.ads.customMetaTags.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 px-3 py-2 text-xs"
                  >
                    <span className="font-mono text-zinc-300 truncate">
                      {m.name}: {m.content}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          ads: {
                            ...prev.ads,
                            customMetaTags: prev.ads.customMetaTags.filter((x) => x.id !== m.id),
                          },
                        }))
                      }
                      className="text-red-400 hover:text-red-300 cursor-pointer"
                    >
                      Hapus
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/30 p-3 text-xs text-zinc-400">
            <ShieldAlert className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
            <span>
              Jangan lupa klik <strong>Simpan Pengaturan</strong> di kanan atas setelah menambah script atau mengubah tema. Jangan tempel script dari sumber yang tidak kamu percaya.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export {DEFAULT_SITE_SETTINGS};
