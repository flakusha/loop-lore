// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wire shapes for `/api/v1/admin/comfyui-workflows`.
 *
 * These live beside the component rather than in `src/validation/schemas/`
 * because the route module owns the server-side half of the contract; the
 * frontend decodes the same shape with `parseOr` so a drift shows up as an
 * empty list in the admin tab instead of an untyped cast.
 */
import { Type, } from "@sinclair/typebox";

/** A stored workflow payload, as the detail endpoint returns it. */
export const WorkflowPayloadSchema = Type.Object({
  body: Type.Unknown(),
  category: Type.String(),
  parameters: Type.Array(Type.Unknown(),),
  requiredNodes: Type.Array(Type.String(),),
  loraSlots: Type.Optional(Type.Array(Type.Unknown(),),),
  bindings: Type.Optional(Type.Unknown(),),
},);

/** One row as the list and detail endpoints serve it. */
export const WorkflowSummarySchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: Type.Union([Type.String(), Type.Null(),],),
  model_family: Type.Union([Type.String(), Type.Null(),],),
  is_default: Type.String(),
  enabled: Type.String(),
  min_vram: Type.Union([Type.Number(), Type.Null(),],),
  lora_slots: Type.Unknown(),
  probe_status: Type.String(),
  license: Type.Union([Type.String(), Type.Null(),],),
  params_reviewed: Type.Number(),
  node_count: Type.Number(),
  category: Type.Union([Type.String(), Type.Null(),],),
  missing_nodes: Type.Union([Type.Array(Type.String(),), Type.Null(),],),
},);

/** One folder file with no library row yet. */
export const PendingWorkflowSchema = Type.Object({
  id: Type.String(),
  file: Type.String(),
  dir: Type.String(),
  format: Type.String(),
},);

/** One seed outcome, as SeedOutcome in workflow-library/seed.ts serves it. */
export const SeedOutcomeSchema = Type.Object({
  imported: Type.Array(Type.String(),),
  repaired: Type.Array(Type.String(),),
  refreshed: Type.Array(Type.String(),),
  skipped: Type.Array(Type.Object({
    id: Type.String(),
    reason: Type.String(),
  },),),
},);

/** `GET|PUT /api/v1/admin/comfyui-workflows/folder` body (seed optional). */
export const WorkflowFolderResponseSchema = Type.Object({
  dir: Type.Union([Type.String(), Type.Null(),],),
  source: Type.Union([Type.String(), Type.Null(),],),
  effective_dirs: Type.Array(Type.String(),),
  default_dir: Type.String(),
  pending: Type.Array(PendingWorkflowSchema,),
  seed: Type.Optional(SeedOutcomeSchema,),
  seed_error: Type.Optional(Type.String(),),
},);

/** `GET /api/v1/admin/comfyui-workflows` body. */
export const WorkflowListResponseSchema = Type.Object({
  workflows: Type.Array(WorkflowSummarySchema,),
  total: Type.Number(),
  comfyui_reachable: Type.Boolean(),
},);

/** `GET /api/v1/admin/comfyui-workflows/:id` body. */
export const WorkflowDetailResponseSchema = Type.Union([
  Type.Composite([
    WorkflowSummarySchema,
    Type.Object({
      payload: Type.Union([WorkflowPayloadSchema, Type.Null(),],),
    },),
  ],),
  Type.Null(),
],);
