// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Admin backend preflight response schemas (split from admin.ts for the size gate). */

import { t, } from "elysia";

/** Row of GET /api/admin/backends/preflight (mirrors lolo backends --json). */
export const AdminBackendPreflightRow = t.Object({
  id: t.Union([
    t.Literal("sqlite"),
    t.Literal("llama-server"),
    t.Literal("sd-server"),
    t.Literal("llama-swap"),
    t.Literal("honkbox"),
    t.Literal("python"),
    t.Literal("blender"),
    t.Literal("comfyui"),
    t.Literal("vllm"),
  ],),
  status: t.Union([
    t.Literal("builtin"),
    t.Literal("found"),
    t.Literal("missing"),
    t.Literal("unavailable"),
    t.Literal("disabled"),
    t.Literal("reachable"),
    t.Literal("unreachable"),
    t.Literal("invalid-config"),
  ],),
  hint: t.Optional(t.String(),),
},);

/** Response body of GET /api/admin/backends/preflight. */
export const AdminBackendsPreflightResponse = t.Object({
  backends: t.Array(AdminBackendPreflightRow,),
},);
