// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the mesh gossip driver.
 *
 * Clock and fetch are injected — no real timers, no network.
 */
import { afterEach, beforeAll, describe, expect, test, } from "bun:test";
import { resetAdvertisedBindForTests, setAdvertisedBind, } from "../config/advertised-bind";
import type { FederationPeerTrustConfig, } from "../config/schema";
import { createLogger, } from "../logger";
import { getGossipOrigins, getGossipService, publicOriginOf, resetGossipService, } from "./gossip";
import { GossipService, } from "./gossip-service";
import type { PeerFetch, } from "./peer-fetch";
import type { PeerPinVerifier, } from "./spki-pin";

function clock(startMs = 1_000_000,): { now: () => number; advance: (ms: number,) => void } {
  let t = startMs;
  return {
    now: () => t,
    advance: (ms: number,) => {
      t += ms;
    },
  };
}

interface StubHandler {
  body?: unknown;
  fail?: boolean;
  status?: number;
  deferred?: boolean;
}

function stubFetch(
  handlers: Record<string, StubHandler>,
  calls: { url: string; trust: FederationPeerTrustConfig | undefined }[] = [],
): { fetchImpl: PeerFetch; release: (url: string,) => void } {
  const gates = new Map<string, () => void>();
  const fetchImpl: PeerFetch = async (url, trust,) => {
    calls.push({ url, trust, },);
    const origin = url.replace(/\/api\/instance-state$/, "",);
    const handler = handlers[origin];
    if (!handler || handler.fail) {
      throw new Error(`unreachable: ${origin}`,);
    }

    if (handler.deferred) {
      await new Promise<void>((resolve,) => {
        gates.set(url, resolve,);
      },);
    }

    if (handler.status !== undefined && handler.status !== 200) {
      return { ok: false, status: handler.status, body: null, };
    }

    return { ok: true, status: 200, body: handler.body ?? {}, };
  };

  return {
    fetchImpl,
    release: (url: string,) => gates.get(url,)?.(),
  };
}

describe("publicOriginOf", () => {
  afterEach(() => {
    resetAdvertisedBindForTests();
  },);

  test("explicit publicOrigin wins", () => {
    const server = { host: "localhost", port: 3000, publicOrigin: "https://lore.example.com", };
    expect(publicOriginOf(server,),).toBe("https://lore.example.com",);
  });

  test("https uses httpsPort when configured", () => {
    const server = { host: "localhost", port: 3000, httpsPort: 3443, tls: { key: "k", cert: "c", }, };
    expect(publicOriginOf(server,),).toBe("https://localhost:3443",);
  });

  test("http fallback otherwise", () => {
    const server = { host: "localhost", port: 3000, };
    expect(publicOriginOf(server,),).toBe("http://localhost:3000",);
  });

  test("advertised bind ports win over the configured defaults", () => {
    setAdvertisedBind({ httpPort: 41000, httpsPort: 41001, },);
    expect(publicOriginOf({ host: "localhost", port: 3000, },),).toBe("http://localhost:41000",);
    expect(
      publicOriginOf({ host: "localhost", port: 3000, httpsPort: 3443, tls: { key: "k", cert: "c", }, },),
    ).toBe("https://localhost:41001",);
  });

  test("advertised bind feeds the https port when httpsPort is unset", () => {
    setAdvertisedBind({ httpPort: 41000, httpsPort: 41001, },);
    expect(
      publicOriginOf({ host: "localhost", port: 3000, tls: { key: "k", cert: "c", }, },),
    ).toBe("https://localhost:41001",);
  });
});

describe("GossipService — verdict policy", () => {
  test("seeds start pending, explicit config peers start trusted", () => {
    const c = clock();
    const svc = new GossipService({
      seeds: ["https://seed.example.com", "not-a-url",],
      trusted: ["https://peer.example.com",],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
    },);

    expect(svc.getPeer("https://seed.example.com",)?.state,).toBe("pending",);
    expect(svc.getPeer("https://peer.example.com",)?.state,).toBe("trusted",);
    expect(svc.origins(),).toHaveLength(2,);
    expect(svc.currentTick,).toBe(0,);
    svc.start();
    svc.stop();
  });
});

