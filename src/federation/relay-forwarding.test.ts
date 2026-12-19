// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * End-to-end relay chain over the real `/api/peer-work/run` route. Only the
 * transport and the terminal executor are seams; every authorization, TTL,
 * loop and route decision runs through the production code.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import type { Elysia, } from "elysia";
import type { Config, } from "../config/schema";
import { type ChunkEvent, type GenerateResponse, } from "../generation/providers/types";
import { federationRoutes, } from "../routes/federation";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { setPeerState, touchPeer, } from "./coordinator";
import { writeAssignmentMatrix, } from "./peer-assignment-matrix";
import { listWorkloadPeers, savePeerWorkload, } from "./peer-registry";
import { type PeerWorkTransport, } from "./peer-work-client";
import { type PeerWorkExecutor, } from "./peer-work-execute";
import {
  assemblePeerWorkChunks,
  parsePeerWorkChunkLine,
  PEER_HOP_PATH_HEADER,
  PEER_HOP_TTL_HEADER,
  PEER_ORIGIN_HEADER,
  PEER_WORK_RUN_PATH,
  PEER_WORK_STREAM_TYPE,
  PeerWorkErrorCode,
  type PeerWorkRunRequest,
  readPeerWorkErrorCode,
} from "./peer-work-wire";
import {
  createRelayForwarder,
  type RelayRejection,
  selectRelayNextHop,
  streamRelayForward,
} from "./relay-forwarding";

const KEY = "relay-chain-key";
const TOKEN = "relay-chain-token";
const ORIGIN = "https://origin.example";
const RELAY1 = "https://relay1.example";
const RELAY2 = "https://relay2.example";
const TERMINAL = "https://terminal.example";
const REQUEST: PeerWorkRunRequest = {
  workloadClass: "chat",
  assignmentKey: "chain-1",
  provider: "local",
  model: "test",
  messages: [{ role: "user", content: "hello", },],
};

let fixtures: TestDb[] = [];

afterEach(async () => {
  for (const fixture of fixtures) { await destroyTestDb(fixture,); }
  fixtures = [];
},);

/** One node's config; the role is the only difference between relay and instance. */
function config(publicOrigin: string, role: "relay" | "instance",): Config {
  return {
    server: { host: new URL(publicOrigin,).hostname, port: 443, publicOrigin, },
    auth: { registrationOpen: false, },
    byoKey: { encryptionKey: KEY, },
    federation: {
      enabled: true,
      nodeRole: role,
      seeds: [],
      peers: [],
      meshPsk: "relay-chain-psk",
      duplication: { mode: "trusted", peers: [], },
      workloadOffload: { classes: ["chat",], },
    },
  } as unknown as Config;
}

/** Register a peer with an explicit admin grant; no gossip shortcut. */
async function grant(db: TestDb, origin: string, forwarder: boolean,): Promise<void> {
  await savePeerWorkload(db.db, {
    origin,
    encryptionKey: KEY,
    authMode: "tls",
    workloadTrust: true,
    allowedWorkloadClasses: ["chat",],
    sharedToken: TOKEN,
  },);

  await setPeerState(db.db, origin, "trusted",);
  await touchPeer(db.db, origin, {
    capabilities: forwarder ? ["chat", "relay",] : ["chat",],
    nodeRole: forwarder ? "relay" : "instance",
  },);
}

