import {useEffect} from 'react';
import type {AdSettings} from '../types/vod';

const ATTR_KEY = 'data-vid-managed';

/**
 * Dynamically injects verification meta tags and enabled ad scripts strictly
 * on public routes. Never mounted on /admin.
 */
export function PublicAdInjector({ads}: {ads: AdSettings}) {
  useEffect(() => {
    const removeManaged = () => {
      document.querySelectorAll(`[${ATTR_KEY}]`).forEach((el) => el.remove());
    };

    removeManaged();

    // Always apply verification meta tags on public pages so ownership checks succeed
    if (ads.monetagMetaContent.trim()) {
      const meta = document.createElement('meta');
      meta.setAttribute('name', 'monetag');
      meta.setAttribute('content', ads.monetagMetaContent.trim());
      meta.setAttribute(ATTR_KEY, 'meta-monetag');
      document.head.appendChild(meta);
    }

    for (const tag of ads.customMetaTags) {
      if (!tag.name.trim() || !tag.content.trim()) continue;
      const meta = document.createElement('meta');
      meta.setAttribute('name', tag.name.trim());
      meta.setAttribute('content', tag.content.trim());
      meta.setAttribute(ATTR_KEY, `meta-${tag.id}`);
      document.head.appendChild(meta);
    }

    if (!ads.enabled) {
      return removeManaged;
    }

    for (const entry of ads.scripts) {
      if (!entry.enabled) continue;
      const target = entry.placement === 'body' ? document.body : document.head;

      const script = document.createElement('script');
      script.setAttribute(ATTR_KEY, `script-${entry.id}`);

      if (entry.src) {
        if (!/^https?:\/\//i.test(entry.src)) continue;
        script.src = entry.src;
        script.async = entry.async;
        for (const [k, v] of Object.entries(entry.dataAttrs)) {
          if (/^data-[a-z0-9-]+$/i.test(k)) {
            script.setAttribute(k, v);
          }
        }
        target.appendChild(script);
      } else if (entry.inlineCode) {
        script.textContent = entry.inlineCode;
        target.appendChild(script);
      }
    }

    return removeManaged;
  }, [ads]);

  return null;
}
