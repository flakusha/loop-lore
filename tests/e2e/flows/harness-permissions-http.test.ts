// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: harness permission approval over real HTTP routes with a controllable
 * ACP adapter (no subprocess, no ports):
 *   - an adapter emits a permission ask through the runtime-wired
 *     onPermissionRequest hook -> the real queue parks it;
 *   - GET /api/v1/harness/permissions lists the parked ask;
 *   - POST .../approve delivers allow_once to the adapter (turn continues);
 *   - POST .../deny delivers reject_once to the adapter (turn rejects);
 *   - a non-owner non-admin gets 403 on decide (ownership enforced).
 * Deterministic: no real binaries, no sleeps — polling is bounded HTTP reads.
 */

import { type HarnessAcpConfig, } from "@/config/schema/harness";
import {
  type HarnessAcpAdapter,
  type HarnessAdapterCommandOptions,
  type HarnessAdapterFactory,
  type HarnessTurnResult,
  type PendingPermission,
  type PermissionOutcome,
  type WirePermissionOutcome,
} from "@/integrations/harness/adapter-types";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "@/integrations/harness/admin-settings";
import { getHarnessRuntime, initHarnessRuntime, resetHarnessRuntime, } from "@/integrations/harness/runtime";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

const PERM = "/api/v1/harness/permissions";

/** ACP config the admin store and runtime are seeded with. */
function acpConfig(): HarnessAcpConfig {
  return {
    enabled: true,
    profiles: [
      {
        name: "omp",
        command: ["omp",],
        fs: false,
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
        tosGrayzoneAcknowledged: true,
        sandboxRoot: process.cwd(),
      },
    ],
  };
}

type TurnOutcome = { kind: "continued" | "rejected"; outcome: PermissionOutcome };

/**
 * Controllable ACP adapter factory. The runtime wires onPermissionRequest to
 * the real queue; calling emitAsk() triggers that hook (adapter emits ask) and
 * returns a "turn" promise that settles when respondPermission is called —
 * making the turn-continues/rejects outcome observable.
 */
function controlledPermissionFactory(): {
  factory: HarnessAdapterFactory;
  /** Emits a permission ask through the runtime-wired hook and returns the turn promise. */
  emitAsk: (pending: PendingPermission,) => Promise<TurnOutcome>;
  /** Outcomes delivered to the adapter via respondPermission. */
  decisions: PermissionOutcome[];
} {
  let onPermissionRequest: ((pending: PendingPermission,) => void) | undefined;
  let resolveTurn: ((value: TurnOutcome,) => void) | undefined;
  const decisions: PermissionOutcome[] = [];

  const result: HarnessTurnResult = {
    text: "ok",
    stopReason: "end_turn",
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, },
    costUsd: null,
    acpSessionId: "perm-e2e-session",
    transcript: { text: "ok", thinking: [], modes: [], toolCalls: [], toolResults: [], },
  };

  const adapter: HarnessAcpAdapter = {
    enumerateModels: () => Promise.resolve(["zai/flash",],),
    setModel: () => Promise.resolve(),
    setEffort: () => Promise.resolve(),
    prompt: () => Promise.resolve(result,),
    cancel: () => Promise.resolve(),
    fetchUsageReports: () => Promise.resolve(null,),
    quotaSurface: "none",
    pendingPermission: () => null,
    respondPermission: (outcome: PermissionOutcome,): WirePermissionOutcome => {
      decisions.push(outcome,);
      const answer: WirePermissionOutcome = outcome.outcome === "allow_once"
        ? { outcome: "selected", optionId: "allow-once", }
        : { outcome: "selected", optionId: "reject-once", };

      resolveTurn?.({
        kind: outcome.outcome === "allow_once" ? "continued" : "rejected",
        outcome,
      },);

      return answer;
    },
    close: () => {},
    setMode: () => Promise.resolve({},),
    listSessions: () => Promise.resolve([],),
    resumeSession: () => Promise.resolve(),
    loadSession: () => Promise.resolve({ text: "", thinking: [], modes: [], toolCalls: [], toolResults: [], },),
  };

  const factory: HarnessAdapterFactory = (
    _profile: string,
    _command: string[],
    opts?: HarnessAdapterCommandOptions,
  ) => {
    onPermissionRequest = opts?.onPermissionRequest;
    return Promise.resolve(adapter,);
  };

  function emitAsk(pending: PendingPermission,): Promise<TurnOutcome> {
    const gate = Promise.withResolvers<TurnOutcome>();
    resolveTurn = gate.resolve;
    if (!onPermissionRequest) { throw new Error("adapter onPermissionRequest not wired",); }
    onPermissionRequest(pending,);
    return gate.promise;
  }

  return { factory, emitAsk, decisions, };
}

/** Poll the permission list until at least `count` asks are present (bounded ~6s). */
async function waitForListed(
  api: ApiClient,
  count: number,
): Promise<Array<{ id: string; profile: string; tool: string | null; ownerUserId: string | null }>> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await api.get<
      { items: Array<{ id: string; profile: string; tool: string | null; ownerUserId: string | null }> }
    >(PERM,);

    expect(res.ok,).toBe(true,);
    const items = res.data!.items;
    if (items.length >= count) { return items; }
  }

  const res = await api.get<
    { items: Array<{ id: string; profile: string; tool: string | null; ownerUserId: string | null }> }
  >(PERM,);

  throw new Error(`expected ${count} permission ask(s), got ${JSON.stringify(res.data?.items,)}`,);
}

