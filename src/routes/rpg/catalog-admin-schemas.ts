// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared TypeBox schemas for the catalog admin force spawn/cull routes. */
import { t, } from "elysia";

/** Path params: the catalog entry id only — the world resolves from it. */
export const catalogAdminEntryParams = t.Object({ entryId: t.String(), },);

/** Delta body: increment/decrement by `count`, never absolute. */
export const catalogAdminForceBody = t.Object({
  locationId: t.String(),
  count: t.Integer({ minimum: 1, maximum: 100, },),
  reason: t.String({ minLength: 1, maxLength: 500, pattern: "\\S", },),
},);
