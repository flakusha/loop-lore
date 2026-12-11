// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/harness/acp-fanout.test.ts — the injected fan-out core.
// Every adapter is a fake: no subprocess, no port, no live provider, no file.

import { describe, expect, test, } from "bun:test";
import type { HarnessAcpConfig, } from "../../config/schema/harness";
import type { PeerWorkTransport, } from "../../federation/peer-work-client";
import { PEER_ORIGIN_HEADER, PEER_WORK_RUN_PATH, } from "../../federation/peer-work-wire";
import { type AcpRuntimeProvider, createAcpFanout, DEFAULT_ACP_FANOUT_CAPS, } from "./acp-fanout";
import type { HarnessAcpAdapter, HarnessTurnResult, } from "./adapter-types";
import type { HarnessRuntime, } from "./runtime";

type Runtime = Pick<HarnessRuntime, "acp" | "registry">;

function deferred<T,>(): { promise: Promise<T>; resolve: (value: T,) => void; reject: (error: unknown,) => void } {
  let resolve!: (value: T,) => void;
  let reject!: (error: unknown,) => void;
  const promise = new Promise<T>((res, rej,) => {
    resolve = res;
    reject = rej;
  },);

  return { promise, resolve, reject, };
}

function turnResult(text = "ok",): HarnessTurnResult {
  return {
    text,
    stopReason: "end_turn",
    usage: null,
    costUsd: null,
    acpSessionId: null,
    transcript: [],
  } as unknown as HarnessTurnResult;
}

function fakeAdapter(
  prompt: (text: string,) => Promise<HarnessTurnResult>,
  cancel: () => Promise<void> = async () => {},
): HarnessAcpAdapter {
  return {
    prompt,
    cancel,
    close() {},
  } as unknown as HarnessAcpAdapter;
}

function fakeRuntime(
  adapters: Map<string, HarnessAcpAdapter>,
  probes: string[],
): Runtime {
  return {
    acp: { profiles: [...adapters.keys(),].map((name,) => ({ name, })), } as unknown as HarnessAcpConfig,
    registry: {
      async ensureProbed(profile: string,) {
        probes.push(profile,);
      },
      connection(profile: string,) {
        return adapters.get(profile,);
      },
    },
  } as unknown as Runtime;
}

