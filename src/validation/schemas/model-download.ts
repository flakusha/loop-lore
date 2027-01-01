// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Request/response schemas for the admin model-download routes. */
import { t, } from "elysia";

/** One plan/start request: source coordinates plus the ComfyUI destination role.
 * `source` must be enabled in `generation.localModels.sources`; disabled or
 * unknown ids fail with the `invalid` error code (no silent HF fallback). */
export const AdminModelDownloadPlanBody = t.Object({
  source: t.Optional(t.UnionEnum(["huggingface", "modelscope", "huggingbay", "openface",],),),
  repo: t.String({ minLength: 3, maxLength: 256, },),
  role: t.String({ minLength: 1, maxLength: 32, },),
  folder: t.Optional(t.String({ maxLength: 128, },),),
  revision: t.Optional(t.String({ maxLength: 128, },),),
  files: t.Optional(t.Array(t.String({ maxLength: 1024, },), { maxItems: 512, },),),
  allowPatterns: t.Optional(t.Array(t.String({ maxLength: 256, },), { maxItems: 64, },),),
  ignorePatterns: t.Optional(t.Array(t.String({ maxLength: 256, },), { maxItems: 64, },),),
  expectedSha256: t.Optional(t.String({ pattern: "^[0-9a-f]{64}$", maxLength: 64, },),),
  maxFileBytes: t.Optional(t.Number({ minimum: 1, },),),
  maxTotalBytes: t.Optional(t.Number({ minimum: 1, },),),
}, { additionalProperties: false, },);

/** Start request: the plan fields plus the overwrite policy. Flat object (not
 * Intersect): both branches carried `additionalProperties: false`, so each
 * `allOf` branch rejected the other's fields and no start request could
 * ever validate. */
export const AdminModelDownloadStartBody = t.Object({
  ...AdminModelDownloadPlanBody.properties,
  overwrite: t.Optional(t.Boolean(),),
}, { additionalProperties: false, },);

const ModelFitSchema = t.Object({
  score: t.Number(),
  fitLevel: t.Union([t.String(), t.Null(),],),
  bestQuant: t.Union([t.String(), t.Null(),],),
  estimatedTps: t.Union([t.Number(), t.Null(),],),
  confidence: t.Union([t.String(), t.Null(),],),
  fingerprint: t.String(),
},);

const ModelDownloadFilePlanSchema = t.Object({
  path: t.String(),
  sizeBytes: t.Optional(t.Number(),),
  sha256: t.Optional(t.String(),),
  existing: t.Boolean(),
},);

/** Dry-run plan response. */
export const AdminModelDownloadPlanResponse = t.Object({
  backend: t.UnionEnum(["direct", "honkbox",],),
  source: t.UnionEnum(["huggingface", "modelscope", "huggingbay", "openface",],),
  repo: t.String(),
  role: t.String(),
  folder: t.String(),
  directory: t.Optional(t.String(),),
  revision: t.String(),
  files: t.Array(ModelDownloadFilePlanSchema,),
  totalBytes: t.Number(),
  diskFreeBytes: t.Optional(t.Number(),),
  fitsOnDisk: t.Union([t.Boolean(), t.Null(),],),
  fit: t.Union([ModelFitSchema, t.Null(),],),
  honkbox: t.Optional(t.Unknown(),),
  notes: t.Array(t.String(),),
},);

/** One download job. */
export const AdminModelDownloadJobResponse = t.Object({
  id: t.String(),
  backend: t.UnionEnum(["direct", "honkbox",],),
  state: t.UnionEnum(["running", "done", "failed", "cancelled",],),
  source: t.UnionEnum(["huggingface", "modelscope", "huggingbay", "openface",],),
  repo: t.String(),
  role: t.String(),
  folder: t.String(),
  directory: t.Optional(t.String(),),
  filesTotal: t.Number(),
  filesDone: t.Number(),
  bytesTotal: t.Number(),
  bytesDone: t.Number(),
  startedAt: t.Number(),
  finishedAt: t.Optional(t.Number(),),
  error: t.Optional(t.String(),),
  upstreamState: t.Optional(t.String(),),
},);

/** Job list response. */
export const AdminModelDownloadJobsResponse = t.Object({
  jobs: t.Array(AdminModelDownloadJobResponse,),
},);
