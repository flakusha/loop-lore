// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Federation discovery + instance-state endpoints.
 *
 * All routes are OPT-IN via `config.federation.enabled` (default false). When
 * federation is disabled, NO route is mounted (404), so an unprovisioned
 * instance advertises nothing to the network.
 *
 * Endpoints (NodeInfo 2.1 spec + instance-state for mesh peers):
 * - `/.well-known/nodeinfo` → links to the NodeInfo document
 * - `/nodeinfo/2.1` → software name/version, protocols, openRegistrations
 * - `/api/instance-state` → instance ID, version, protocols, uptime, coarse state
 * - `/.well-known/host-meta` → XRD `lrdd` template pointing at WebFinger
 * - `/.well-known/webfinger` → JRD for federation-consented characters only
 *
 * No secrets, user identifiers, counts, or internal topology are exposed.
 */
import { Elysia, t, } from "elysia";
import { hasUnhealthyProviders, } from "../admin/provider-health";
import { computeBuildIdentity, } from "../build/identity";
import { instanceIdFor, } from "../config/advertised-bind";
import { APP_NAME, APP_VERSION, } from "../config/constants";
import { getGossipOrigins, publicOriginOf, } from "../federation/gossip";
import { resolveLocalActor, } from "../federation/local-webfinger";
import { declaredWorkloadClasses, isRelayNode, } from "../federation/peer-capabilities";
import { type PeerWorkTransport, } from "../federation/peer-work-client";
import { createLocalPeerWorkExecutor, type PeerWorkExecutor, } from "../federation/peer-work-execute";
import { createRelayForwarder, } from "../federation/relay-forwarding";
import { buildHostMetaXrd, HOST_META_PATH, WEBFINGER_PATH, } from "../federation/webfinger";
import { getChildLogger, } from "../logger";
import {
  countOwnInstanceProjectsForGossip,
  GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,
  listOwnInstanceProjectsForGossip,
} from "../projects/project-service";
import { selfAnnounceEnabled, } from "../projects/self-announce";
import { ErrorResponse, } from "../validation/schemas";
import { type MeshRouteOpts, mountMeshApi, } from "./federation-mesh";
import { mountPeerWorkApi, } from "./federation-peer-work";
import { meshIntelEnabled, mountMeshIntelApi, } from "./honeypot-intel";
import { HttpStatus, jsonResponse, } from "./http-utils";

const NODEINFO_SCHEMA = "http://nodeinfo.diaspora.software/ns/schema/2.1";

export interface FederationRouteOpts extends MeshRouteOpts {
  /** Transport seam for relay forwards; production uses the peer client default. */
  peerWorkTransport?: PeerWorkTransport;
  /** Local executor seam for tests; production uses the normal provider chain. */
  runWorkload?: PeerWorkExecutor;
}

/** Coarse health verdict from provider health — ok | degraded. */
type CoarseState = "ok" | "degraded";
function coarseState(): CoarseState {
  return hasUnhealthyProviders() ? "degraded" : "ok";
}

