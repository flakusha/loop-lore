// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Project enrolment lifecycle routes (enrol, heartbeat, revoke, instances) —
 * pure move out of `projects.ts`; see that facade for registration order.
 */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  enrolInstanceProject,
  instanceCapsError,
  instanceIdError,
  InstanceProjectCredentialConflictError,
  listInstanceProjects,
  revokeInstanceProject,
  touchInstanceProjectHeartbeat,
} from "../../projects/project-service";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import {
  bodyRecord,
  callerFor,
  instanceNotFound,
  projectGuard,
  projectNotFound,
  projectVisible,
  type ScopedCtx,
  scopeFor,
  summaryBody,
  validationError,
  writeKindError,
} from "./projects-shared";

export function projectEnrolRoutes(
  { database, }: { database: Kysely<DB> },
  prefix: string,
) {
  return new Elysia({ name: "harness-projects-enrol", },)
    .guard({ beforeHandle: projectGuard, }, (app,) =>
      app
        .post(`${prefix}/projects/:projectId/enrol`, async (ctx,) => {
          const denied = writeKindError(ctx as ScopedCtx,);
          if (denied !== undefined) { return denied; }
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          const body = bodyRecord(ctx,);
          const idMessage = instanceIdError(body.instanceId,);
          if (idMessage !== null) { return validationError(idMessage,); }
          const capsMessage = instanceCapsError(body.caps,);
          if (capsMessage !== null) { return validationError(capsMessage,); }

          try {
            const enrolled = await enrolInstanceProject(database, {
              instanceId: body.instanceId as string,
              projectId,
              caps: body.caps as string[] | undefined,
              caller: callerFor(ctx as ScopedCtx,),
            },);

            return jsonResponse(enrolled,);
          } catch (error) {
            if (error instanceof InstanceProjectCredentialConflictError) {
              return jsonError({
                message: error.message,
                status: HttpStatus.Conflict,
                code: ErrorCode.Conflict,
              },);
            }

            throw error;
          }
        }, {
          response: {
            200: summaryBody,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
          },
        },)
        .post(`${prefix}/projects/:projectId/heartbeat`, async (ctx,) => {
          const denied = writeKindError(ctx as ScopedCtx,);
          if (denied !== undefined) { return denied; }
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          const body = bodyRecord(ctx,);
          const idMessage = instanceIdError(body.instanceId,);
          if (idMessage !== null) { return validationError(idMessage,); }

          const touched = await touchInstanceProjectHeartbeat(database, {
            instanceId: body.instanceId as string,
            projectId,
            caller: callerFor(ctx as ScopedCtx,),
          },);

          if (touched === null) { return instanceNotFound(projectId, body.instanceId as string,); }

          return jsonResponse({
            instanceId: touched.instanceId,
            projectId: touched.projectId,
            lastHeartbeatAt: touched.lastHeartbeatAt,
          },);
        }, {
          response: {
            200: summaryBody,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },)
        .delete(`${prefix}/projects/:projectId/enrol`, async (ctx,) => {
          const denied = writeKindError(ctx as ScopedCtx,);
          if (denied !== undefined) { return denied; }
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          const instanceId = (ctx.query as { instanceId?: unknown }).instanceId;
          const idMessage = instanceIdError(instanceId,);
          if (idMessage !== null) { return validationError(idMessage,); }

          const revoked = await revokeInstanceProject(database, {
            instanceId: instanceId as string,
            projectId,
            caller: callerFor(ctx as ScopedCtx,),
          },);

          if (!revoked) { return instanceNotFound(projectId, instanceId as string,); }

          return jsonResponse({ instanceId: instanceId as string, projectId, revoked: true, },);
        }, {
          response: {
            200: summaryBody,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },)
        .get(`${prefix}/projects/:projectId/instances`, async (ctx,) => {
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          return jsonResponse({ instances: await listInstanceProjects(database, projectId,), },);
        }, {
          response: { 200: summaryBody, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
        },),);
}
