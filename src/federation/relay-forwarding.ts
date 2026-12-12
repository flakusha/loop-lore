// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Relay-only forwarding for `/api/peer-work/run`.
 *
 * A relay has no provider chain and no local executor: every admitted workload
 * is handed to one eligible next hop, with a bounded TTL and a visited-origin
 * path. The immediate caller is authenticated by the shared peer-work chain
 * BEFORE this module runs; the next hop is authenticated with that peer's own
 * stored token. Nothing here accepts a self-reported origin or capability.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { PeerWorkloadClass, } from "../db/enums";
import type { DB, } from "../db/schema";
import type { ChunkEvent, } from "../generation/providers/types";
import { getChildLogger, } from "../logger";
import { readAssignmentMatrix, } from "./peer-assignment-matrix";
import { isPeerWorkloadClass, } from "./peer-capabilities";
import { canonicalOrigin, } from "./peer-fetch";
import { listWorkloadPeers, type WorkloadPeer, } from "./peer-registry";
import { type PeerAssignmentMatrix, resolvePeerRoute, } from "./peer-router";
import { type PeerWorkTransport, runPeerWorkload, } from "./peer-work-client";
import { encodePeerWorkChunk, PEER_HOP_PATH_HEADER, PEER_WORK_STREAM_TYPE, } from "./peer-work-wire";
import { type PeerWorkErrorCode, PeerWorkErrorCode as Codes, type PeerWorkRunRequest, } from "./peer-work-wire";
import { readPeerWorkloadToken, } from "./peer-workload-token";

export interface RelayForwardInput {
  request: PeerWorkRunRequest;
  /** Authenticated immediate caller, never a header the caller chose freely. */
  upstreamOrigin: string;
  /** Canonical origins visited before the caller, oldest first. */
  path: readonly string[];
  /** Remaining forwards, already bounded by the receiver. */
  ttl: number;
  signal?: AbortSignal;
  transport?: PeerWorkTransport;
}

export type RelayForwardResult =
  | { ok: true; chunks: ChunkEvent[]; target: string; path?: readonly string[] }
  | { ok: false; errorCode: PeerWorkErrorCode; message: string; status: number };

export interface RelayForwarder {
  forward(input: RelayForwardInput,): Promise<RelayForwardResult>;
}

/**
 * Choose one next hop from the same trusted registry the router uses. Visited
 * origins, the caller and this relay are excluded before eligibility is
 * applied, so a loop cannot be selected even if the matrix would permit it.
 * @param options
 * @returns The chosen peer, or null (fail closed).
 * @throws {Error} when the registry cannot be read.
 */
export async function selectRelayNextHop(options: {
  database: Kysely<DB>;
  selfOrigin: string;
  workloadClass: PeerWorkloadClass;
  upstreamOrigin: string;
  path: readonly string[];
},): Promise<WorkloadPeer | null> {
  const { database, selfOrigin, workloadClass, upstreamOrigin, path, } = options;
  const visited = new Set<string>([...path, upstreamOrigin, selfOrigin,],);
  const peers = (await listWorkloadPeers(database, "trusted",)).filter((peer,) => !visited.has(peer.origin,));
  // Honour the operator's assignment matrix: when a row exists, never forward
  // to a peer it excludes. A relay has no local fallback, so an absent row
  // keeps the previous all-trusted-peers behaviour instead of stranding the chain.
  const matrix = await readAssignmentMatrix(database,);
  const row = matrix.preferences[workloadClass];
  const permitted = row === undefined ? null : new Set(row,);
  const eligible = permitted === null ? peers : peers.filter((peer,) => permitted.has(peer.origin,));
  const preferences: PeerAssignmentMatrix["preferences"] = {
    [workloadClass]: eligible.map((peer,) => peer.origin),
  };

  const decision = resolvePeerRoute({
    federationEnabled: true,
    workloadClass,
    peers,
    matrix: { preferences, },
  },);

  return decision.target === "peer" ? decision.peer : null;
}

/**
 * Build a forwarder bound to one relay instance. No local execution seam is
 * passed in — the only outcome of an admitted workload is a peer attempt.
 * @param options
 * @returns The relay forwarder.
 */
