// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin llama-server status response schema.
 */

import { t, } from "elysia";

/** Response body of GET /api/admin/llama-server/status. */
export const AdminLlamaServerStatusResponse = t.Object({
  config: t.Object({
    enabled: t.Boolean(),
    port: t.Integer(),
    modelPath: t.Union([t.String(), t.Null()],),
    routerMode: t.Boolean(),
  },),
  binary: t.Object({
    path: t.Union([t.String(), t.Null()],),
    ok: t.Boolean(),
    version: t.Union([t.String(), t.Null()],),
    devices: t.Array(t.String(),),
    presets: t.Array(t.String(),),
    detail: t.String(),
  },),
  router: t.Object({
    baseUrl: t.String(),
    ok: t.Boolean(),
    role: t.Union([t.String(), t.Null()],),
    buildInfo: t.Union([t.String(), t.Null()],),
    models: t.Array(t.Object({
      id: t.String(),
      source: t.Optional(t.String(),),
      status: t.Optional(t.String(),),
      architecture: t.Optional(t.Object({
        inputModalities: t.Optional(t.Array(t.String(),),),
        outputModalities: t.Optional(t.Array(t.String(),),),
      },),),
      contextLength: t.Optional(t.Number(),),
      ownedBy: t.Optional(t.String(),),
      aliases: t.Optional(t.Array(t.String(),),),
      tags: t.Optional(t.Array(t.String(),),),
    },),),
    reason: t.Union([
      t.Literal("invalid-base-url"),
      t.Literal("unreachable"),
      t.Literal("http-error"),
      t.Literal("malformed-response"),
      t.Null(),
    ],),
    detail: t.String(),
    httpStatus: t.Union([t.Integer(), t.Null()],),
  },),
},);