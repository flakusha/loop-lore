// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness permission approval API (TASK-permission-approval-flow): list the
 * ACP permission asks parked for a human and resolve them. Any authenticated
 * caller may use it: an admin sees/decides every ask, a non-admin only their
 * own (the queue re-checks ownership in resolve). The queue lives on the
 * composed runtime (`getHarnessRuntime().permissions`), so a disabled/unbooted
 * integration reads 503 — the flow is inert, never auto-anything.
 *
 * Approve sends `allow_once`, deny sends `reject_once`; `allow_always`/
 * `reject_always` are deliberately not offered (no grant persistence).
 */
import { Elysia, t, } from "elysia";
import {
  HarnessPermissionDecisionResponse,
  HarnessPermissionsResponse,
} from "../../frontend/alpine/admin-harness-schema";
import { PERMISSION_FAILURE, } from "../../integrations/harness/permission-failure";
import type { PermissionDecider, PermissionDecision, } from "../../integrations/harness/permission-queue";
import { getHarnessRuntime, } from "../../integrations/harness/runtime";
import { getChildLogger, } from "../../logger";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, requireUserId, } from "../http-utils";

/** Error when the runtime (and with it the queue) is not composed. */
const NOT_COMPOSED = {
  message: "harness runtime not composed — the ACP integration is disabled or not booted",
  status: HttpStatus.ServiceUnavailable,
  code: ErrorCode.ServiceUnavailable,
} as const;

/**
 * The caller as the queue authorizes it: the entry id is never the sole
 * authority, so the queue re-checks the ask's owner against this identity.
 * @param ctx - the Elysia context carrying the authenticated caller
 * @returns the decider identity.
 */
export function deciderOf(ctx: unknown,): PermissionDecider {
  const principal = ctx as { userId?: string; userRole?: string };
  return { userId: principal.userId ?? "", isAdmin: can(principal.userRole, "admin.system",), };
}

/** Require an authenticated caller; ownership is enforced per ask, not here. */
export function requireCaller(ctx: unknown,): Response | undefined {
  const userId = requireUserId(ctx,);
  return typeof userId === "string" ? undefined : userId;
}

/**
 * Map one queue decision Result to an HTTP response.
 * @param id - the addressed request id (echoed in failures)
 * @param decision - the human decision to apply
 * @param decider - the caller, re-checked by the queue against the ask's owner
 * @returns the JSON response.
 */
function decide(
  id: string,
  decision: PermissionDecision,
  decider: PermissionDecider,
): ReturnType<typeof jsonResponse> | ReturnType<typeof jsonError> {
  const queue = getHarnessRuntime()?.permissions;
  if (!queue) { return jsonError(NOT_COMPOSED,); }

  const result = queue.resolve({ id, decision, decider, },);
  if (result.ok) { return jsonResponse({ ok: true, },); }

  // A vanished ask is gone (404); a live ask the decision could not reach is
  // a service failure (503) the operator can retry. A refusal is a gone ask
  // too - the harness answered, but not with the decision - and it keeps its
  // own code, so a client can tell "refused" from "the ask is gone" without
  // reading the message.
  // The ask is not this caller's to decide: 403, never a silent drop. The
  // refusal is auditable at the route, where the caller id is in scope.
  if (result.code === PERMISSION_FAILURE.notOwner) {
    getChildLogger("routes.harness",)?.warn("harness permission decision refused: not owner", {
      askId: id,
      decider: decider.userId,
      code: result.code,
    },);

    return jsonError({
      message: result.message,
      status: HttpStatus.Forbidden,
      code: ErrorCode.Forbidden,
    },);
  }

  if (result.code === PERMISSION_FAILURE.refused) {
    return jsonError({
      message: result.message,
      status: HttpStatus.NotFound,
      code: ErrorCode.PermissionRefused,
    },);
  }

  const gone = result.code === PERMISSION_FAILURE.unknownRequest || result.code === PERMISSION_FAILURE.askGone;
  return jsonError({
    message: result.message,
    status: gone ? HttpStatus.NotFound : HttpStatus.ServiceUnavailable,
    code: gone ? ErrorCode.NotFound : ErrorCode.ServiceUnavailable,
  },);
}

/**
 * Build the harness permission route plugin.
 * @param prefix - Mount prefix. Authenticated callers reach it; the queue
 *   scopes non-admin calls to their own asks.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessPermissionRoutes(prefix = "/api/v1",) {
  const guard = requireCaller;
  const denied = { 403: ErrorResponse, } as const;
  const params = { params: t.Object({ id: t.String({},), },), } as const;
  /** Shared approve/deny response contract — one source of truth. */
  const decisionResponse = {
    response: { 200: HarnessPermissionDecisionResponse, 404: ErrorResponse, 503: ErrorResponse, ...denied, },
  } as const;

  return new Elysia({ name: "harness-permissions", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .get(`${prefix}/harness/permissions`, (ctx,) => {
          const queue = getHarnessRuntime()?.permissions;
          if (!queue) { return jsonError(NOT_COMPOSED,); }

          const decider = deciderOf(ctx,);
          const items = queue.listPending();
          return jsonResponse({
            items: decider.isAdmin ? items : items.filter((entry,) => entry.ownerUserId === decider.userId),
          },);
        }, {
          response: { 200: HarnessPermissionsResponse, ...denied, },
        },)
        .post(`${prefix}/harness/permissions/:id/approve`, (ctx,) => {
          return decide((ctx.params as { id: string }).id, "approve", deciderOf(ctx,),);
        }, { ...params, ...decisionResponse, },)
        .post(`${prefix}/harness/permissions/:id/deny`, (ctx,) => {
          return decide((ctx.params as { id: string }).id, "deny", deciderOf(ctx,),);
        }, { ...params, ...decisionResponse, },),);
}
