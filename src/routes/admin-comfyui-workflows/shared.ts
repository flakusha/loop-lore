// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared plumbing for the admin ComfyUI workflow surface: the permission
 * guard, the logger, and the two error responses every handler needs.
 *
 * The guard is applied per sub-plugin rather than wrapped once around the
 * barrel so the guarantee does not depend on Elysia propagating a parent
 * instance's `beforeHandle` into a mounted plugin's routes.
 */
import { t, } from "elysia";
import { cachedDiscovery, } from "../../generation/discovery-cache";
import type { ComfyUINodeInfo, } from "../../generation/providers/comfyui";
import { ComfyUIEditProvider, } from "../../image-edit/providers/comfyui-provider";
import { getLogger, type Logger, } from "../../logger";
import { requirePermission, } from "../../middleware/permissions";
import { ErrorCode, HttpStatus, jsonError, } from "../http-utils";

/** Every endpoint on this surface is admin-only. */
export const workflowGuard = requirePermission("admin.settings",);

/** Shared /object_info discovery cache key for this admin surface. */
export const NODE_INFO_KEY = "admin-comfyui-workflows:node-info";

/**
 * The live /object_info record for this surface, through the shared bounded-TTL
 * discovery cache; failures are not cached and propagate to the caller.
 * @returns {Promise<Record<string, ComfyUINodeInfo>>}
 */
export async function cachedNodeInfo(): Promise<Record<string, ComfyUINodeInfo>> {
  return cachedDiscovery<Record<string, ComfyUINodeInfo>>(
    NODE_INFO_KEY,
    () => new ComfyUIEditProvider().getNodeInfo(),
    { shouldCache: (value,) => value !== undefined && value !== null, },
  );
}

/**
 * @returns {Logger}
 */
export function log(): Logger {
  return getLogger().child({ module: "admin-comfyui-workflows", },);
}

/**
 * 404 for an id that is missing, or that exists under another modality — the
 * surface must never look like it can reach an LLM or image template row.
 * @param id
 * @returns {Response}
 */
export function workflowNotFound(id: string,): Response {
  return jsonError({
    message: `Workflow ${id} not found`,
    status: HttpStatus.NotFound,
    code: ErrorCode.NotFound,
  },);
}

/**
 * 400 carrying the whole ingest error list, so the operator fixes every
 * problem in one pass instead of one round trip per error.
 * @param errors
 * @returns {Response}
 */
export function workflowInvalid(errors: string[],): Response {
  return jsonError({
    message: errors.join("; ",),
    status: HttpStatus.BadRequest,
    code: ErrorCode.BadRequest,
  },);
}

/**
 * The license fence for a write: trimmed, with blank or absent values null.
 * TypeBox has narrowed the field to string | null; the open body schema still
 * hands handlers an `unknown`, so the trim happens once here.
 * @param value - Untrusted `license` value from the request body
 * @returns {string | null}
 */
export function licenseValue(value: unknown,): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * The `params_reviewed` integer for a write, keeping an omitted value.
 * @param value - Untrusted `params_reviewed` value from the request body
 * @param current - Existing row value, used when the field is omitted
 * @returns {number}
 */
export function paramsReviewedValue(value: unknown, current: number,): number {
  if (value === undefined) { return current; }
  return value === true ? 1 : 0;
}

/** Body fields shared by create and update workflow routes. */
export const WORKFLOW_BODY_FIELDS = {
  name: t.Optional(t.String(),),
  description: t.Optional(t.String(),),
  model_family: t.Optional(t.String(),),
  min_vram: t.Optional(t.Number(),),
  category: t.Optional(t.String(),),
  parameters: t.Optional(t.Array(t.Unknown(),),),
  requiredNodes: t.Optional(t.Array(t.String(),),),
  loraSlots: t.Optional(t.Array(t.Unknown(),),),
  expectedOutputKind: t.Optional(t.String(),),
  license: t.Optional(t.Union([t.String(), t.Null(),],),),
  params_reviewed: t.Optional(t.Boolean(),),
  bindings: t.Optional(t.Unknown(),),
};