/**
 * @param opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function federationRoutes(opts: FederationRouteOpts,): Elysia {
  const { config, } = opts;
  const app = new Elysia();

  if (!config.federation.enabled) {
    return app;
  }

  // Resolved per request: the advertised bind is stored only after the
  // listeners open, which happens after federationRoutes is mounted, so a
  // boot-time capture would freeze the configured (possibly ephemeral) port.
  const originOf = () => publicOriginOf(config.server,);

  // RFC 6415 host-meta pointer. WebFinger itself lives at a fixed RFC 7033
  // path, so this document is a hint for legacy resolvers — it lists no
  // actors, no counts, and nothing about internal topology.
  app.get(
    HOST_META_PATH,
    () =>
      new Response(buildHostMetaXrd(originOf(),), {
        headers: { "content-type": "application/xrd+xml; charset=utf-8", },
      },),
    {
      response: { 200: t.Any(), },
      detail: {
        summary: "WebFinger discovery pointer",
        description: "XRD lrdd template for /.well-known/webfinger. Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  // RFC 7033 WebFinger. Answers only for characters whose owner consented to
  // federation, and only for this instance's own host: an unknown handle and
  // an unpublished one both 404, so the route cannot enumerate accounts.
  app.get(
    WEBFINGER_PATH,
    async (ctx,) => {
      const resource = (ctx as { query: { resource?: string } }).query.resource;
      if (typeof resource !== "string" || resource.length === 0) {
        return jsonResponse({ error: "resource query parameter is required", }, HttpStatus.BadRequest,);
      }

      const match = await resolveLocalActor({ database: opts.database, origin: originOf(), resource, },);
      if (!match) { return new Response(null, { status: HttpStatus.NotFound, },); }
      return Response.json(match.jrd, {
        headers: { "content-type": "application/jrd+json; charset=utf-8", },
      },);
    },
    {
      response: {
        200: t.Any(),
        400: ErrorResponse,
        404: t.Any(),
      },
      detail: {
        summary: "WebFinger actor discovery",
        description: "JRD for acct: handles and actor URIs of federation-consented characters. Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  app.get(
    "/.well-known/nodeinfo",
    () => {
      return jsonResponse({
        links: [
          {
            rel: NODEINFO_SCHEMA,
            href: `${originOf()}/nodeinfo/2.1`,
          },
        ],
      },);
    },
    {
      response: { 200: t.Any(), },
      detail: {
        summary: "NodeInfo discovery",
        description: "Links to the NodeInfo 2.1 document. Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  app.get(
    "/nodeinfo/2.1",
    () => {
      return jsonResponse({
        version: "2.1",
        software: {
          name: APP_NAME,
          version: APP_VERSION,
        },
        protocols: ["activitypub",],
        services: { outbound: [], inbound: [], },
        openRegistrations: config.auth.registrationOpen,
        usage: { users: {}, },
        metadata: { instanceId: instanceIdFor(config.server,), },
      },);
    },
    {
      response: { 200: t.Any(), },
      detail: {
        summary: "NodeInfo 2.1 document",
        description: "Software name/version, protocols, registration state. No user counts.",
        tags: ["Federation",],
      },
    },
  );

  app.get(
    "/api/instance-state",
    async () => {
      const identity = await computeBuildIdentity();
      const selfInstanceId = instanceIdFor(config.server,);
      let gossipSection: {
        instanceProjects: Awaited<ReturnType<typeof listOwnInstanceProjectsForGossip>>;
        instanceProjectsTotal: number;
      } | null = null;

      if (selfAnnounceEnabled()) {
        try {
          const ownInstanceProjects = await listOwnInstanceProjectsForGossip(opts.database, selfInstanceId,);
          // The list is capped; only a full list needs the uncapped count.
          const instanceProjectsTotal = ownInstanceProjects.length < GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES
            ? ownInstanceProjects.length
            : await countOwnInstanceProjectsForGossip(opts.database, selfInstanceId,);

          gossipSection = { instanceProjects: ownInstanceProjects, instanceProjectsTotal, };
        } catch (error) {
          getChildLogger("routes/federation",)?.warn("instance-state enrolment section omitted: list failed", {
            error: String(error,),
          },);
        }
      }

      return jsonResponse({
        instanceId: selfInstanceId,
        ...(gossipSection !== null ? gossipSection : {}),
        nodeRole: config.federation?.nodeRole ?? "instance",
        software: {
          name: APP_NAME,
          version: APP_VERSION,
        },
        protocols: ["activitypub",],
        capabilities: declaredWorkloadClasses(config,),
        uptime: Math.floor(process.uptime(),),
        state: coarseState(),
        peers: getGossipOrigins(),
        buildHash: identity.buildHashShort,
        version: 1,
      },);
    },
    {
      response: { 200: t.Any(), },
      detail: {
        summary: "Instance state advertisement",
        description: "Peer-bootstrap payload: identity, version, protocols, uptime, state, buildHash. No secrets.",
        tags: ["Federation",],
      },
    },
  );

  mountMeshApi(app, opts,);
  if (meshIntelEnabled()) { mountMeshIntelApi(app, opts,); }

  // A relay participates in discovery, the registry and the workload wire,
  // but never registers a local executor: its only outcome is a next hop.
  const isRelay = isRelayNode(config,);
  getChildLogger("federation/routes",)?.info("federation node role resolved", {
    nodeRole: isRelay ? "relay" : "instance",
    workload: isRelay ? "forward" : "execute",
    capabilities: declaredWorkloadClasses(config,),
  },);

  mountPeerWorkApi(app, {
    ...opts,
    encryptionKey: config.byoKey?.encryptionKey ?? "",
    ...(isRelay
      ? {
        relay: createRelayForwarder({
          database: opts.database,
          config,
          publicOrigin: originOf,
          encryptionKey: config.byoKey?.encryptionKey ?? "",
          ...(opts.peerWorkTransport === undefined ? {} : { transport: opts.peerWorkTransport, }),
        },),
      }
      : { runWorkload: opts.runWorkload ?? createLocalPeerWorkExecutor({ config, },), }),
  },);

  return app;
}