async function buildChain(options: {
  secondRelay?: boolean;
  secondHopToken?: boolean;
} = {},): Promise<{
  send: (overrides?: Record<string, string>,) => Promise<Response>;
  raw: (headers: Record<string, string>,) => Promise<Response>;
  app: (origin: string,) => Elysia;
  executions: () => number;
  peers: () => Promise<Awaited<ReturnType<typeof listWorkloadPeers>>>;
}> {
  const apps = new Map<string, Elysia>();
  let executions = 0;
  const transport: PeerWorkTransport = async ({ url, headers, body, signal, },) => {
    const target = new URL(url,).origin;
    const app = apps.get(target,);
    if (app === undefined) { throw new Error(`no node registered for ${target}`,); }
    return app.handle(
      new Request(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body,),
        signal,
      },),
    );
  };

  const first = await createTestDb();
  fixtures.push(first,);
  await grant(first, ORIGIN, false,);
  if (options.secondRelay !== false) { await grant(first, RELAY2, true,); }

  const second = await createTestDb();
  fixtures.push(second,);
  await grant(second, RELAY1, true,);
  await grant(second, TERMINAL, false,);
  if (options.secondHopToken === false) {
    second.sqlite.run("UPDATE mesh_peers SET shared_token_enc = NULL WHERE origin = ?", [TERMINAL,],);
  }

  const terminal = await createTestDb();
  fixtures.push(terminal,);
  await grant(terminal, RELAY2, true,);
  const executor: PeerWorkExecutor = {
    run: async ({ onChunk, },) => {
      executions++;
      const response: GenerateResponse = {
        content: "ok",
        finishReason: "stop",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
      };

      onChunk({ type: "content", content: "ok", } as ChunkEvent,);
      onChunk({
        type: "done",
        finishReason: response.finishReason,
        usage: response.usage,
      } as ChunkEvent,);

      return response;
    },
  };

  apps.set(
    RELAY1,
    federationRoutes({
      config: config(RELAY1, "relay",),
      database: first.db,
      peerWorkTransport: transport,
    },),
  );

  apps.set(
    RELAY2,
    federationRoutes({
      config: config(RELAY2, "relay",),
      database: second.db,
      peerWorkTransport: transport,
    },),
  );

  apps.set(
    TERMINAL,
    federationRoutes({
      config: config(TERMINAL, "instance",),
      database: terminal.db,
      runWorkload: executor,
    },),
  );

  const raw = async (headers: Record<string, string>,): Promise<Response> => {
    const app = apps.get(RELAY1,)!;
    return app.handle(
      new Request(`${RELAY1}${PEER_WORK_RUN_PATH}`, {
        method: "POST",
        headers,
        body: JSON.stringify(REQUEST,),
      },),
    );
  };

  return {
    raw,
    send: (overrides = {},) =>
      raw({
        "content-type": "application/json",
        [PEER_ORIGIN_HEADER]: ORIGIN,
        authorization: `Bearer ${TOKEN}`,
        [PEER_HOP_TTL_HEADER]: "3",
        ...overrides,
      },),
    app: (origin,) => apps.get(origin,)!,
    executions: () => executions,
    peers: () => listWorkloadPeers(first.db, "trusted",),
  };
}

async function contentOf(response: Response,): Promise<string> {
  const lines = (await response.text()).split("\n",).filter((line,) => line.trim() !== "");
  const chunks = lines
    .map((line,) => parsePeerWorkChunkLine(line,))
    .filter((chunk,): chunk is ChunkEvent => chunk !== null);

  return assemblePeerWorkChunks(chunks,)?.content ?? "";
}

