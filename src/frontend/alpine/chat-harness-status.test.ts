// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the assistant-panel harness status slice (HWA-1): admin summary,
 * member fallback on 403, and neutral unavailable states. `./htmx` is mocked
 * (same pattern as chat-actions/dispatch.test.ts); responses are routed by URL.
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import type { HarnessPermissionRow, } from "./admin-harness-permissions";
import { chatHarnessStatus, } from "./chat-harness-status";

interface RecordedCall {
  url: string;
  method: string;
}

let calls: RecordedCall[] = [];
let handler: (url: string, opts?: RequestInit,) => Promise<Response> = async () => Response.json({},);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, options?: RequestInit,) => {
      calls.push({ url, method: options?.method ?? "GET", },);
      return handler(url, options,);
    },
  }),);
}

const host = globalThis as unknown as { __USER_ID?: string };
const originalUserId = host.__USER_ID;

beforeEach(() => {
  calls = [];
  handler = async () => jsonResponse(200, {},);
},);

afterEach(() => {
  host.__USER_ID = originalUserId;
},);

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
  _harnessMemberPerms: HarnessPermissionRow[];
  _harnessMemberDecidingId: string;
  _harnessMemberDecisionError: string;
  loadHarnessAssistantStatus(): Promise<void>;
  _loadMemberHarnessStatus(): Promise<void>;
  answerHarnessMemberPermission(id: string, decision: "approve" | "deny",): Promise<void>;
}

function makeState(): HarnessTestState {
  return {
    _harnessStatus: chatHarnessStatus._harnessStatus,
    _harnessStatusNote: chatHarnessStatus._harnessStatusNote,
    _harnessAdmin: chatHarnessStatus._harnessAdmin,
    _harnessMemberAskCount: chatHarnessStatus._harnessMemberAskCount,
    _harnessMemberPerms: [],
    _harnessMemberDecidingId: chatHarnessStatus._harnessMemberDecidingId,
    _harnessMemberDecisionError: chatHarnessStatus._harnessMemberDecisionError,
    loadHarnessAssistantStatus: chatHarnessStatus.loadHarnessAssistantStatus,
    _loadMemberHarnessStatus: chatHarnessStatus._loadMemberHarnessStatus,
    answerHarnessMemberPermission: chatHarnessStatus.answerHarnessMemberPermission,
  };
}

function jsonResponse(status: number, body: unknown,): Response {
  return new Response(JSON.stringify(body,), { status, headers: { "content-type": "application/json", }, },);
}

/** A schema-valid recorded escalation row. */
function escalation(id: string,): Record<string, string> {
  return {
    id,
    subjectId: "subject-1",
    kind: "root-change",
    targetPath: "/etc/hosts",
    rationale: "test",
    createdAt: "2026-12-27T00:00:00.000Z",
  };
}

function routeAll(status: number, body: unknown = {},): void {
  handler = async () => {
    if (status >= 400) {
      return Promise.reject(Object.assign(new Error(`HTTP ${status}`,), { status, body, },),);
    }

    return jsonResponse(status, body,);
  };
}

const OWN_ASK = {
  id: "ask-1",
  profile: "omp-main",
  tool: "write",
  input: { path: "notes.md", },
  cwd: "/srv/project",
  arrival: 1_700_000_000_000,
  ownerUserId: "u1",
};

const FOREIGN_ASK = { ...OWN_ASK, id: "ask-2", ownerUserId: "u2", };

function forbidden(): Error {
  return Object.assign(new Error("forbidden",), { status: 403, },);
}

