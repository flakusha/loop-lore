// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transport seam for the TUI chat API client, split out of `chat/api.ts` so
 * the endpoint modules and the seam stay under the size budget. Every TUI
 * importer follows the base repointed after autostart.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { getApiBase, } from "../../utils/api-base";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";

/** Live binding: every TUI importer follows the base repointed after autostart. */
// eslint-disable-next-line import/no-mutable-exports -- one live binding, no getter fan-out across modules
export let API_BASE = getApiBase();

/** Repoint every TUI importer after local autostart resolves. */
export function setApiBase(base: string,): void {
  API_BASE = base;
}

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors the seam in `harness/api.ts`.
 * @param fn - replacement for the real `safeFetch`
 */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/**
 * The JSON fetch seam, for modules split out of this file so a test's
 * `setFetch` still reaches them.
 * @param url - absolute request URL
 * @param options - safeFetch request options
 * @returns the parsed envelope or its failure arm
 */
export function fetchJson<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> {
  return _fetch<T>(url, options,);
}
