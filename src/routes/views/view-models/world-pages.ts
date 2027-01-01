// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * View-models for the world shell pages in `view-serving.ts`
 * (`/worlds/:id`, `/worlds/:id/edit`).
 *
 * The builders are pure: already-checked route/permission facts in, plain
 * JSON-able data out. `canEditLicense` is the viewer's read+write-license
 * verdict the caller derived from `requireWorldOwner`; access/existence
 * checks stay in the serving code so a JSON caller cannot probe ids.
 */

/** `/worlds/:id` — the world detail shell. */
export interface WorldDetailViewModel {
  worldId: string;
  canEditLicense: boolean;
  title: string;
}

/** `/worlds/:id/edit` — the world edit shell. */
export interface WorldEditViewModel {
  worldId: string;
  title: string;
}

/**
 * @param worldId - the world id from the route
 * @param canEditLicense - whether the viewer may both read and write the license
 * @returns the view-model the HTML renderer and the JSON branch share
 */
export function buildWorldDetailViewModel(
  { worldId, canEditLicense, }: { worldId: string; canEditLicense: boolean },
): WorldDetailViewModel {
  return { worldId, canEditLicense, title: "World — Details", };
}

/**
 * @param worldId - the world id from the route
 * @returns the view-model the HTML renderer and the JSON branch share
 */
export function buildWorldEditViewModel(
  { worldId, }: { worldId: string },
): WorldEditViewModel {
  return { worldId, title: "Edit World", };
}