describe("GossipService — pollOnce", () => {
  test("alive peers heartbeat; dead peers go stale and sweep evicts them", async () => {
    const c = clock();
    const { fetchImpl, } = stubFetch({
      "https://alive.example.com": { body: { peers: [], }, },
      "https://dead.example.com": { fail: true, },
    },);

    const svc = new GossipService({
      seeds: ["https://alive.example.com", "https://dead.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      ttl: 1_000,
      now: c.now,
      fetchImpl,
    },);

    const first = await svc.pollOnce();
    expect(first,).toEqual({ tick: 1, polled: 2, alive: 1, discovered: 0, },);
    expect(svc.getPeer("https://alive.example.com",)?.lastSeq,).toBe(1,);

    c.advance(2_000,);
    const second = await svc.pollOnce();
    expect(second.alive,).toBe(1,);
    expect(svc.getPeer("https://dead.example.com",),).toBeUndefined();
    expect(svc.getPeer("https://alive.example.com",)?.lastSeq,).toBe(2,);
    svc.stop();
  });

  test("non-200 responses are misses, not heartbeats", async () => {
    const c = clock();
    const { fetchImpl, } = stubFetch({
      "https://flaky.example.com": { status: 503, },
    },);

    const svc = new GossipService({
      seeds: ["https://flaky.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
    },);

    const summary = await svc.pollOnce();
    expect(summary,).toEqual({ tick: 1, polled: 1, alive: 0, discovered: 0, },);
    expect(svc.getPeer("https://flaky.example.com",)?.lastSeq,).toBe(-1,);
    svc.stop();
  });

  test("stale async responses from an older tick are rejected", async () => {
    const c = clock();
    const handlers: Record<string, StubHandler> = {
      "https://slow.example.com": { body: { peers: [], }, deferred: true, },
    };

    const { fetchImpl, release, } = stubFetch(handlers,);
    const svc = new GossipService({
      seeds: ["https://slow.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
    },);

    const slowUrl = "https://slow.example.com/api/instance-state";
    const poll1 = svc.pollOnce();
    // Let poll 1 issue its request, then run a full fast poll 2 first.
    await Promise.resolve();
    const slow = handlers["https://slow.example.com"];
    if (!slow) { throw new Error("stub misconfigured",); }
    slow.deferred = false;
    const summary2 = await svc.pollOnce();
    expect(summary2.tick,).toBe(2,);
    release(slowUrl,);
    const summary1 = await poll1;
    expect(summary1.tick,).toBe(1,);
    // The late tick-1 heartbeat must not rewind the tick-2 state.
    expect(svc.getPeer("https://slow.example.com",)?.lastSeq,).toBe(2,);
    svc.stop();
  });

  test("gossip-learned peers stay pending; self/invalid/capped entries skipped", async () => {
    const c = clock();
    const many = Array.from({ length: 200, }, (_, i,) => `https://peer-${i}.example.com`,);
    const { fetchImpl, } = stubFetch({
      "https://seed.example.com": {
        body: {
          peers: [
            "https://new.example.com",
            "http://localhost:3000",
            "gopher://bad.example.com",
            "https://seed.example.com",
            ...many,
          ],
        },
      },
    },);

    const svc = new GossipService({
      seeds: ["https://seed.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      maxPayloadPeers: 8,
      now: c.now,
      fetchImpl,
    },);

    const summary = await svc.pollOnce();
    expect(summary.discovered,).toBeGreaterThan(0,);
    expect(summary.discovered,).toBeLessThanOrEqual(8,);
    expect(svc.getPeer("https://new.example.com",)?.state,).toBe("pending",);
    expect(svc.getPeer("http://localhost:3000",),).toBeUndefined();
    expect(svc.getPeer("gopher://bad.example.com",),).toBeUndefined();
    svc.stop();
  });

  test("table-size cap stops discovery", async () => {
    const c = clock();
    const many = Array.from({ length: 10, }, (_, i,) => `https://p-${i}.example.com`,);
    const { fetchImpl, } = stubFetch({
      "https://seed.example.com": { body: { peers: many, }, },
    },);

    const svc = new GossipService({
      seeds: ["https://seed.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      maxTableSize: 3,
      now: c.now,
      fetchImpl,
    },);

    const summary = await svc.pollOnce();
    expect(summary.discovered,).toBe(2,);
    expect(svc.origins(),).toHaveLength(3,);
    svc.stop();
  });

  test("per-peer trust overrides reach the fetch seam", async () => {
    const c = clock();
    const calls: { url: string; trust: FederationPeerTrustConfig | undefined }[] = [];
    const { fetchImpl, } = stubFetch({ "https://peer.example.com": { body: {}, }, }, calls,);
    const trust = { caBundle: "PEM-BUNDLE", };
    const svc = new GossipService({
      seeds: ["https://peer.example.com",],
      trusted: ["https://peer.example.com",],
      trustByOrigin: { "https://peer.example.com": trust, },
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
    },);

    await svc.pollOnce();
    expect(calls[0]?.trust,).toBe(trust,);
    svc.stop();
  });

  test("updateConfig replaces trust overrides so the next poll uses the new pins", async () => {
    const c = clock();
    const calls: { url: string; trust: FederationPeerTrustConfig | undefined }[] = [];
    const { fetchImpl, } = stubFetch({ "https://peer.example.com": { body: {}, }, }, calls,);
    const svc = new GossipService({
      seeds: ["https://peer.example.com",],
      trusted: [],
      trustByOrigin: { "https://peer.example.com": { caBundle: "OLD-PEM", }, },
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
    },);

    const replacement = { caBundle: "NEW-PEM", };
    svc.updateConfig({ seeds: [], trusted: [], trustByOrigin: { "https://peer.example.com": replacement, }, },);

    await svc.pollOnce();
    expect(calls[0]?.trust,).toBe(replacement,);
    svc.stop();
  });
});

describe("gossip singleton", () => {
  test("origins empty before init; service shared after init", () => {
    resetGossipService();
    expect(getGossipOrigins(),).toEqual([],);
    const a = getGossipService({
      seeds: ["https://a.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
    },);

    const b = getGossipService({
      seeds: ["https://b.example.com",],
      trusted: ["https://c.example.com",],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
    },);

    expect(a,).toBe(b,);
    // Hot-reload reconcile: the second call's seeds/trusted join the table
    // instead of being ignored behind the first-opts singleton.
    expect(getGossipOrigins(),).toEqual([
      "https://a.example.com",
      "https://b.example.com",
      "https://c.example.com",
    ],);

    expect(a.getPeer("https://c.example.com",)?.state,).toBe("trusted",);
    resetGossipService();
    expect(getGossipOrigins(),).toEqual([],);
  });
});

describe("GossipService — spki pin gate", () => {
  beforeAll(() => {
    // The mismatch path emits a structured log (peer.tls.failure).
    createLogger({ level: "error", },);
  },);

  const PINNED = "https://pinned.example.com";
  const TRUST: FederationPeerTrustConfig = { spkiPins: ["sha256:QUJD",], };

  function pinnedService(opts: {
    now: () => number;
    pinVerify: PeerPinVerifier;
    calls: { url: string; trust: FederationPeerTrustConfig | undefined }[];
  },): GossipService {
    const fetchImpl: PeerFetch = async (url, trust,) => {
      opts.calls.push({ url, trust, },);
      return { ok: true, status: 200, body: {}, };
    };

    return new GossipService({
      seeds: [PINNED,],
      trusted: [],
      trustByOrigin: { [PINNED]: TRUST, },
      selfOrigin: "http://localhost:3000",
      ttl: 1_000,
      now: opts.now,
      fetchImpl,
      pinVerify: opts.pinVerify,
    },);
  }

  test("pin mismatch skips the fetch; the peer goes stale and is swept", async () => {
    const c = clock();
    const calls: { url: string; trust: FederationPeerTrustConfig | undefined }[] = [];
    const svc = pinnedService({ now: c.now, pinVerify: async () => "mismatched", calls, },);

    const first = await svc.pollOnce();
    expect(first,).toEqual({ tick: 1, polled: 1, alive: 0, discovered: 0, },);
    expect(calls,).toHaveLength(0,);
    expect(svc.getPeer(PINNED,)?.lastSeq,).toBe(-1,);

    c.advance(2_000,);
    const second = await svc.pollOnce();
    expect(second.alive,).toBe(0,);
    expect(svc.origins(),).toEqual([],);
  });

  test("a probe that could not be completed keeps the peer in the mesh", async () => {
    const c = clock();
    const calls: { url: string; trust: FederationPeerTrustConfig | undefined }[] = [];
    const svc = pinnedService({ now: c.now, pinVerify: async () => "unreachable", calls, },);

    const first = await svc.pollOnce();
    expect(first,).toEqual({ tick: 1, polled: 1, alive: 0, discovered: 0, },);
    expect(calls,).toHaveLength(0,);

    // Past the TTL: an inconclusive probe is no evidence of a dead peer, so
    // the peer stays known and is probed again on the next round.
    c.advance(2_000,);
    const second = await svc.pollOnce();
    expect(second,).toEqual({ tick: 2, polled: 1, alive: 0, discovered: 0, },);
    expect(svc.getPeer(PINNED,),).toBeDefined();

    c.advance(2_000,);
    const third = await svc.pollOnce();
    expect(third.polled,).toBe(1,);
    expect(calls,).toHaveLength(0,);
  });

  test("pin match proceeds to fetch and heartbeats", async () => {
    const c = clock();
    const calls: { url: string; trust: FederationPeerTrustConfig | undefined }[] = [];
    const svc = pinnedService({ now: c.now, pinVerify: async () => "matched", calls, },);

    const summary = await svc.pollOnce();
    expect(summary,).toEqual({ tick: 1, polled: 1, alive: 1, discovered: 0, },);
    expect(calls,).toEqual([{ url: `${PINNED}/api/instance-state`, trust: TRUST, },],);
    expect(svc.getPeer(PINNED,)?.lastSeq,).toBe(1,);
  });

  test("peers without pins bypass the pin gate entirely", async () => {
    const c = clock();
    let pinCalls = 0;
    const pinVerify: PeerPinVerifier = async () => {
      pinCalls += 1;
      return "matched";
    };

    const svc = new GossipService({
      seeds: ["https://plain.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl: async () => ({ ok: true, status: 200, body: {}, }),
      pinVerify,
    },);

    const summary = await svc.pollOnce();
    expect(summary.alive,).toBe(1,);
    expect(pinCalls,).toBe(0,);
  });

  test("non-canonical config origins still reach the pin gate", async () => {
    const c = clock();
    let pinCalls = 0;
    const pinVerify: PeerPinVerifier = async () => {
      pinCalls += 1;
      return "mismatched";
    };

    // Raw config key (upper-case host, explicit default port) must map onto
    // the canonical table origin, or the gate would silently pass.
    const svc = new GossipService({
      seeds: ["https://pinned.example.com",],
      trusted: [],
      trustByOrigin: { "https://PINNED.example.com:443": { spkiPins: ["sha256:QUJD",], }, },
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl: async () => ({ ok: true, status: 200, body: {}, }),
      pinVerify,
    },);

    const summary = await svc.pollOnce();
    expect(pinCalls,).toBe(1,);
    expect(summary.alive,).toBe(0,);
  });

  test("default verifier fails closed against an unreachable pinned peer", async () => {
    const c = clock();
    const origin = "https://127.0.0.1:1";
    const svc = new GossipService({
      seeds: [origin,],
      trusted: [],
      trustByOrigin: { [origin]: { spkiPins: ["sha256:QUJD",], }, },
      selfOrigin: "http://localhost:3000",
      ttl: 1_000,
      now: c.now,
      fetchImpl: async () => ({ ok: true, status: 200, body: {}, }),
    },);

    const summary = await svc.pollOnce();
    expect(summary,).toEqual({ tick: 1, polled: 1, alive: 0, discovered: 0, },);
  });
});

describe("GossipService — instance_projects ingest seam", () => {
  test("advertised enrolments reach ingest with the declared sender id; absent section skips it; ingest failure never fails the poll", async () => {
    const c = clock();
    const entries = [{ instanceId: "peer-inst:9", projectId: "prj-a", caps: ["rag",], },];
    const seen: { sender: unknown; entries: unknown; total: unknown }[] = [];
    let failIngest = false;
    const { fetchImpl, } = stubFetch({
      "https://peer.example.com": {
        body: { instanceId: "peer-inst:9", peers: [], instanceProjects: entries, instanceProjectsTotal: 1, },
      },
      "https://plain.example.com": { body: { instanceId: "plain:2", peers: [], }, },
      "https://gone.example.com": { body: { instanceId: "gone:1", peers: [], instanceProjectsTotal: 0, }, },
    },);

    const svc = new GossipService({
      seeds: ["https://peer.example.com", "https://plain.example.com", "https://gone.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
      ingestInstanceProjectEntries: async (senderInstanceId, rawEntries, opts,) => {
        if (failIngest) { throw new Error("ingest boom",); }
        seen.push({ sender: senderInstanceId, entries: rawEntries, total: opts?.instanceProjectsTotal, },);
        return { stored: 0, dropped: 0, };
      },
    },);

    const first = await svc.pollOnce();
    expect(first.alive,).toBe(3,);
    expect(first.ingestDroppedUnknownProject,).toBeUndefined();
    expect(seen,).toContainEqual({ sender: "peer-inst:9", entries, total: 1, },);
    expect(seen,).toContainEqual({ sender: "gone:1", entries: undefined, total: 0, },);
    expect(seen,).toHaveLength(2,);

    failIngest = true;
    const second = await svc.pollOnce();
    expect(second.alive,).toBe(3,);
    svc.stop();
  });

  test("ingest summary is retained per poll and null before the first poll; polls without an ingestable advertisement report zeroed counts", async () => {
    const c = clock();
    const entries = [{ instanceId: "peer-inst:9", projectId: "prj-unknown", caps: ["rag",], },];
    let summary: { stored: number; dropped: number } = { stored: 0, dropped: 2, };
    const { fetchImpl, } = stubFetch({
      "https://peer.example.com": {
        body: { instanceId: "peer-inst:9", peers: [], instanceProjects: entries, instanceProjectsTotal: 1, },
      },
      "https://plain.example.com": { body: { instanceId: "plain:2", peers: [], }, },
    },);

    const svc = new GossipService({
      seeds: ["https://peer.example.com", "https://plain.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
      ingestInstanceProjectEntries: async () => {
        if (svc.currentTick >= 2) { summary = { stored: 1, dropped: 0, }; }
        return summary;
      },
    },);

    // Additive field is present (null) before the first poll.
    expect(svc.ingestSummary,).toBeNull();

    const first = await svc.pollOnce();
    expect(first.alive,).toBe(2,);
    // Unknown-project batch still drops, and the counts are retained.
    expect(svc.ingestSummary,).toEqual({ stored: 0, dropped: 2, },);

    const second = await svc.pollOnce();
    expect(second.alive,).toBe(2,);
    expect(svc.ingestSummary,).toEqual({ stored: 1, dropped: 0, },);
    svc.stop();
  });

  test("ingest droppedUnknownProject counts accumulate into the poll summary", async () => {
    const c = clock();
    const { fetchImpl, } = stubFetch({
      "https://peer.example.com": {
        body: {
          instanceId: "peer-inst:9",
          peers: [],
          instanceProjects: [{ instanceId: "peer-inst:9", projectId: "prj-x", caps: ["chat",], },],
          instanceProjectsTotal: 1,
        },
      },
      "https://plain.example.com": {
        body: {
          instanceId: "plain:2",
          peers: [],
          instanceProjects: [{ instanceId: "plain:2", projectId: "prj-y", caps: ["chat",], },],
          instanceProjectsTotal: 1,
        },
      },
    },);

    const svc = new GossipService({
      seeds: ["https://peer.example.com", "https://plain.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
      ingestInstanceProjectEntries: async (senderInstanceId,) =>
        senderInstanceId === "peer-inst:9"
          ? { stored: 0, dropped: 0, droppedUnknownProject: 2, }
          : { stored: 0, dropped: 0, droppedUnknownProject: 1, },
    },);

    const summary = await svc.pollOnce();
    expect(summary.ingestDroppedUnknownProject,).toBe(3,);
    svc.stop();
  });

  test("prune seam runs at poll end; prune failure never fails the poll", async () => {
    const c = clock();
    let pruneCalls = 0;
    let failPrune = false;
    const { fetchImpl, } = stubFetch({
      "https://peer.example.com": { body: { peers: [], }, },
    },);

    const svc = new GossipService({
      seeds: ["https://peer.example.com",],
      trusted: [],
      trustByOrigin: {},
      selfOrigin: "http://localhost:3000",
      now: c.now,
      fetchImpl,
      pruneStaleInstanceProjects: async () => {
        pruneCalls += 1;
        if (failPrune) { throw new Error("prune boom",); }
        return 3;
      },
    },);

    const first = await svc.pollOnce();
    expect(first.alive,).toBe(1,);
    expect(pruneCalls,).toBe(1,);

    failPrune = true;
    const second = await svc.pollOnce();
    expect(second,).toEqual({ tick: 2, polled: 1, alive: 1, discovered: 0, },);
    expect(pruneCalls,).toBe(2,);
    svc.stop();
  });
});
