// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Side-effect-light helpers for the federation panel's instance identity and
 * origin actions. Kept out of `admin-federation.ts` so the panel state stays
 * under the file-size budget.
 */

/** @returns the parsed href when `origin` is http(s), else null. */
function normalizeHttpOrigin(origin: string,): string | null {
  try {
    const url = new URL(origin,);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Only http(s) origins are ever opened. */
export function isHttpOrigin(origin: string,): boolean {
  return normalizeHttpOrigin(origin,) !== null;
}

/**
 * Open a peer origin in a new tab. Only http(s) origins are opened, and the
 * new tab gets no handle on this window (`noopener,noreferrer`).
 * @param origin peer origin
 */
export function openFederationOrigin(origin: string,): void {
  const href = normalizeHttpOrigin(origin,);
  if (href === null) { return; }
  window.open(href, "_blank", "noopener,noreferrer",);
}

/** Legacy copy path for non-secure contexts, where `navigator.clipboard` is absent. */
function copyViaSelection(text: string,): boolean {
  const area = document.createElement("textarea",);
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area,);
  try {
    area.select();
    return document.execCommand("copy",);
  } catch {
    return false;
  } finally {
    document.body.removeChild(area,);
  }
}

/**
 * Copy a peer origin. Clipboard API first; the selection fallback keeps it
 * working on non-secure contexts where `navigator.clipboard` is absent.
 * @param origin peer origin
 * @returns whether the origin reached the clipboard
 */
export async function copyFederationOrigin(origin: string,): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(origin,);
      return true;
    }
  } catch {
    // A denied clipboard permission is exactly what the fallback is for.
  }

  return copyViaSelection(origin,);
}