/** Park a dangerous ask owned by admin directly in the queue (for the 403 case). */
async function parkOwnedAsk(): Promise<string> {
  const runtime = getHarnessRuntime();
  if (!runtime) { throw new Error("runtime not initialized",); }
  const parked = await runtime.permissions.submit({
    profile: "omp",
    pending: { params: { command: "deploy", cwd: "/srv/project", }, kind: "execute", },
    sandboxRoot: process.cwd(),
    ownerUserId: SEED.admin.id,
  },);

  if (parked.decision !== "pending") { throw new Error(`expected pending, got ${parked.decision}`,); }
  return parked.id;
}

describe("Harness permission approve/deny E2E (HTTP)", () => {
  let server: TestServer;
  let admin: ApiClient;
  let user: ApiClient;

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);
    admin = createClient(server.url,);
    user = createClient(server.url,);
    await admin.loginAs(SEED.admin.username, SEED.admin.password,);
    await user.loginAs(SEED.user.username, SEED.user.password,);
  },);

  afterAll(async () => {
    resetHarnessRuntime();
    resetHarnessAdminSettings();
    await server.close();
  },);

  test("approve: adapter emits ask -> listed -> HTTP approve -> adapter receives allow_once (turn continues)", async () => {
    const ctl = controlledPermissionFactory();
    initHarnessAdminSettings(acpConfig(),);
    initHarnessRuntime(acpConfig(), ctl.factory,);
    const runtime = getHarnessRuntime()!;
    await runtime.registry.ensureProbed("omp",);
    try {
      // Adapter emits a permission ask (runtime wires onPermissionRequest to the real queue).
      const turn = ctl.emitAsk({ params: { command: "deploy", cwd: "/srv/project", }, kind: "execute", },);
      await runtime.permissions.idle();

      // Ask is listed via real HTTP route.
      const items = await waitForListed(admin, 1,);
      expect(items[0]!.profile,).toBe("omp",);
      expect(items[0]!.tool,).toBe("execute",);
      const askId = items[0]!.id;

      // Approve via real HTTP route.
      const res = await admin.post(`${PERM}/${askId}/approve`,);
      expect(res.status,).toBe(200,);
      expect(res.data,).toMatchObject({ ok: true, },);

      // Adapter/turn outcome observable: adapter received allow_once and turn continued.
      const outcome = await turn;
      expect(outcome,).toEqual({ kind: "continued", outcome: { outcome: "allow_once", }, },);
      expect(ctl.decisions,).toEqual([{ outcome: "allow_once", },],);

      // Ask is no longer pending.
      const after = await admin.get<{ items: Array<{ id: string }> }>(PERM,);
      expect(after.ok,).toBe(true,);
      expect(after.data!.items.find((item,) => item.id === askId),).toBeUndefined();
    } finally {
      resetHarnessRuntime();
      resetHarnessAdminSettings();
    }
  });

  test("deny: adapter emits ask -> listed -> HTTP deny -> adapter receives reject_once (turn rejects)", async () => {
    const ctl = controlledPermissionFactory();
    initHarnessAdminSettings(acpConfig(),);
    initHarnessRuntime(acpConfig(), ctl.factory,);
    const runtime = getHarnessRuntime()!;
    await runtime.registry.ensureProbed("omp",);
    try {
      const turn = ctl.emitAsk({
        params: { command: "remove artifact", cwd: "/srv/project", },
        kind: "execute",
      },);

      await runtime.permissions.idle();

      const items = await waitForListed(admin, 1,);
      const askId = items[0]!.id;
      expect(items[0]!.tool,).toBe("execute",);

      const res = await admin.post(`${PERM}/${askId}/deny`,);
      expect(res.status,).toBe(200,);
      expect(res.data,).toMatchObject({ ok: true, },);

      // Adapter/turn outcome observable: adapter received reject_once and turn rejected.
      const outcome = await turn;
      expect(outcome,).toEqual({ kind: "rejected", outcome: { outcome: "reject_once", }, },);
      expect(ctl.decisions,).toEqual([{ outcome: "reject_once", },],);

      const after = await admin.get<{ items: Array<{ id: string }> }>(PERM,);
      expect(after.ok,).toBe(true,);
      expect(after.data!.items.find((item,) => item.id === askId),).toBeUndefined();
    } finally {
      resetHarnessRuntime();
      resetHarnessAdminSettings();
    }
  });

  test("ownership: non-admin cannot decide another user's ask (403) and ask remains pending", async () => {
    initHarnessAdminSettings(acpConfig(),);
    initHarnessRuntime(acpConfig(), controlledPermissionFactory().factory,);
    const runtime = getHarnessRuntime()!;
    await runtime.registry.ensureProbed("omp",);
    try {
      // Park an ask owned by the admin (real queue, parkable execute ask).
      const askId = await parkOwnedAsk();

      // Non-admin listing is scoped to own asks, so it must not see the admin's ask.
      const userList = await user.get<{ items: Array<{ id: string }> }>(PERM,);
      expect(userList.ok,).toBe(true,);
      expect(userList.data!.items.find((item,) => item.id === askId),).toBeUndefined();

      // Non-admin decide is refused with 403 (ownership enforced by queue).
      const denied = await user.post(`${PERM}/${askId}/deny`,);
      expect(denied.status,).toBe(403,);

      // Ask is still pending for the owner/admin.
      const adminList = await admin.get<{ items: Array<{ id: string }> }>(PERM,);
      expect(adminList.ok,).toBe(true,);
      expect(adminList.data!.items.find((item,) => item.id === askId),).toBeDefined();

      // Cleanup: owner resolves it so the queue is empty for following tests.
      const cleanup = await admin.post(`${PERM}/${askId}/deny`,);
      expect(cleanup.status,).toBe(200,);
    } finally {
      resetHarnessRuntime();
      resetHarnessAdminSettings();
    }
  });
});
