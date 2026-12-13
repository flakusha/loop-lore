// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type DeviceTier, getDeviceTier, shouldShowPoster, } from "./device-tier";

export interface LazyViewerOptions {
  src: string;
  poster?: string;
  rootMargin?: string;
}

export interface LazyViewerHandle {
  element: HTMLElement;
  load: () => Promise<void>;
  destroy: () => void;
}

export function createLazyViewer(opts: LazyViewerOptions,): LazyViewerHandle {
  const el = document.createElement("div",);
  el.setAttribute("data-3d-viewer", "",);
  el.setAttribute("data-src", opts.src,);
  if (opts.poster) { el.setAttribute("data-poster", opts.poster,); }

  let loaded = false;
  let observer: IntersectionObserver | null = null;

  const load = async (): Promise<void> => {
    if (loaded) { return; }
    const tier: DeviceTier = getDeviceTier();
    if (shouldShowPoster(tier,)) { return; }
    loaded = true;
    el.setAttribute("data-loaded", "true",);
  };

  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver((entries,) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          void load();
          observer?.disconnect();
        }
      }
    }, { rootMargin: opts.rootMargin ?? "200px", },);

    observer.observe(el,);
  }

  const destroy = (): void => {
    observer?.disconnect();
    observer = null;
  };

  return { element: el, load, destroy, };
}

export default { createLazyViewer, };