export function createRelayForwarder(options: {
  database: Kysely<DB>;
  config: Config;
  /** Lazily resolved self origin — the advertised bind may open after this
   *  forwarder is constructed, so it must not be captured at boot time. */
  publicOrigin: () => string;
  encryptionKey: string;
  transport?: PeerWorkTransport;
},): RelayForwarder {
  const logger = getChildLogger("federation/relay-forwarding",);

  return {
    async forward(input: RelayForwardInput,): Promise<RelayForwardResult> {
      const { request, upstreamOrigin, path, ttl, } = input;
      const selfOrigin = canonicalOrigin(options.publicOrigin(),) ?? options.publicOrigin();
      if (!isPeerWorkloadClass(request.workloadClass,)) {
        return { ok: false, errorCode: Codes.InvalidRequest, message: "invalid peer workload request", status: 400, };
      }

      if (ttl <= 1) {
        logger?.warn("peer workload relay hop limit reached", {
          role: "relay",
          workloadClass: request.workloadClass,
          ttl,
        },);

        return {
          ok: false,
          errorCode: Codes.RelayHopLimitExceeded,
          message: "relay hop limit reached",
          status: 400,
        };
      }

      const next = await selectRelayNextHop({
        database: options.database,
        selfOrigin,
        workloadClass: request.workloadClass,
        upstreamOrigin,
        path,
      },);

      if (next === null) {
        logger?.warn("relay has no eligible next hop", {
          role: "relay",
          workloadClass: request.workloadClass,
          ttl,
          pathLength: path.length + 1,
        },);

        return {
          ok: false,
          errorCode: Codes.RelayNoNextHop,
          message: "no eligible next hop",
          status: 403,
        };
      }

      const bearer = await readPeerWorkloadToken(options.database, {
        origin: next.origin,
        encryptionKey: options.encryptionKey,
      },).catch(() => null);

      if (bearer === null) {
        logger?.warn("relay next hop has no usable credential", {
          role: "relay",
          target: next.origin,
        },);

        return {
          ok: false,
          errorCode: Codes.CredentialRejected,
          message: "next hop credential unavailable",
          status: 403,
        };
      }

      const chunks: ChunkEvent[] = [];
      const transport = input.transport ?? options.transport;
      const attempt = await runPeerWorkload({
        callerOrigin: selfOrigin,
        peer: next,
        request,
        bearer,
        hopTtl: ttl - 1,
        hopPath: [...path, upstreamOrigin,],
        ...(input.signal === undefined ? {} : { signal: input.signal, }),
        ...(transport === undefined ? {} : { transport, }),
        onChunk: (chunk,) => {
          chunks.push(chunk,);
        },
      },);

      if (!attempt.ok) {
        logger?.warn("relay next hop refused workload", {
          role: "relay",
          target: next.origin,
          code: attempt.failure.code,
        },);

        const code = attempt.failure.code;
        const namespaced = (Object.values(Codes,) as readonly string[]).includes(code,);
        return {
          ok: false,
          errorCode: namespaced ? code as PeerWorkErrorCode : Codes.Failed,
          message: namespaced ? attempt.failure.message : "next hop did not complete the workload",
          status: namespaced && attempt.failure.status >= 400 && attempt.failure.status < 600
            ? attempt.failure.status
            : 502,
        };
      }

      logger?.info("peer workload forwarded", {
        role: "relay",
        workloadClass: request.workloadClass,
        target: next.origin,
        nextNodeRole: next.nodeRole ?? "instance",
        ttl: ttl - 1,
        pathLength: path.length + 1,
      },);

      return {
        ok: true,
        chunks,
        target: next.origin,
        ...(attempt.path === undefined ? {} : { path: attempt.path, }),
      };
    },
  };
}

/** The rejection envelope the route serializes for a failed forward. */
export interface RelayRejection {
  status: number;
  errorCode: PeerWorkErrorCode;
  message: string;
}

/**
 * Stream one relay answer. All failures are decided before the first chunk, so
 * a relay never emits a partial answer and never falls through to local work.
 * The route supplies the envelope serializer; this module owns forwarding.
 */
export async function streamRelayForward(options: {
  forwarder: RelayForwarder;
  parsed: PeerWorkRunRequest;
  abort: AbortController;
  encoder: TextEncoder;
  ttl: number;
  path: string[];
  reject: (rejection: RelayRejection,) => Response;
},): Promise<Response> {
  const { forwarder, parsed, abort, encoder, ttl, path, reject, } = options;
  const result = await forwarder.forward({
    request: parsed,
    upstreamOrigin: path[path.length - 1]!,
    path: path.slice(0, -1,),
    ttl,
    signal: abort.signal,
  },).catch(() => ({
    ok: false as const,
    errorCode: Codes.Failed,
    message: "relay forwarding failed",
    status: 500,
  }));

  if (!result.ok) {
    return reject({ status: result.status, errorCode: result.errorCode, message: result.message, },);
  }

  const lines = result.chunks
    .map((chunk,) => encodePeerWorkChunk(chunk,))
    .filter((line,): line is string => line !== null);

  const stream = new ReadableStream<Uint8Array>({
    start(controller,) {
      for (const line of lines) { controller.enqueue(encoder.encode(line,),); }
      controller.close();
    },
  },);

  return new Response(stream, {
    headers: {
      "content-type": PEER_WORK_STREAM_TYPE,
      [PEER_HOP_PATH_HEADER]: (result.path ?? path).join(",",),
    },
  },);
}
