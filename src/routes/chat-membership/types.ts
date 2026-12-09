// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { t, } from "elysia";
/** */
export type { ConfigHandlerOpts as HandlerOpts, } from "../http-utils/handler-context";

// ── Validation Schemas ──────────────────────────────────────────

export const JoinableQuery = t.Object({
  world: t.Optional(t.String({ format: "uuid", },),),
  location: t.Optional(t.String({ format: "uuid", },),),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 50, default: 20, },),),
  offset: t.Optional(t.Numeric({ minimum: 0, default: 0, },),),
},);

/** Proximity lookup around a world location. */
export const NearbyQuery = t.Object({
  location: t.String({ format: "uuid", },),
  radius: t.Optional(t.Numeric({ minimum: 1, maximum: 10000, default: 10, },),),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 50, default: 20, },),),
  offset: t.Optional(t.Numeric({ minimum: 0, default: 0, },),),
},);