function routeMemberPermissions(permissions: () => unknown,): void {
  handler = async (url, opts,) => {
    if (url.startsWith("/api/v1/harness/permissions",) && (opts?.method ?? "GET") === "GET") {
      return jsonResponse(200, permissions(),);
    }

    throw forbidden();
  };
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
      return Promise.reject(Object.assign(new Error("HTTP 403",), { status: 403, body: {}, },),);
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

  test("a malformed queue body degrades to empty while other bodies populate", async () => {
    handler = async (url,) => {
      if (url.includes("queue",)) { return new Response("not json", { status: 200, },); }
      if (url.includes("escalations",)) {
        return jsonResponse(200, { items: [escalation("e1",), escalation("e2",),], },);
      }

      return jsonResponse(200, {},);
    };

    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("admin",);
    expect(state._harnessAdmin?.queueActive,).toBe(0,);
    expect(state._harnessAdmin?.escalations,).toBe(2,);
    expect(state._harnessAdmin?.permissions,).toBe(0,);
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
    handler = async () => {
      throw Object.assign(new Error("unauthorized",), { status: 401, },);
    };

    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessStatus,).toBe("unavailable",);
  });

  test("member loader surfaces 403 as unavailable", async () => {
    handler = async () => {
      throw Object.assign(new Error("forbidden",), { status: 403, },);
    };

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

  test("a thrown 403 falls back to the member view", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ items: [], }));
    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("member",);
  });

  test("member list renders own pending asks from the stubbed response", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ meta: { api_version: "1", }, items: [OWN_ASK,], }));
    const state = makeState();
    await state.loadHarnessAssistantStatus();
    expect(state._harnessStatus,).toBe("member",);
    expect(state._harnessMemberAskCount,).toBe(1,);
    expect(state._harnessMemberPerms.length,).toBe(1,);
    const row = state._harnessMemberPerms[0];
    expect(row?.id,).toBe("ask-1",);
    expect(row?.profile,).toBe("omp-main",);
    expect(row?.tool,).toBe("write",);
    expect(row?.cwd,).toBe("/srv/project",);
    expect(row?.input,).toContain("notes.md",);
  });

  test("a non-owner ask is not rendered in the member list", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ items: [OWN_ASK, FOREIGN_ASK,], }));
    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessMemberPerms.map((row,) => row.id),).toEqual(["ask-1",],);
    expect(state._harnessMemberAskCount,).toBe(1,);
  });

  test("an empty member queue renders no rows and a zero count", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ items: [], }));
    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessStatus,).toBe("member",);
    expect(state._harnessMemberPerms,).toEqual([],);
    expect(state._harnessMemberAskCount,).toBe(0,);
  });

  test("approve posts to the approve endpoint then refreshes list and count", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ items: [OWN_ASK, FOREIGN_ASK,], }));
    const state = makeState();
    await state._loadMemberHarnessStatus();
    expect(state._harnessMemberAskCount,).toBe(1,);

    calls = [];
    handler = async (url, opts,) => {
      if ((opts?.method ?? "GET") === "POST") { return jsonResponse(200, { ok: true, },); }
      if (url === "/api/v1/harness/permissions") { return jsonResponse(200, { items: [], },); }
      throw forbidden();
    };

    await state.answerHarnessMemberPermission("ask-1", "approve",);

    expect(calls[0],).toEqual({ url: "/api/v1/harness/permissions/ask-1/approve", method: "POST", },);
    expect(calls[1],).toEqual({ url: "/api/v1/harness/permissions", method: "GET", },);
    expect(state._harnessMemberPerms,).toEqual([],);
    expect(state._harnessMemberAskCount,).toBe(0,);
    expect(state._harnessMemberDecidingId,).toBe("",);
    expect(state._harnessMemberDecisionError,).toBe("",);
  });

  test("deny posts to the deny endpoint then refreshes list and count", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ items: [OWN_ASK,], }));
    const state = makeState();
    await state._loadMemberHarnessStatus();

    calls = [];
    handler = async (url, opts,) => {
      if ((opts?.method ?? "GET") === "POST") { return jsonResponse(200, { ok: true, },); }
      if (url === "/api/v1/harness/permissions") { return jsonResponse(200, { items: [], },); }
      throw forbidden();
    };

    await state.answerHarnessMemberPermission("ask-1", "deny",);

    expect(calls.map((call,) => `${call.method} ${call.url}`),).toEqual([
      "POST /api/v1/harness/permissions/ask-1/deny",
      "GET /api/v1/harness/permissions",
    ],);

    expect(state._harnessMemberPerms,).toEqual([],);
    expect(state._harnessMemberAskCount,).toBe(0,);
  });

  test("a failed decision leaves the member list and count unchanged", async () => {
    host.__USER_ID = "u1";
    routeMemberPermissions(() => ({ items: [OWN_ASK,], }));
    const state = makeState();
    await state._loadMemberHarnessStatus();

    calls = [];
    handler = async () => {
      throw forbidden();
    };

    await state.answerHarnessMemberPermission("ask-1", "approve",);

    expect(calls.some((call,) => call.method === "GET"),).toBe(false,);
    expect(state._harnessMemberPerms.map((row,) => row.id),).toEqual(["ask-1",],);
    expect(state._harnessMemberAskCount,).toBe(1,);
    expect(state._harnessMemberDecisionError,).not.toBe("",);
    expect(state._harnessMemberDecidingId,).toBe("",);
  });
},);
