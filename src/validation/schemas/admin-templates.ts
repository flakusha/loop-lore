// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin template route validation schemas.
 */

import { t, } from "elysia";

// ── Admin template schemas ────────────────────────────────

export const AdminTemplateCreateBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255, },),
  content: t.String({ minLength: 1, maxLength: 20_000, },),
  description: t.Optional(t.String({ maxLength: 5000, },),),
},);

export const AdminTemplateUpdateBody = t.Object({
  name: t.Optional(t.String({ maxLength: 255, },),),
  content: t.Optional(t.String({ maxLength: 20_000, },),),
  description: t.Optional(t.String({ maxLength: 5000, },),),
},);