describe("relay forwarding", () => {
  test("three-hop chain succeeds in TTL with a visible hop path", async () => {
    const chain = await buildChain();
    const response = await chain.send();

    expect(response.status,).toBe(200,);
    expect(response.headers.get(PEER_HOP_PATH_HEADER,),).toBe(`${ORIGIN},${RELAY1},${RELAY2}`,);
    expect(await contentOf(response,),).toBe("ok",);
    expect(chain.executions(),).toBe(1,);

    const nextHop = (await chain.peers()).find((peer,) => peer.origin === RELAY2);
    expect(nextHop?.nodeRole,).toBe("relay",);
    expect(nextHop?.advertisedWorkloadClasses,).toContain("relay",);
  });

  test("a repeated origin is refused and a visited hop is never selected", async () => {
    const chain = await buildChain();

    const repeated = await chain.send({ [PEER_HOP_PATH_HEADER]: ORIGIN, },);
    expect(repeated.status,).toBe(400,);
    expect(readPeerWorkErrorCode(await repeated.json(),),).toBe(PeerWorkErrorCode.RelayLoopDetected,);

    const visited = await chain.send({ [PEER_HOP_PATH_HEADER]: RELAY2, },);
    expect(visited.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await visited.json(),),).toBe(PeerWorkErrorCode.RelayNoNextHop,);
    expect(chain.executions(),).toBe(0,);
  });

  test("missing, tampered and unavailable per-hop credentials are refused", async () => {
    const chain = await buildChain();

    const missing = await chain.raw({
      "content-type": "application/json",
      [PEER_ORIGIN_HEADER]: ORIGIN,
      [PEER_HOP_TTL_HEADER]: "3",
    },);

    expect(missing.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await missing.json(),),).toBe(PeerWorkErrorCode.CredentialRejected,);

    const tampered = await chain.send({ authorization: "Bearer tampered", },);
    expect(tampered.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await tampered.json(),),).toBe(PeerWorkErrorCode.CredentialRejected,);

    const noNextCredential = await buildChain({ secondHopToken: false, },);
    const refused = await noNextCredential.send();
    expect(refused.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await refused.json(),),).toBe(PeerWorkErrorCode.CredentialRejected,);
    expect(noNextCredential.executions(),).toBe(0,);
  });

  test("TTL bounds the chain before terminal execution", async () => {
    const chain = await buildChain();
    const refused = await chain.send({ [PEER_HOP_TTL_HEADER]: "2", },);

    expect(refused.status,).toBe(400,);
    expect(readPeerWorkErrorCode(await refused.json(),),).toBe(PeerWorkErrorCode.RelayHopLimitExceeded,);
    expect(chain.executions(),).toBe(0,);
  });

  test("a relay with no eligible next hop fails closed without local execution", async () => {
    const chain = await buildChain({ secondRelay: false, },);
    const refused = await chain.send();

    expect(refused.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await refused.json(),),).toBe(PeerWorkErrorCode.RelayNoNextHop,);
    expect(chain.executions(),).toBe(0,);
  });

  test("a gossip-learned origin gains no workload trust without an admin grant", async () => {
    const fixture = await createTestDb();
    fixtures.push(fixture,);
    const gossip = "https://gossip.example";
    await touchPeer(fixture.db, gossip, {
      capabilities: ["chat", "relay",],
      nodeRole: "relay",
    },);

    const trusted = await listWorkloadPeers(fixture.db, "trusted",);
    expect(trusted.some((peer,) => peer.origin === gossip),).toBe(false,);

    const app = federationRoutes({
      config: config(RELAY1, "relay",),
      database: fixture.db,
    },);

    const response = await app.handle(
      new Request(`${RELAY1}${PEER_WORK_RUN_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [PEER_ORIGIN_HEADER]: gossip,
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify(REQUEST,),
      },),
    );

    expect(response.status,).toBe(403,);
    expect(readPeerWorkErrorCode(await response.json(),),).toBe(PeerWorkErrorCode.PeerUntrusted,);
  });

  test("the default instance path still executes locally", async () => {
    const chain = await buildChain();
    const response = await chain.app(TERMINAL,).handle(
      new Request(`${TERMINAL}${PEER_WORK_RUN_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [PEER_ORIGIN_HEADER]: RELAY2,
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify(REQUEST,),
      },),
    );

    expect(response.status,).toBe(200,);
    expect(await contentOf(response,),).toBe("ok",);
    expect(chain.executions(),).toBe(1,);
  });
});

