// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminIntegrationTokensState,
  createAdminIntegrationTokens,
  type IntegrationTokenRow,
} from "./admin-integration-tokens";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

const RAW = "llri_one-time-secret-value";
const ROW: IntegrationTokenRow = {
  id: "t1",
  name: "ci-runner",
  scopes: "read",
  issuerAdminUserId: "admin1",
  createdAt: "2026-01-01T00:00:00Z",
  lastUsedAt: null,
  revokedAt: null,
  expiresAt: "2999-01-02T00:00:00Z",
};

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminIntegrationTokensState;
let storageWrites: string[];

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  state = createAdminIntegrationTokens();

  storageWrites = [];
  const store = {
    getItem: (_k: string,) => null,
    setItem: (k: string, v: string,) => {
      storageWrites.push(`${k}=${v}`,);
    },
    removeItem: (_k: string,) => {},
    clear: () => {},
  };

  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, },);
  Object.defineProperty(globalThis, "sessionStorage", { value: store, configurable: true, },);
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadTokens maps secret-free rows and strips any stray token field", async () => {
  handler = async () =>
    Response.json({
      data: [{ ...ROW, token: RAW, token_hash: "should-not-leak", },],
    },);

  await state.loadTokens();

  expect(state.tokens.length,).toBe(1,);
  expect(state.tokens[0],).toEqual(ROW,);
  expect(JSON.stringify(state.tokens,),).not.toContain(RAW,);
  expect(JSON.stringify(state.tokens,),).not.toContain("should-not-leak",);
});

test("mint with omitted expiry sends no expiresAt and shows the token once in memory only", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") {
      return Response.json({
        data: { id: "t1", name: "ci-runner", scopes: "read", expiresAt: "2026-01-02T00:00:00Z", token: RAW, },
      },);
    }

    return Response.json({ data: [ROW,], },);
  };

  state.newName = "ci-runner";
  state.newScope = "chat-write";

  await state.mintToken();

  const post = calls.find((c,) => c.opts?.method === "POST");
  const body = JSON.parse(String(post?.opts?.body,),) as Record<string, unknown>;
  expect(body.name,).toBe("ci-runner",);
  expect(body.scopes,).toBe("chat-write",);
  expect("expiresAt" in body,).toBe(false,);
  expect(state.mintedToken,).toBe(RAW,);
  expect(state.tokenModalOpen,).toBe(true,);
  expect(state.mintedExpiresAt,).toContain("2026-01-02",);
  // List state and storage must never carry the plaintext token.
  expect(JSON.stringify(state.tokens,),).not.toContain(RAW,);
  expect(storageWrites.join("\n",),).not.toContain(RAW,);
  expect(state.newName,).toBe("",);
});

test("closing the show-once modal clears the plaintext token", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") {
      return Response.json({
        data: { id: "t1", name: "ci-runner", scopes: "read", expiresAt: "2026-01-02T00:00:00Z", token: RAW, },
      },);
    }

    return Response.json({ data: [ROW,], },);
  };

  state.newName = "ci-runner";
  await state.mintToken();
  expect(state.mintedToken,).toBe(RAW,);

  state.closeTokenModal();

  expect(state.mintedToken,).toBeNull();
  expect(state.tokenModalOpen,).toBe(false,);
  expect(state.message,).not.toBe("",);
  expect(storageWrites.length,).toBe(0,);
});

test("mint sends ISO expiresAt when provided and refuses an empty name without a request", async () => {
  state.newName = "  ";
  await state.mintToken();
  expect(calls.length,).toBe(0,);
  expect(state.error,).not.toBe("",);

  handler = async (_url, opts,) => {
    if (opts?.method === "POST") {
      return Response.json({
        data: { id: "t1", name: "ci", scopes: "read", expiresAt: "2026-01-08T00:00:00Z", token: RAW, },
      },);
    }

    return Response.json({ data: [], },);
  };

  state.newName = "ci";
  state.newExpiresAt = "2026-01-08T00:00";
  await state.mintToken();

  const post = calls.find((c,) => c.opts?.method === "POST");
  const body = JSON.parse(String(post?.opts?.body,),) as { expiresAt?: string };
  expect(body.expiresAt,).toBe(new Date("2026-01-08T00:00",).toISOString(),);
});

test("failed mint surfaces the refusal and does not open the token modal", async () => {
  handler = async () =>
    Response.json(
      { error: "invalid_expires_at: expiresAt must be an ISO 8601 instant", code: "bad_request", },
      { status: 400, },
    );

  state.newName = "ci";

  await state.mintToken();

  expect(state.tokenModalOpen,).toBe(false,);
  expect(state.mintedToken,).toBeNull();
  expect(state.error,).toContain("invalid_expires_at",);
});

test("revoke requires confirmation, DELETEs by id, then reloads the list", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "DELETE") {
      return Response.json({ data: { id: "t1", revokedAt: "2026-01-03T00:00:00Z", }, },);
    }

    return Response.json({ data: [], },);
  };

  await state.confirmRevoke();
  expect(calls.length,).toBe(0,);

  state.beginRevoke(ROW,);
  expect(state.revokeTarget,).toBe(ROW,);
  await state.confirmRevoke();

  const del = calls.find((c,) => c.opts?.method === "DELETE");
  expect(del?.url,).toBe("/api/v1/admin/integration-tokens/t1",);
  expect(state.revokeTarget,).toBeNull();
  expect(state.message,).not.toBe("",);
});

test("cancelRevoke abandons the pending revoke without a request", () => {
  state.beginRevoke(ROW,);
  state.cancelRevoke();
  expect(state.revokeTarget,).toBeNull();
  expect(calls.length,).toBe(0,);
});

test("tokenState distinguishes active, revoked and expired rows", () => {
  expect(state.tokenState(ROW,),).toBe("active",);
  expect(state.tokenState({ ...ROW, revokedAt: "2026-01-03T00:00:00Z", },),).toBe("revoked",);
  expect(state.tokenState({ ...ROW, expiresAt: "2020-01-01T00:00:00Z", },),).toBe("expired",);
});

test("failed load surfaces the error and keeps the list empty", async () => {
  handler = async () => Response.json({ error: "boom", code: "server_error", }, { status: 500, },);

  await state.loadTokens();

  expect(state.error,).toContain("boom",);
  expect(state.tokens,).toEqual([],);
  expect(state.loading,).toBe(false,);
});
