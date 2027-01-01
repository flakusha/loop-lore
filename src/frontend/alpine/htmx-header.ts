// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * @returns {void}
 */
export function normalizeHeaderSlot() {
  const all = Array.from(document.querySelectorAll<HTMLElement>("#header-slot",),);
  const appRoot = document.querySelector<HTMLElement>("#app-root",);
  if (!appRoot || all.length < 2) { return; }

  for (const h of all) {
    if (h.children.length === 0) { h.remove(); }
  }

  const remaining = Array.from(document.querySelectorAll<HTMLElement>("#header-slot",),);
  if (remaining.length <= 1) {
    const h = remaining[0];
    if (h && appRoot.contains(h,)) {
      keepAlpineScope(h,);
      appRoot.parentElement?.insertBefore(h, appRoot,);
    }

    return;
  }

  const newest = selectNewestSlot(remaining, appRoot,);
  for (const h of remaining) {
    if (h !== newest) { h.remove(); }
  }

  if (newest && appRoot.contains(newest,)) {
    keepAlpineScope(newest,);
    appRoot.parentElement?.insertBefore(newest, appRoot,);
  }
}

/**
 * Pick the header slot with the most content, preferring in-app ones.
 * @param slots
 * @param appRoot
 */
function selectNewestSlot(slots: HTMLElement[], appRoot: HTMLElement,): HTMLElement | null {
  let newest: HTMLElement | null = null;
  for (const h of slots) {
    if (appRoot.contains(h,) && (!newest || h.children.length > newest.children.length)) {
      newest = h;
    }
  }

  if (newest) { return newest; }

  newest = slots[0] ?? null;
  for (const h of slots) {
    if (newest && h.children.length > newest.children.length) {
      newest = h;
    }
  }

  return newest;
}

/**
 * Alpine resolves expressions by walking parentNode for `_x_dataStack`; moving
 * the header out of #app-root drops that chain and view-scope expressions such
 * as `unreadCount()` throw ReferenceError. Pin the stack on the header itself,
 * the same transfer @alpinejs/morph uses.
 */
function keepAlpineScope(h: HTMLElement,): void {
  type Scoped = HTMLElement & { _x_dataStack?: unknown[] };
  const header = h as Scoped;
  if (header._x_dataStack) { return; }
  let node = header.parentElement as Scoped | null;
  while (node && !node._x_dataStack) { node = node.parentElement as Scoped | null; }
  if (node?._x_dataStack) { header._x_dataStack = node._x_dataStack; }
}