describe("relay forwarder unit surface", () => {
  test("selectRelayNextHop returns the eligible peer", async () => {
    const fixture = await createTestDb();
    fixtures.push(fixture,);
    const hop = "https://hop.example";
    await grant(fixture, hop, false,);

    const next = await selectRelayNextHop({
      database: fixture.db,
      selfOrigin: ORIGIN,
      workloadClass: "chat",
      upstreamOrigin: "https://caller.example",
      path: [],
    },);

    expect(next?.origin,).toBe(hop,);
  });

  test("selectRelayNextHop honours the assignment matrix", async () => {
    const fixture = await createTestDb();
    fixtures.push(fixture,);
    const allowed = "https://allowed.example";
    const excluded = "https://excluded.example";
    await grant(fixture, allowed, false,);
    await grant(fixture, excluded, false,);
    await writeAssignmentMatrix({
      database: fixture.db,
      matrix: { preferences: { chat: [allowed,], }, },
    },);

    const next = await selectRelayNextHop({
      database: fixture.db,
      selfOrigin: ORIGIN,
      workloadClass: "chat",
      upstreamOrigin: "https://caller.example",
      path: [],
    },);

    expect(next?.origin,).toBe(allowed,);
  });

  test("selectRelayNextHop fails closed when every peer is visited or untrusted", async () => {
    const fixture = await createTestDb();
    fixtures.push(fixture,);
    const hop = "https://visited.example";
    await grant(fixture, hop, false,);

    const visited = await selectRelayNextHop({
      database: fixture.db,
      selfOrigin: ORIGIN,
      workloadClass: "chat",
      upstreamOrigin: "https://caller.example",
      path: [hop,],
    },);

    expect(visited,).toBeNull();

    const caller = await selectRelayNextHop({
      database: fixture.db,
      selfOrigin: ORIGIN,
      workloadClass: "chat",
      upstreamOrigin: hop,
      path: [],
    },);

    expect(caller,).toBeNull();

    const empty = await createTestDb();
    fixtures.push(empty,);
    const none = await selectRelayNextHop({
      database: empty.db,
      selfOrigin: ORIGIN,
      workloadClass: "chat",
      upstreamOrigin: "https://caller.example",
      path: [],
    },);

    expect(none,).toBeNull();
  });

  test("createRelayForwarder rejects invalid requests and spent TTLs before touching the registry", async () => {
    const fixture = await createTestDb();
    fixtures.push(fixture,);
    const forwarder = createRelayForwarder({
      database: fixture.db,
      config: config(ORIGIN, "relay",),
      publicOrigin: () => ORIGIN,
      encryptionKey: KEY,
    },);

    const badClass = { ...REQUEST, workloadClass: "bogus", } as unknown as PeerWorkRunRequest;
    const invalid = await forwarder.forward({
      request: badClass,
      upstreamOrigin: ORIGIN,
      path: [],
      ttl: 3,
    },);

    expect(invalid.ok,).toBe(false,);
    if (!invalid.ok) {
      expect(invalid.errorCode,).toBe(PeerWorkErrorCode.InvalidRequest,);
      expect(invalid.status,).toBe(400,);
    }

    const spent = await forwarder.forward({
      request: REQUEST,
      upstreamOrigin: ORIGIN,
      path: [],
      ttl: 1,
    },);

    expect(spent.ok,).toBe(false,);
    if (!spent.ok) {
      expect(spent.errorCode,).toBe(PeerWorkErrorCode.RelayHopLimitExceeded,);
      expect(spent.status,).toBe(400,);
    }
  });

  test("streamRelayForward streams full answers with the visited path", async () => {
    const chunks: ChunkEvent[] = [
      { type: "content", content: "ok", } as ChunkEvent,
      {
        type: "done",
        finishReason: "stop",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
      } as ChunkEvent,
    ];

    const response = await streamRelayForward({
      forwarder: {
        forward: async () => ({ ok: true as const, chunks, target: TERMINAL, }),
      },
      parsed: REQUEST,
      abort: new AbortController(),
      encoder: new TextEncoder(),
      ttl: 2,
      path: [ORIGIN, RELAY1,],
      reject: (rejection,) => new Response(JSON.stringify(rejection,), { status: rejection.status, },),
    },);

    expect(response.status,).toBe(200,);
    expect(response.headers.get("content-type",),).toBe(PEER_WORK_STREAM_TYPE,);
    expect(response.headers.get(PEER_HOP_PATH_HEADER,),).toBe(`${ORIGIN},${RELAY1}`,);
    expect(await contentOf(response,),).toBe("ok",);
  });

  test("streamRelayForward serializes forward failures without emitting chunks", async () => {
    let rejected: RelayRejection | null = null as RelayRejection | null;
    const response = await streamRelayForward({
      forwarder: {
        forward: async () => ({
          ok: false as const,
          errorCode: PeerWorkErrorCode.CredentialRejected,
          message: "nope",
          status: 403,
        }),
      },
      parsed: REQUEST,
      abort: new AbortController(),
      encoder: new TextEncoder(),
      ttl: 2,
      path: [ORIGIN,],
      reject: (rejection,) => {
        rejected = rejection;
        return new Response(JSON.stringify(rejection,), { status: rejection.status, },);
      },
    },);

    expect(response.status,).toBe(403,);
    expect(rejected === null ? "unset" : rejected.errorCode,).toBe(PeerWorkErrorCode.CredentialRejected,);

    let crashed: RelayRejection | null = null as RelayRejection | null;
    const failed = await streamRelayForward({
      forwarder: {
        forward: async () => {
          throw new Error("boom",);
        },
      },
      parsed: REQUEST,
      abort: new AbortController(),
      encoder: new TextEncoder(),
      ttl: 2,
      path: [ORIGIN,],
      reject: (rejection,) => {
        crashed = rejection;
        return new Response(JSON.stringify(rejection,), { status: rejection.status, },);
      },
    },);

    expect(failed.status,).toBe(500,);
    expect(crashed === null ? -1 : crashed.status,).toBe(500,);
  });
});
