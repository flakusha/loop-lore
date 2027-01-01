// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/intercom-messaging.test.ts — the
// correlation-id envelope at the facade trust boundary. Parallel-safe: one
// in-memory DB per file, an injected fan-out, no subprocess, no live provider.

import { Value, } from "@sinclair/typebox/value";
import { beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../../config/schema";
import type { HarnessAcpConfig, } from "../../../config/schema/harness";
import type { DB, } from "../../../db/schema";
import type { GenerateResponse, } from "../../../generation/providers/types";
import { createLogger, } from "../../../logger";
import { principalKind, } from "../../../middleware/principal-kind";
import { createRequestContext, } from "../../../middleware/types";
import { createTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import { insertUsers, } from "../../../test-utils/insert-helpers";
import { type AcpFanout, createAcpFanout, } from "../../harness/acp-fanout";
import type { HarnessAcpAdapter, HarnessTurnResult, } from "../../harness/adapter-types";
import type { HarnessRuntime, } from "../../harness/runtime";
import { createFacadeRegistry, runFacadeOp, } from "../registry";
import { facadeContextFromRequestContext, } from "../types";
import {
  DEFAULT_INTERCOM_MESSAGING_CAPS,
  INTERCOM_PEER_TIMEOUT_MS,
  IntercomCancelBody,
  type IntercomMessagingCaps,
  type IntercomPeerWork,
  type IntercomPeerWorkOptions,
  IntercomSendBody,
  registerIntercomMessagingOps,
} from "./intercom-messaging";
import { INTERCOM_OPS, INTERCOM_SAFE_NAME, } from "./intercom-types";

// Distinct from intercom-lanes.test.ts principals: runFacadeOp keys the
// process-wide governance rate limiter on this userId (registry.ts), so a
// shared id would couple the two files' budgets under --isolate off.
const ALICE = "intercom-msg-alice";
const BOB = "intercom-msg-bob";
const PEER_ORIGIN = "https://peer.example";
const LOCAL_ORIGIN = "http://localhost:3000";
const CAPS: IntercomMessagingCaps = { maxInFlight: 1, maxEnvelopes: 8, };

/** Server-derived config for the federation tests; no caller-supplied origin. */
function peerConfig(): Config {
  return {
    server: { host: "localhost", port: 3000, },
    federation: { enabled: true, peers: [{ origin: PEER_ORIGIN, },], },
  } as Config;
}

let testDb: TestDb;
let db: Kysely<DB>;
let config: Config;

beforeAll(async () => {
  createLogger({ level: "error", },);
  testDb = await createTestDb();
  db = testDb.db;
  config = {} as Config;
  await insertUsers(db, ALICE, "Alice", { id: ALICE, },);
  await insertUsers(db, BOB, "Bob", { id: BOB, },);
},);

function ctxFor(
  userId: string,
  configOverride: Config = config,
): ReturnType<typeof facadeContextFromRequestContext> {
  const rc = createRequestContext({
    userId,
    userRole: "user",
    sessionId: null,
    principalKind: principalKind("user",),
  },);

  return facadeContextFromRequestContext({ ...rc, requestId: "req-intercom", }, db, configOverride,);
}

interface SendCall {
  correlationId: string;
  profile: string;
  prompt: string;
}

interface PeerSendCall {
  correlationId: string;
  origin: string;
  provider: string;
  model: string;
  prompt: string;
}

function fakeFanout(options: { fail?: boolean } = {},): {
  fanout: AcpFanout;
  sends: SendCall[];
  peerSends: PeerSendCall[];
  cancels: string[];
} {
  const sends: SendCall[] = [];
  const peerSends: PeerSendCall[] = [];
  const cancels: string[] = [];
  const fanout: AcpFanout = {
    get inFlight() {
      return 0;
    },
    async send(request,) {
      sends.push(request,);
      if (options.fail) {
        return { ok: false, status: 502, error: "prompt_failed", message: "upstream failed", };
      }

      return { ok: true, status: 200, text: "agent answer", stopReason: "end_turn", };
    },
    async sendPeer(request,) {
      peerSends.push(request,);
      return { ok: true, status: 200, text: "peer answer", stopReason: "stop", };
    },
    async cancel(correlationId,) {
      cancels.push(correlationId,);
      return true;
    },
  };

  return { fanout, sends, peerSends, cancels, };
}

function buildRegistry(
  fanout: AcpFanout,
  peerWork?: IntercomPeerWork,
): ReturnType<typeof createFacadeRegistry> {
  const registry = createFacadeRegistry();
  registerIntercomMessagingOps(
    registry,
    { database: db, config, fanout, ...(peerWork === undefined ? {} : { peerWork, }), },
    CAPS,
  );

  return registry;
}

/** Records peer-work calls and returns a canned attempt; never opens a socket. */
function fakePeerWork(options: { fail?: boolean } = {},): {
  peerWork: IntercomPeerWork;
  calls: IntercomPeerWorkOptions[];
} {
  const calls: IntercomPeerWorkOptions[] = [];
  const peerWork: IntercomPeerWork = async (call,) => {
    calls.push(call,);
    if (options.fail) {
      return {
        ok: false,
        failure: { code: "transport", status: 502, message: "peer said secret-token", },
        emitted: 0,
      };
    }

    return {
      ok: true,
      response: {
        content: "peer transcript secret-token",
        finishReason: "stop",
        usage: {},
      } as unknown as GenerateResponse,
      emitted: 1,
    };
  };

  return { peerWork, calls, };
}

function sendBody(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    correlationId: "route-1",
    kind: "main_to_subagent",
    prompt: "please review",
    profile: "p1",
    ...overrides,
  };
}

function deferred<T,>(): { promise: Promise<T>; resolve: (value: T,) => void; reject: (error: unknown,) => void } {
  let resolve!: (value: T,) => void;
  let reject!: (error: unknown,) => void;
  const promise = new Promise<T>((res, rej,) => {
    resolve = res;
    reject = rej;
  },);

  return { promise, resolve, reject, };
}

/** A finished turn for the retry after a failed prompt. */
function turnResultStub(): HarnessTurnResult {
  return {
    text: "ok",
    stopReason: "end_turn",
    usage: null,
    costUsd: null,
    acpSessionId: null,
    transcript: [],
  } as unknown as HarnessTurnResult;
}

describe("intercom messaging envelope", () => {
  test("both ops are registered with object-shaped schemas and correct identities", () => {
    const { fanout, } = fakeFanout();
    const registry = buildRegistry(fanout,);
    expect(registry.resolve(INTERCOM_OPS.send,)?.domain,).toBe("delegation",);
    expect(registry.resolve(INTERCOM_OPS.cancel,)?.domain,).toBe("delegation",);
    expect(IntercomSendBody.type,).toBe("object",);
    expect(registry.resolve(INTERCOM_OPS.send,)?.ratePolicy.name,).toBe("chat",);
  });

  test("routes a reply by correlation id only to the owning principal", async () => {
    const { fanout, sends, } = fakeFanout();
    const registry = buildRegistry(fanout,);
    const sent = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ from: "someone-else", credentialName: "secret-token", },),
    );

    expect(sent.status,).toBe(201,);
    const payload = sent.json as Record<string, unknown>;
    expect(payload.op,).toBe(INTERCOM_OPS.send,);
    expect(payload.from,).toBe(ALICE,);
    expect(payload.to,).toBe("p1",);
    expect(JSON.stringify(payload,),).not.toContain("secret-token",);
    expect(sends,).toHaveLength(1,);

    const reply = await runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.send, {
      correlationId: "route-1",
      kind: "subagent_to_main",
      prompt: "reply text",
    },);

    expect(reply.status,).toBe(200,);
    expect((reply.json as Record<string, unknown>).status,).toBe("replied",);
  });

  test("default-denies lateral messaging and nested child spawns", async () => {
    const { fanout, sends, } = fakeFanout();
    const registry = buildRegistry(fanout,);
    const lateral = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "lateral-1", kind: "subagent_to_subagent", },),
    );

    expect(lateral.status,).toBe(403,);
    expect((lateral.json as Record<string, unknown>).error,).toBe("lateral_messaging_denied",);

    const parent = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "parent-1", actorId: "child-1", },),
    );

    expect(parent.status,).toBe(201,);
    const nested = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "nested-1", actorId: "child-1", },),
    );

    expect(nested.status,).toBe(400,);
    expect((nested.json as Record<string, unknown>).error,).toBe("depth_exceeded",);
    expect(sends,).toHaveLength(1,);
  });

  test("isolates envelopes across principals and refuses correlation-id hijack", async () => {
    const { fanout, cancels, } = fakeFanout();
    const registry = buildRegistry(fanout,);
    expect(
      (await runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.send, sendBody({ correlationId: "iso-1", },),)).status,
    ).toBe(201,);

    const foreignReply = await runFacadeOp(registry, ctxFor(BOB,), INTERCOM_OPS.send, {
      correlationId: "iso-1",
      kind: "subagent_to_main",
      prompt: "fake reply",
    },);

    expect(foreignReply.status,).toBe(403,);
    expect((foreignReply.json as Record<string, unknown>).error,).toBe("envelope_not_owned",);

    const foreignCancel = await runFacadeOp(registry, ctxFor(BOB,), INTERCOM_OPS.cancel, { correlationId: "iso-1", },);
    expect(foreignCancel.status,).toBe(403,);

    const hijack = await runFacadeOp(
      registry,
      ctxFor(BOB,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "iso-1", profile: "p2", },),
    );

    expect(hijack.status,).toBe(409,);
    expect((hijack.json as Record<string, unknown>).error,).toBe("correlation_id_in_use",);

    const ownCancel = await runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.cancel, { correlationId: "iso-1", },);
    expect(ownCancel.status,).toBe(200,);
    expect(cancels,).toEqual(["iso-1",],);
  });

  test("bounds correlation ids and propagates a fan-out failure without keeping an envelope", async () => {
    const { fanout, } = fakeFanout({ fail: true, },);
    const registry = buildRegistry(fanout,);
    for (const bad of ["bad/id!", "x".repeat(65,), "",]) {
      const result = await runFacadeOp(
        registry,
        ctxFor(ALICE,),
        INTERCOM_OPS.send,
        sendBody({ correlationId: bad, },),
      );

      expect(result.status,).toBe(400,);
    }

    const failed = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "fail-1", },),
    );

    expect(failed.status,).toBe(502,);
    expect((failed.json as Record<string, unknown>).error,).toBe("prompt_failed",);

    // The failed envelope was removed, so the same id can be retried.
    const retry = await runFacadeOp(
      buildRegistry(fakeFanout().fanout,),
      ctxFor(BOB,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "fail-1", },),
    );

    expect(retry.status,).toBe(201,);
  });

  test("routes main_to_main through the injected peer-work seam with bounded args", async () => {
    const { fanout, sends, } = fakeFanout();
    const { peerWork, calls, } = fakePeerWork();
    const registry = buildRegistry(fanout, peerWork,);
    const result = await runFacadeOp(registry, ctxFor(ALICE, peerConfig(),), INTERCOM_OPS.send, {
      correlationId: "mm-1",
      kind: "main_to_main",
      prompt: "hello peer",
      target: PEER_ORIGIN,
      profile: "provider-a",
      model: "model-x",
      credentialName: "secret-token",
    },);

    expect(result.status,).toBe(201,);
    const payload = result.json as Record<string, unknown>;
    expect(payload.op,).toBe(INTERCOM_OPS.send,);
    expect(payload.from,).toBe(ALICE,);
    expect(payload.to,).toBe(PEER_ORIGIN,);
    expect(payload.kind,).toBe("main_to_main",);
    expect(JSON.stringify(payload,),).not.toContain("secret-token",);
    expect(sends,).toHaveLength(0,);

    expect(calls,).toHaveLength(1,);
    const call = calls[0]!;
    expect(call.callerOrigin,).toBe(LOCAL_ORIGIN,);
    expect(call.peer,).toEqual({ origin: PEER_ORIGIN, },);
    expect(call.bearer,).toBeNull();
    expect(call.timeoutMs,).toBe(INTERCOM_PEER_TIMEOUT_MS,);
    expect(Object.keys(call.request,).sort(),).toEqual([
      "assignmentKey",
      "messages",
      "model",
      "provider",
      "workloadClass",
    ],);

    expect(call.request.workloadClass,).toBe("chat",);
    expect(call.request.provider,).toBe("provider-a",);
    expect(call.request.model,).toBe("model-x",);
    expect(call.request.messages,).toEqual([{ role: "user", content: "hello peer", },],);
    expect(call.request.assignmentKey,).toMatch(/^[a-f0-9]{32}$/,);
    expect(call.request.assignmentKey,).not.toBe("mm-1",);
  });

  test("denies main_to_main for a delegated child before reaching the peer seam", async () => {
    const { fanout, } = fakeFanout();
    const { peerWork, calls, } = fakePeerWork();
    const registry = buildRegistry(fanout, peerWork,);
    const ctx = ctxFor(ALICE, peerConfig(),);
    expect(
      (await runFacadeOp(
        registry,
        ctx,
        INTERCOM_OPS.send,
        sendBody({
          correlationId: "mm-parent",
          actorId: "child-mm",
        },),
      )).status,
    ).toBe(201,);

    const denied = await runFacadeOp(registry, ctx, INTERCOM_OPS.send, {
      correlationId: "mm-child",
      kind: "main_to_main",
      prompt: "nested",
      target: PEER_ORIGIN,
      profile: "provider-a",
      model: "model-x",
      actorId: "child-mm",
    },);

    expect(denied.status,).toBe(400,);
    expect((denied.json as Record<string, unknown>).error,).toBe("depth_exceeded",);
    expect(calls,).toHaveLength(0,);
  });

  test("fails closed on unsafe peer origins and foreign envelopes", async () => {
    const { fanout, cancels, } = fakeFanout();
    const { peerWork, calls, } = fakePeerWork();
    const registry = buildRegistry(fanout, peerWork,);
    const body = {
      correlationId: "mm-2",
      kind: "main_to_main",
      prompt: "hello peer",
      target: PEER_ORIGIN,
      profile: "provider-a",
      model: "model-x",
    };

    for (
      const target of [
        "https://user:pass@peer.example",
        "https://peer.example/path",
        "ftp://peer.example",
        "peer.example",
      ]
    ) {
      const bad = await runFacadeOp(registry, ctxFor(ALICE, peerConfig(),), INTERCOM_OPS.send, {
        ...body,
        correlationId: "mm-bad",
        target,
      },);

      expect(bad.status,).toBe(400,);
    }

    const missingModel = await runFacadeOp(registry, ctxFor(ALICE, peerConfig(),), INTERCOM_OPS.send, {
      ...body,
      correlationId: "mm-nomodel",
      model: undefined,
    },);

    expect(missingModel.status,).toBe(400,);
    expect(calls,).toHaveLength(0,);

    expect((await runFacadeOp(registry, ctxFor(ALICE, peerConfig(),), INTERCOM_OPS.send, body,)).status,).toBe(201,);
    const foreign = await runFacadeOp(registry, ctxFor(BOB, peerConfig(),), INTERCOM_OPS.cancel, {
      correlationId: "mm-2",
    },);

    expect(foreign.status,).toBe(403,);
    // A one-shot peer send has no ACP turn to cancel.
    const own = await runFacadeOp(registry, ctxFor(ALICE, peerConfig(),), INTERCOM_OPS.cancel, {
      correlationId: "mm-2",
    },);

    expect(own.status,).toBe(409,);
    expect(cancels,).toHaveLength(0,);
  });

  test("maps a failed peer attempt to a typed refusal without echoing peer text", async () => {
    const { fanout, } = fakeFanout();
    const { peerWork, calls, } = fakePeerWork({ fail: true, },);
    const registry = buildRegistry(fanout, peerWork,);
    const result = await runFacadeOp(registry, ctxFor(ALICE, peerConfig(),), INTERCOM_OPS.send, {
      correlationId: "mm-fail",
      kind: "main_to_main",
      prompt: "hello peer",
      target: PEER_ORIGIN,
      profile: "provider-a",
      model: "model-x",
    },);

    expect(result.status,).toBe(502,);
    expect((result.json as Record<string, unknown>).error,).toBe("peer_work_failed",);
    expect(JSON.stringify(result.json,),).not.toContain("secret-token",);
    expect(calls,).toHaveLength(1,);
  });

  test("global cap is enforced and released on failure through the real fan-out seam", async () => {
    const pending = deferred<HarnessTurnResult>();
    const entered = deferred<void>();
    let promptImpl: () => Promise<HarnessTurnResult> = () => {
      entered.resolve();
      return pending.promise;
    };

    const adapter = {
      prompt: () => promptImpl(),
      cancel: async () => {},
      close() {},
    } as unknown as HarnessAcpAdapter;

    const runtime = {
      acp: { profiles: [{ name: "p1", },], } as unknown as HarnessAcpConfig,
      registry: {
        async ensureProbed() {},
        connection() {
          return adapter;
        },
      },
    } as unknown as Pick<HarnessRuntime, "acp" | "registry">;

    const fanout = createAcpFanout(() => runtime, { maxInFlight: CAPS.maxInFlight, },);
    const registry = buildRegistry(fanout,);

    const first = runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.send, sendBody({ correlationId: "cap-1", },),);
    await entered.promise;
    const blocked = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "cap-2", },),
    );

    expect(blocked.status,).toBe(429,);
    expect((blocked.json as Record<string, unknown>).error,).toBe("fanout_cap_exceeded",);

    pending.reject(new Error("provider exploded",),);
    expect((await first).status,).toBe(502,);
    expect(fanout.inFlight,).toBe(0,);
    promptImpl = async () => turnResultStub();

    const after = await runFacadeOp(
      registry,
      ctxFor(ALICE,),
      INTERCOM_OPS.send,
      sendBody({ correlationId: "cap-3", },),
    );

    expect(after.status,).toBe(201,);
  });
});

describe("intercom messaging production defaults", () => {
  test("DEFAULT_INTERCOM_MESSAGING_CAPS bounds the production fan-out", () => {
    expect(DEFAULT_INTERCOM_MESSAGING_CAPS,).toEqual({ maxInFlight: 4, maxEnvelopes: 256, },);
  });

  test("IntercomCancelBody accepts a correlation id and rejects an empty body", () => {
    expect(Value.Check(IntercomCancelBody, { correlationId: "cap-9", },),).toBe(true,);
    expect(Value.Check(IntercomCancelBody, {},),).toBe(false,);
    expect(Value.Check(IntercomCancelBody, { correlationId: "", },),).toBe(false,);
  });

  test("INTERCOM_SAFE_NAME admits lane names and rejects traversal", () => {
    expect(INTERCOM_SAFE_NAME.test("lane-1",),).toBe(true,);
    expect(INTERCOM_SAFE_NAME.test("",),).toBe(false,);
    expect(INTERCOM_SAFE_NAME.test("../lane",),).toBe(false,);
    expect(INTERCOM_SAFE_NAME.test("a".repeat(65,),),).toBe(false,);
  });
});
