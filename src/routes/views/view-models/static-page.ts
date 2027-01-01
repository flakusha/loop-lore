// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * View-model for the plain template pages served by `serveView` (the
 * `/views/:name` catch-all and, through it, `/worlds`) — the seam a
 * non-htmx client consumes instead of re-deriving the page title.
 *
 * `buildStaticPageViewModel()` is pure: the (already alias-normalized)
 * view name in, plain JSON-able data out. `title` is `null` for the
 * index view, which renders without a layout title.
 */

/** The whole static page. */
export interface StaticPageViewModel {
  viewName: string;
  title: string | null;
}

/**
 * Project a served view name into its page view-model.
 * @param viewName - the normalized view name (`assets` already mapped to `gallery` by the caller)
 * @returns the view-model the HTML renderer and the JSON branch share
 */
export function buildStaticPageViewModel(
  { viewName, }: { viewName: string },
): StaticPageViewModel {
  return {
    viewName,
    title: viewName === "index" ? null : viewName.charAt(0,).toUpperCase() + viewName.slice(1,),
  };
}
