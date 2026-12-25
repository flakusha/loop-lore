// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The usage/quota dashboard read.
 *
 * `GET /api/admin/federation/usage` returns, per peer: link kind, trust state,
 * declared vs advertised classes, circuit state, in-flight, latency EWMA,
 * headroom, budget vs usage for performance, and storage usage — assembled by
 * the pure `buildAdminFederationView` so the projection itself is unit testable.
 *
 * No response field can carry a shared token. The projection's peer type is
 * `WorkloadPeer`, which exposes only `hasSharedToken`.
 */

import { Elysia, t, } from "elysia";
import { hasUnhealthyProviders, } from "../../admin/provider-health";
import { getAdvertisedBind, } from "../../config/advertised-bind";
import { APP_NAME, APP_VERSION, } from "../../config/constants";
import type { Config, } from "../../config/schema";
import { type AdminInstanceIdentity, buildAdminFederationView, } from "../../federation/admin-federation-view";
import { readAdminStorageUsage, } from "../../federation/admin-storage-accessor";
import { getGossipIngestSummary, publicOriginOf, } from "../../federation/gossip";
import { listWorkloadPeers, } from "../../federation/peer-registry";
import { listPerformanceBudgets, } from "../../federation/performance-quota-store";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, withPermissionAuth, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminFederationRouteOpts, } from "./federation-types";

/**
 * The identity block mirrors what `/api/instance-state` advertises (identity,
 * role, version, coarse state) without any of the peer-bootstrap data, so the
 * panel can show 'This instance' even when federation is off.
 *
 * @param config
 * @returns {AdminInstanceIdentity}
 */
function instanceIdentity(config: Config,): AdminInstanceIdentity {
  const bind = getAdvertisedBind();
  // `server` is required by the schema; the guard keeps a partial config (a
  // route mounted directly in tests) from turning the identity block into a 500.
  const server = config.server;
  return {
    instanceId: server ? `${server.host}:${bind?.httpPort ?? server.port}` : "",
    origin: server ? publicOriginOf(server,) : "",
    nodeRole: config.federation?.nodeRole ?? "instance",
    software: { name: APP_NAME, version: APP_VERSION, },
    state: hasUnhealthyProviders() ? "degraded" : "ok",
  };
}

/**
 * The dashboard read. Gated on the existing `admin.system` permission, and it
 * reports the OFF state rather than refusing, so the panel can render an
 * explicit 'federation is off' view instead of an error toast.
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function federationUsageRoutes(opts: AdminFederationRouteOpts, prefix = "/api",) {
  const db = opts.database;
  return new Elysia({ name: "admin-federation-usage", },)
    .get(`${prefix}/admin/federation/usage`, async (ctx,) => {
      return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
        const instance = instanceIdentity(opts.config,);
        if (!opts.federationEnabled) {
          return jsonResponse({ enabled: false, instance, peers: [], storage: null, },);
        }

        // Sequential rather than `Promise.all`: the repo bans it (an unhandled
        // rejection in one leg would strand the others), and these are three
        // indexed reads on one connection that gain nothing from overlapping.
        const peers = await listWorkloadPeers(db,);
        const budgets = await listPerformanceBudgets(db,);
        const storage = await readAdminStorageUsage({ database: db, },);

        return jsonResponse({
          enabled: true,
          ...buildAdminFederationView({ peers, budgets, storage, instance, gossipIngest: getGossipIngestSummary(), },),
        },);
      },);
    }, { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, }, },);
}