describe("outbound ACP fan-out (injected runtime)", () => {
  test("concurrent sends cannot exceed the cap while the probe is in flight", async () => {
    const probe = deferred<void>();
    const adapter = fakeAdapter(async () => turnResult("one",));
    const runtime = {
      acp: {
        profiles: [{ name: "p0", }, { name: "p1", }, { name: "p2", }, { name: "p3", }, { name: "p4", },],
      } as unknown as HarnessAcpConfig,
      registry: {
        async ensureProbed() {
          await probe.promise;
        },
        connection() {
          return adapter;
        },
      },
    } as unknown as Runtime;

    const fanout = createAcpFanout(() => runtime, { maxInFlight: 2, },);
    const sends = [0, 1, 2, 3, 4,].map((index,) =>
      fanout.send({ correlationId: `r-${index}`, profile: `p${index}`, prompt: "hello", },)
    );

    // Every send is parked on the probe when the cap is checked above (distinct profiles so the per-profile single-slot reservation does not mask the global cap).
    probe.resolve();
    const results = await Promise.all(sends,);

    expect(results.filter((result,) => result.ok).length,).toBe(2,);
    expect(results.filter((result,) => !result.ok && result.error === "fanout_cap_exceeded").length,).toBe(3,);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("uses one probed session per profile and returns only the safe turn summary", async () => {
    const probes: string[] = [];
    const promptCalls: string[] = [];
    const adapters = new Map<string, HarnessAcpAdapter>([
      [
        "p1",
        fakeAdapter(async (text,) => {
          promptCalls.push(text,);
          return turnResult("one",);
        },),
      ],
      ["p2", fakeAdapter(async () => turnResult("two",)),],
    ],);

    const provider: AcpRuntimeProvider = () => fakeRuntime(adapters, probes,);
    const fanout = createAcpFanout(provider, { maxInFlight: 4, },);

    const first = await fanout.send({ correlationId: "r-1", profile: "p1", prompt: "hello", },);
    const second = await fanout.send({ correlationId: "r-2", profile: "p1", prompt: "again", },);
    const other = await fanout.send({ correlationId: "r-3", profile: "p2", prompt: "there", },);

    expect(first,).toEqual({ ok: true, status: 200, text: "one", stopReason: "end_turn", },);
    expect(second.ok,).toBe(true,);
    expect(other.ok,).toBe(true,);
    expect(probes,).toEqual(["p1", "p1", "p2",],);
    expect(promptCalls,).toEqual(["hello", "again",],);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("enforces the global cap and releases it in finally when a prompt fails", async () => {
    const pending = deferred<HarnessTurnResult>();
    const entered = deferred<void>();
    const adapters = new Map<string, HarnessAcpAdapter>([
      [
        "p1",
        fakeAdapter(() => {
          entered.resolve();
          return pending.promise;
        },),
      ],
    ],);

    const fanout = createAcpFanout(() => fakeRuntime(adapters, [],), { maxInFlight: 1, },);

    const first = fanout.send({ correlationId: "cap-1", profile: "p1", prompt: "x", },);
    await entered.promise;
    expect(fanout.inFlight,).toBe(1,);
    const blocked = await fanout.send({ correlationId: "cap-2", profile: "p1", prompt: "y", },);
    expect(blocked,).toEqual({
      ok: false,
      status: 429,
      error: "fanout_cap_exceeded",
      message: "global ACP fan-out cap reached",
    },);

    pending.reject(new Error("provider exploded",),);
    const failed = await first;
    expect(failed.ok,).toBe(false,);
    expect(failed.status,).toBe(502,);
    expect(fanout.inFlight,).toBe(0,);

    adapters.set("p1", fakeAdapter(async () => turnResult()),);
    const after = await fanout.send({ correlationId: "cap-3", profile: "p1", prompt: "z", },);
    expect(after.ok,).toBe(true,);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("cancel reaches the adapter's session/cancel path and releases the cap", async () => {
    const pending = deferred<HarnessTurnResult>();
    const entered = deferred<void>();
    let cancels = 0;
    const adapters = new Map<string, HarnessAcpAdapter>([
      [
        "p1",
        fakeAdapter(() => {
          entered.resolve();
          return pending.promise;
        }, async () => {
          cancels++;
        },),
      ],
    ],);

    const fanout = createAcpFanout(() => fakeRuntime(adapters, [],), { maxInFlight: 2, },);

    const send = fanout.send({ correlationId: "cancel-1", profile: "p1", prompt: "x", },);
    await entered.promise;
    expect(fanout.inFlight,).toBe(1,);
    expect(await fanout.cancel("cancel-1",),).toBe(true,);
    expect(cancels,).toBe(1,);
    expect(await fanout.cancel("missing",),).toBe(false,);

    pending.resolve(turnResult("late",),);
    expect(await send,).toEqual({
      ok: false,
      status: 409,
      error: "cancelled",
      message: "ACP fan-out cancelled",
    },);

    expect(fanout.inFlight,).toBe(0,);
  });

  test("fails closed when the runtime is absent, the profile is unknown, or the id is live", async () => {
    const adapters = new Map<string, HarnessAcpAdapter>([
      ["p1", fakeAdapter(async () => turnResult()),],
    ],);

    const disabled = createAcpFanout(() => null, { maxInFlight: 2, },);
    expect((await disabled.send({ correlationId: "d-1", profile: "p1", prompt: "x", },)).status,).toBe(503,);

    const fanout = createAcpFanout(() => fakeRuntime(adapters, [],), { maxInFlight: 2, },);
    expect((await fanout.send({ correlationId: "d-2", profile: "nope", prompt: "x", },)).status,).toBe(404,);

    const pending = deferred<HarnessTurnResult>();
    const entered = deferred<void>();
    adapters.set(
      "p1",
      fakeAdapter(() => {
        entered.resolve();
        return pending.promise;
      },),
    );

    const first = fanout.send({ correlationId: "d-3", profile: "p1", prompt: "x", },);
    await entered.promise;
    const duplicate = await fanout.send({ correlationId: "d-3", profile: "p1", prompt: "y", },);
    expect(duplicate.status,).toBe(409,);
    pending.resolve(turnResult(),);
    await first;
    expect(fanout.inFlight,).toBe(0,);
  });

  test("rejects a second concurrent send to the same profile with 409", async () => {
    const gate = deferred<void>();
    const pending = deferred<HarnessTurnResult>();
    const adapters = new Map<string, HarnessAcpAdapter>([
      [
        "p1",
        fakeAdapter(() => {
          gate.resolve();
          return pending.promise;
        },),
      ],
    ],);

    const fanout = createAcpFanout(() => fakeRuntime(adapters, [],), { maxInFlight: 4, },);
    const first = fanout.send({ correlationId: "busy-1", profile: "p1", prompt: "x", },);
    await gate.promise;

    const second = await fanout.send({ correlationId: "busy-2", profile: "p1", prompt: "y", },);
    expect(second,).toEqual({
      ok: false,
      status: 409,
      error: "profile_in_flight",
      message: "a send to this profile is already active",
    },);

    pending.resolve(turnResult("done",),);
    expect(await first,).toEqual({ ok: true, status: 200, text: "done", stopReason: "end_turn", },);

    adapters.set("p1", fakeAdapter(async () => turnResult("next",)),);
    const after = await fanout.send({ correlationId: "busy-3", profile: "p1", prompt: "z", },);
    expect(after.ok,).toBe(true,);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("a rejected probe releases the profile slot and returns 503", async () => {
    const adapters = new Map<string, HarnessAcpAdapter>([["p1", fakeAdapter(async () => turnResult()),],],);
    const runtime = fakeRuntime(adapters, [],);
    let probesLeft = 1;
    const registry = runtime.registry as { ensureProbed: (profile: string,) => Promise<unknown> };
    registry.ensureProbed = async () => {
      if (probesLeft > 0) {
        probesLeft -= 1;
        throw new Error("probe failed",);
      }
    };

    const fanout = createAcpFanout(() => runtime, { maxInFlight: 4, },);
    const result = await fanout.send({ correlationId: "probe-1", profile: "p1", prompt: "x", },);
    expect(result,).toEqual({
      ok: false,
      status: 503,
      error: "profile_unavailable",
      message: "harness profile probe failed",
    },);

    adapters.set("p1", fakeAdapter(async () => turnResult("recovered",)),);
    const after = await fanout.send({ correlationId: "probe-2", profile: "p1", prompt: "y", },);
    expect(after.ok,).toBe(true,);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("a profile with no live adapter releases the slot on the 503 path", async () => {
    const adapters = new Map<string, HarnessAcpAdapter>([["p1", fakeAdapter(async () => turnResult()),],],);
    const probes: string[] = [];
    const runtime = fakeRuntime(adapters, probes,);
    adapters.delete("p1",);

    const fanout = createAcpFanout(() => runtime, { maxInFlight: 4, },);
    const result = await fanout.send({ correlationId: "dead-1", profile: "p1", prompt: "x", },);
    expect(result.ok,).toBe(false,);
    expect(result.ok ? null : result.status,).toBe(503,);
    expect(result.ok ? null : result.error,).toBe("profile_unavailable",);

    adapters.set("p1", fakeAdapter(async () => turnResult("back",)),);
    const after = await fanout.send({ correlationId: "dead-2", profile: "p1", prompt: "y", },);
    expect(after.ok,).toBe(true,);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("sends to different profiles still run concurrently", async () => {
    const gates = [deferred<void>(), deferred<void>(),];
    const pendings = [deferred<HarnessTurnResult>(), deferred<HarnessTurnResult>(),];
    const makeAdapter = (index: number,): HarnessAcpAdapter =>
      fakeAdapter(() => {
        gates[index]?.resolve();
        return pendings[index]!.promise;
      },);

    const adapters = new Map<string, HarnessAcpAdapter>([
      ["p1", makeAdapter(0,),],
      ["p2", makeAdapter(1,),],
    ],);

    const fanout = createAcpFanout(() => fakeRuntime(adapters, [],), { maxInFlight: 4, },);
    const first = fanout.send({ correlationId: "par-1", profile: "p1", prompt: "x", },);
    await gates[0]!.promise;
    const second = fanout.send({ correlationId: "par-2", profile: "p2", prompt: "y", },);
    await gates[1]!.promise;

    expect(fanout.inFlight,).toBe(2,);
    pendings[0]!.resolve(turnResult("a",),);
    pendings[1]!.resolve(turnResult("b",),);
    expect((await first).ok,).toBe(true,);
    expect((await second).ok,).toBe(true,);
    expect(fanout.inFlight,).toBe(0,);
  });

  test("main-to-main sends over the shipped peer-work wire path", async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const encoder = new TextEncoder();
    const transport: PeerWorkTransport = async (options,) => {
      seen.push({ url: options.url, headers: options.headers, body: options.body, },);
      const body = new ReadableStream<Uint8Array>({
        start(controller,) {
          controller.enqueue(encoder.encode('{"type":"content","content":"peer hi"}\n',),);
          controller.enqueue(encoder.encode(
            '{"type":"done","finishReason":"stop","usage":{"promptTokens":1,"completionTokens":1,"totalTokens":2}}\n',
          ),);

          controller.close();
        },
      },);

      return new Response(body, { status: 200, },);
    };

    const fanout = createAcpFanout(() => null, { maxInFlight: 1, }, {
      callerOrigin: "https://self.example",
      transport,
    },);

    const result = await fanout.sendPeer({
      correlationId: "peer-1",
      origin: "https://peer.example",
      provider: "provider-a",
      model: "model-x",
      prompt: "hello",
    },);

    expect(result,).toEqual({ ok: true, status: 200, text: "peer hi", stopReason: "stop", },);
    expect(seen,).toHaveLength(1,);
    expect(seen[0]?.url,).toBe(`https://peer.example${PEER_WORK_RUN_PATH}`,);
    expect(seen[0]?.headers[PEER_ORIGIN_HEADER],).toBe("https://self.example",);
    const wire = seen[0]?.body as Record<string, unknown>;
    expect(wire.workloadClass,).toBe("chat",);
    expect(wire.assignmentKey,).toBe("peer-1",);
    expect(wire.messages,).toEqual([{ role: "user", content: "hello", },],);
    expect(JSON.stringify(wire,),).not.toContain("userId",);
    expect(fanout.inFlight,).toBe(0,);

    const unavailable = createAcpFanout(() => null, { maxInFlight: 1, },);
    expect(
      (await unavailable.sendPeer({
        correlationId: "peer-2",
        origin: "https://peer.example",
        provider: "provider-a",
        model: "model-x",
        prompt: "hello",
      },)).status,
    ).toBe(503,);
  });

  test("peer cancel aborts the workload and releases the shared cap", async () => {
    const entered = deferred<void>();
    const encoder = new TextEncoder();
    const transport: PeerWorkTransport = async (options,) => {
      entered.resolve();
      const body = new ReadableStream<Uint8Array>({
        start(controller,) {
          options.signal.addEventListener("abort", () => {
            controller.enqueue(encoder.encode(
              '{"type":"done","finishReason":"cancelled","usage":{"promptTokens":0,"completionTokens":0,"totalTokens":0}}\n',
            ),);

            controller.close();
          }, { once: true, },);
        },
      },);

      return new Response(body, { status: 200, },);
    };

    const fanout = createAcpFanout(() => null, { maxInFlight: 1, }, {
      callerOrigin: "https://self.example",
      transport,
    },);

    const send = fanout.sendPeer({
      correlationId: "peer-cancel",
      origin: "https://peer.example",
      provider: "provider-a",
      model: "model-x",
      prompt: "hello",
    },);

    await entered.promise;
    expect(fanout.inFlight,).toBe(1,);
    const capped = await fanout.sendPeer({
      correlationId: "peer-blocked",
      origin: "https://peer.example",
      provider: "provider-a",
      model: "model-x",
      prompt: "hello",
    },);

    expect(capped.status,).toBe(429,);
    expect(await fanout.cancel("peer-cancel",),).toBe(true,);
    expect(await send,).toEqual({
      ok: false,
      status: 409,
      error: "cancelled",
      message: "peer workload cancelled",
    },);

    expect(fanout.inFlight,).toBe(0,);
  });

  test("peer transport failures surface as a 502 and release the cap", async () => {
    const transport: PeerWorkTransport = async () => {
      throw new Error("peer down",);
    };

    const fanout = createAcpFanout(() => null, { maxInFlight: 1, }, {
      callerOrigin: "https://self.example",
      transport,
    },);

    const result = await fanout.sendPeer({
      correlationId: "peer-fail",
      origin: "https://peer.example",
      provider: "provider-a",
      model: "model-x",
      prompt: "hello",
    },);

    expect(result,).toEqual({ ok: false, status: 502, error: "transport", message: "peer workload failed", },);
    expect(fanout.inFlight,).toBe(0,);
  });
});

describe("default fan-out caps", () => {
  test("a default-constructed fan-out enforces DEFAULT_ACP_FANOUT_CAPS", async () => {
    expect(DEFAULT_ACP_FANOUT_CAPS,).toEqual({ maxInFlight: 4, },);

    const gates = [0, 1, 2, 3,].map(() => deferred<void>());
    const pendings = [0, 1, 2, 3,].map(() => deferred<HarnessTurnResult>());
    const adapters = new Map<string, HarnessAcpAdapter>([
      "p1",
      "p2",
      "p3",
      "p4",
    ].map((profile, index,) =>
      [
        profile,
        fakeAdapter(() => {
          gates[index]?.resolve();
          return pendings[index]!.promise;
        },),
      ] as const
    ),);

    const fanout = createAcpFanout(() => fakeRuntime(adapters, [],));

    const sends = ["p1", "p2", "p3", "p4",].map((profile, index,) =>
      fanout.send({ correlationId: `dflt-${index}`, profile, prompt: "x", },)
    );

    for (const gate of gates) {
      await gate.promise;
    }

    expect(fanout.inFlight,).toBe(DEFAULT_ACP_FANOUT_CAPS.maxInFlight,);

    const capped = await fanout.send({ correlationId: "dflt-over", profile: "p1", prompt: "y", },);
    expect(capped,).toEqual({
      ok: false,
      status: 429,
      error: "fanout_cap_exceeded",
      message: "global ACP fan-out cap reached",
    },);

    for (const pending of pendings) {
      pending.resolve(turnResult("done",),);
    }

    for (const send of sends) {
      expect((await send).ok,).toBe(true,);
    }

    expect(fanout.inFlight,).toBe(0,);
  });
});
