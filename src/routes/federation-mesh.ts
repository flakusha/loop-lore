// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/federation-mesh.ts — mesh content-sharing routes.
//
// Receiver side: `/api/mesh-reserve` (capacity reservation + inbound
// content-key issuance over sealed wires) and `/api/mesh-deliver`
// (envelope decrypt, hash-verify, LWW store). Mounted by `federationRoutes`
// only when `config.federation.enabled`. No secrets leak: the content key
// travels only in the reserve response over a sealed wire.
import type { Elysia, } from "elysia";
import { createMeshClock, } from "../federation/clock";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import { type MeshRouteOpts, } from "./federation-mesh-auth";
import { handleMeshDeliver, handleMeshReserve, } from "./federation-mesh-handlers";
import { mountMeshRetractApi, } from "./federation-mesh-retract";

export { authorizeMeshPeer, type MeshRouteOpts, } from "./federation-mesh-auth";

/**
 * Mount the mesh reserve/deliver routes on a federation app.
 * @param app Elysia app under construction.
 * @param opts Server config + database.
 * @returns {void}
 */
export function mountMeshApi(app: Elysia, opts: MeshRouteOpts,): void {
  // Receiver-side mesh clock: adopts sender stamps (HLC receive rule) so
  // this instance's future sends order after everything it has seen.
  const meshClock = createMeshClock();

  app.post(
    "/api/mesh-reserve",
    async ({ body, },) => handleMeshReserve(opts, body,),
    {
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        409: ErrorResponse,
        500: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Reserve inbound mesh capacity",
        description: "Trusted peers reserve bytes before pushing content. Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  app.post(
    "/api/mesh-deliver",
    async ({ body, },) => handleMeshDeliver(opts, body, meshClock,),
    {
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        403: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Receive mesh content delivery",
        description: "Decrypts, verifies, and stores a pushed content envelope (LWW). Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  mountMeshRetractApi(app, opts,);
}
