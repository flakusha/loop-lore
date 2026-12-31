// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI /sessions command and its HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import type { ChatHost, ChatMessage, } from "./chat/types";
import {
  dispatchSessionsCommand,
  listSessions,
  revokeSession,
  SESSIONS_COMMANDS,
  setFetch,
} from "./sessions-commands";

const SESSIONS = [
  {
    id: "aaaaaaaa-1111",
    ip: "10.0.0.1",
    userAgent: "pi-tui",
    createdAt: "2026-12-30T10:00:00Z",
    lastActivity: "2026-12-31T09:00:00Z",
    isCurrent: false,
  },
  {
    id: "bbbbbbbb-2222",
    ip: "10.0.0.2",
    userAgent: "Mozilla/5.0",
    createdAt: "2026-12-31T08:00:00Z",
    lastActivity: "2026-12-31T09:30:00Z",
    isCurrent: true,
  },
];

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; method: string | undefined }> = [];

/** Queued replies consumed in order; `undefined` answers 204 with no body. */
let replies: Array<{ status: number; body?: unknown }> = [];

function stub(): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, method: options?.method, },);
    const reply = replies.shift() ?? { status: 200, body: {}, };
    if (reply.status >= 400) {
      return Promise.resolve({
        ok: false,
        error: new Error(`HTTP ${reply.status}`,),
        status: reply.status,
        headers: new Headers(),
      } as unknown as FetchResult<T>,);
    }

    return Promise.resolve({
      ok: true,
      data: (reply.body ?? (reply.status === 204 ? "" : {})) as T,
      status: reply.status,
      headers: new Headers(),
    },);
  };

  setFetch(fn,);
}

function listReply(): void {
  replies = [{ status: 200, body: { data: SESSIONS, }, },];
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    sessionToken: "tok",
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  } as unknown as ChatHost & { shown: string[]; errors: string[] };
}

afterEach(() => {
  calls.length = 0;
  replies = [];
  setFetch(safeFetch,);
},);

describe("sessions commands", () => {
  it("advertises the /sessions descriptor for the completion strip", () => {
    expect(SESSIONS_COMMANDS.map((c,) => c.name),).toEqual(["sessions",],);
  });

  it("lists sessions as numbered rows with a current marker", async () => {
    stub();
    listReply();
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions",),).toBe(true,);
    expect(calls,).toEqual([
      { url: "http://localhost:3000/api/v1/sessions?pageSize=50", method: "GET", },
    ],);

    expect(host.shown[0],).toContain("1. aaaaaaaa",);
    expect(host.shown[0],).toContain("← current",);
    expect(host.shown[0],).toContain("2. bbbbbbbb",);
    expect(host.errors,).toEqual([],);
  });

  it("surfaces list failures through showError", async () => {
    stub();
    replies = [{ status: 500, },];
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions",),).toBe(true,);
    expect(host.errors[0],).toContain("HTTP 500",);
    expect(host.shown,).toEqual([],);
  });

  it("resolves /sessions revoke <n> through the list and DELETEs the id", async () => {
    stub();
    listReply();
    replies = [{ status: 200, body: { data: SESSIONS, }, }, { status: 204, },];
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions revoke 1",),).toBe(true,);
    expect(calls.map((call,) => `${call.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/sessions?pageSize=50",
      "DELETE http://localhost:3000/api/v1/sessions/aaaaaaaa-1111",
    ],);

    expect(host.shown[0],).toContain("Revoked session aaaaaaaa",);
    expect(host.errors,).toEqual([],);
  });

  it("refuses to revoke the current session before any DELETE", async () => {
    stub();
    listReply();
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions revoke 2",),).toBe(true,);
    expect(calls,).toHaveLength(1,);
    expect(host.errors[0],).toContain("log out",);
  });

  it("surfaces the server rejection for a non-current revoke", async () => {
    stub();
    listReply();
    replies = [{ status: 200, body: { data: SESSIONS, }, }, { status: 400, },];
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions revoke 1",),).toBe(true,);
    expect(host.errors[0],).toContain("Revoke failed: HTTP 400",);
  });

  it("rejects out-of-range and non-numeric revoke targets with usage", async () => {
    stub();
    listReply();
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions revoke 9",),).toBe(true,);
    expect(host.errors[0],).toContain("No session #9",);
    expect(await dispatchSessionsCommand(host, "/sessions revoke abc",),).toBe(true,);
    expect(host.errors[1],).toContain("Usage: /sessions revoke <n>",);
    expect(calls,).toHaveLength(1,);
  });

  it("explains that switch is unavailable and performs no fetch", async () => {
    stub();
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions switch 1",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.shown[0],).toContain("not available",);
    expect(host.shown[0],).toContain("session token",);
  });

  it("answers unknown subcommands with usage and never falls through", async () => {
    stub();
    const host = makeHost();

    expect(await dispatchSessionsCommand(host, "/sessions frobnicate",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage: /sessions",);
    expect(await dispatchSessionsCommand(host, "/sessions revoke",),).toBe(true,);
    expect(host.errors[1],).toContain("Usage: /sessions revoke <n>",);
    expect(calls,).toEqual([],);
  });

  it("returns false for unowned commands", async () => {
    stub();
    expect(await dispatchSessionsCommand(makeHost(), "/chars",),).toBe(false,);
    expect(calls,).toEqual([],);
  });

  it("pins the wrapper request shapes", async () => {
    stub();
    listReply();
    replies = [{ status: 200, body: { data: SESSIONS, }, }, { status: 204, },];

    const listed = await listSessions("tok",);
    expect(listed.ok && listed.data[0].id,).toBe("aaaaaaaa-1111",);
    const revoked = await revokeSession("aaaaaaaa-1111", "tok",);
    expect(revoked,).toEqual({ ok: true, data: { sessionId: "aaaaaaaa-1111", }, },);
    expect(calls.map((call,) => `${call.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/sessions?pageSize=50",
      "DELETE http://localhost:3000/api/v1/sessions/aaaaaaaa-1111",
    ],);
  });
});
