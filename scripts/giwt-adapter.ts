// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Adapter: the only module that imports giwt internals from node_modules.
 * Scripts import giwt symbols from here to keep upgrade-coupling in one place.
 */

export {
  effectiveCacheTtl,
  probeCachedPassphrase,
  warmAgentCache,
} from "../node_modules/giwt/src/utils/gpg-cache";

export {
  linesOutsideFences,
  scanHeaderStatusLines,
  STATUS_ENUM,
} from "../node_modules/giwt/src/plan/status-vocab";

export { readTicketIndex, } from "../node_modules/giwt/src/plan/feature-matrix";
export { collectEpics, } from "../node_modules/giwt/src/plan/gen-docs";
export type { Epic, } from "../node_modules/giwt/src/plan/gen-docs";
export { normalizeStatus, } from "../node_modules/giwt/src/tickets/sync-ticket";
export type { IndexEntry, } from "../node_modules/giwt/src/tickets/sync-ticket-types";
export { generatedHeader, } from "../node_modules/giwt/src/utils/reuse-toml";
