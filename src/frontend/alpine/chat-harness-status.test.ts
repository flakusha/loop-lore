// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the assistant-panel harness status slice (HWA-1): admin summary,
 * member fallback on 403, and neutral unavailable states. `./htmx` is mocked
 * (same pattern as chat-actions/dispatch.test.ts); responses are routed by URL.
 */
import { expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatHarnessStatus, } from "./chat-harness-status";

let handler: (url: string,) => Promise<Response> = async () => Response.json({},);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string,) => handler(url,),
  }),);
}

interface HarnessTestState {
  _harnessStatus: string;
  _harnessStatusNote: string;
  _harnessAdmin: {
    queueActive: number;
    queueCeiling: number | null;
    permissions: number;
    escalations: number;
    lastRun: string;
  } | null;
  _harnessMemberAskCount: number;
  loadHarnessAssistantStatus(): Promise<void>;
  _loadMemberHarnessStatus(): Promise<void>;
}

function makeState(): HarnessTestState {
  return {
    _harnessStatus: chatHarnessStatus._harnessStatus,
    _harnessStatusNote: chatHarnessStatus._harnessStatusNote,
    _harnessAdmin: chatHarnessStatus._harnessAdmin,
    _harnessMemberAskCount: chatHarnessStatus._harnessMemberAskCount,
    loadHarnessAssistantStatus: chatHarnessStatus.loadHarnessAssistantStatus,
    _loadMemberHarnessStatus: chatHarnessStatus._loadMemberHarnessStatus,
  };
}

function jsonResponse(status: number, body: unknown,): Response {
  return new Response(JSON.stringify(body,), { status, headers: { "content-type": "application/json", }, },);
}

function routeAll(status: number, body: unknown = {},): void {
  handler = async () => jsonResponse(status, body,);
}

describeOrSkip("chat-harness-status", () => {
  test("admin happy path summarises queue, permissions, escalations and runs", async () => {
    routeAll(200,);
    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("admin",);
    expect(state._harnessAdmin?.queueActive,).toBe(0,);
    expect(state._harnessAdmin?.permissions,).toBe(0,);
    expect(state._harnessAdmin?.escalations,).toBe(0,);
    expect(state._harnessMemberAskCount,).toBe(0,);
  });

  test("a rejected fetch lands in the neutral unavailable state", async () => {
    handler = async (url,) => {
      if (url.includes("queue",)) { throw new Error("network down",); }
      return jsonResponse(200, {},);
    };

    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
    expect(state._harnessAdmin,).toBeNull();
  });

  test("any 403 drops admin data and falls back to the member view", async () => {
    handler = async (url,) => {
      if (url.includes("permissions",)) { return jsonResponse(200, { items: [], },); }
      return jsonResponse(403, {},);
    };

    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("member",);
    expect(state._harnessAdmin,).toBeNull();
  });

  test("401 lands in unavailable without admin data", async () => {
    routeAll(401,);
    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
    expect(state._harnessAdmin,).toBeNull();
  });

  test("503 lands in unavailable without admin data", async () => {
    routeAll(503,);
    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
    expect(state._harnessAdmin,).toBeNull();
  });

  test("does not start a second load while one is in flight", async () => {
    let calls = 0;
    handler = async () => {
      calls++;
      return jsonResponse(200, {},);
    };

    const state = makeState();
    state._harnessStatus = "loading";
    await state.loadHarnessAssistantStatus();
    expect(calls,).toBe(0,);
  });

  test("member loader surfaces 401 as unavailable", async () => {
    routeAll(401,);
    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
  });

  test("member loader surfaces 403 as unavailable", async () => {
    routeAll(403,);
    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
  });

  test("member loader failure lands in unavailable", async () => {
    handler = async () => {
      throw new Error("boom",);
    };

    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
    expect(state._harnessMemberAskCount,).toBe(0,);
  });
},);
