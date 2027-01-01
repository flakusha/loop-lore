// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  AGENT_TOKEN_SCOPES,
  type AgentTokenRow,
  createAdminAgentTokens,
} from "./admin-agent-tokens";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; adminAgentTokens?: unknown };
const originalFetch = g.apiFetch;

const RAW = "agt_one-time-secret-value";
const MINT = {
  data: { id: "tok-1", scope: "agent:check", expiresAt: "2027-01-02T00:00:00Z", token: RAW, },
};

let handler: ApiFetchMock = async () => Response.json({},);
let calls: { url: string; opts?: RequestInit }[] = [];
let panel: ReturnType<typeof createAdminAgentTokens>;
let storageWrites: string[];

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url, opts,) => {
    calls.push({ url: String(url,), opts, },);
    const res = await handler(url, opts,);
    if (res.ok) { return res; }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text,);
    } catch { /* plain-text error body */ }

    throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
  };

  panel = createAdminAgentTokens();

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

test("factory is registered globally and scopes mirror the backend union", () => {
  expect(g.adminAgentTokens,).toBe(createAdminAgentTokens,);
  expect(AGENT_TOKEN_SCOPES,).toEqual([
    "agent:worktree",
    "agent:check",
    "agent:commit",
    "agent:finalize",
    "agent:tickets",
  ],);
});

test("mint without ttl sends scope only, shows the token once in memory, and tracks a secret-free row", async () => {
  handler = async () => Response.json(MINT,);
  panel.agentNewScope = "agent:check";
  await panel.mintToken();

  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(post?.url,).toBe("/api/v1/admin/agent-tokens",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ scope: "agent:check", },);
  expect(panel.agentMintedToken,).toBe(RAW,);
  expect(panel.agentTokenModalOpen,).toBe(true,);
  expect(panel.agentMintedExpiresAt,).toContain("2027-01-02",);
  expect(panel.agentTokens,).toEqual([{
    id: "tok-1",
    scope: "agent:check",
    expiresAt: "2027-01-02T00:00:00Z",
    revokedAt: null,
  },],);

  expect(JSON.stringify(panel.agentTokens,),).not.toContain(RAW,);
  expect(storageWrites.join("\n",),).not.toContain(RAW,);
  expect(String(panel.agentNewScope,),).toBe("agent:worktree",);
});

test("mint with ttl hours converts to ttlMs", async () => {
  handler = async () => Response.json(MINT,);
  panel.agentNewTtlHours = "2";
  await panel.mintToken();
  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({
    scope: "agent:worktree",
    ttlMs: 7_200_000,
  },);
});

test("mint refuses an invalid scope and a non-positive ttl without a request", async () => {
  panel.agentNewScope = "agent:nope" as never;
  await panel.mintToken();
  expect(calls.length,).toBe(0,);
  expect(panel.agentError,).toBe(t("admin.agentTokens.invalidScope",),);

  panel.agentNewScope = "agent:check";
  panel.agentNewTtlHours = "-1";
  await panel.mintToken();
  expect(calls.length,).toBe(0,);
  expect(panel.agentError,).toBe(t("admin.agentTokens.invalidTtl",),);
});

test("closing the show-once modal clears the plaintext token", async () => {
  handler = async () => Response.json(MINT,);
  await panel.mintToken();
  panel.closeTokenModal();
  expect(panel.agentMintedToken,).toBeNull();
  expect(panel.agentTokenModalOpen,).toBe(false,);
  expect(panel.agentStatus,).toBe(t("admin.agentTokens.mintDone",),);
  expect(storageWrites.length,).toBe(0,);
});

test("failed mint surfaces the refusal and neither opens the modal nor adds a row", async () => {
  handler = async () => Response.json({ message: "nope", }, { status: 403, },);
  await panel.mintToken();
  expect(panel.agentError,).toContain("nope",);
  expect(panel.agentTokenModalOpen,).toBe(false,);
  expect(panel.agentMintedToken,).toBeNull();
  expect(panel.agentTokens,).toEqual([],);
});

test("revoke requires confirmation, DELETEs by id and stamps the session row", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") { return Response.json(MINT,); }
    return Response.json({ data: { id: "tok-1", revokedAt: "2027-01-03T00:00:00Z", }, },);
  };

  await panel.mintToken();
  panel.closeTokenModal();
  calls = [];

  await panel.confirmRevoke();
  expect(calls.length,).toBe(0,);

  panel.beginRevoke(panel.agentTokens[0] as AgentTokenRow,);
  await panel.confirmRevoke();
  const del = calls.find((c,) => c.opts?.method === "DELETE");
  expect(del?.url,).toBe("/api/v1/admin/agent-tokens/tok-1",);
  expect(panel.agentTokens[0]?.revokedAt,).toBe("2027-01-03T00:00:00Z",);
  expect(panel.agentRevokeTarget,).toBeNull();
  expect(panel.agentStatus,).toBe(t("admin.agentTokens.revoked",),);
});

test("revoke by pasted id encodes the id; cancel abandons without a request", async () => {
  handler = async () => Response.json({ data: { id: "x/y", revokedAt: "2027-01-03T00:00:00Z", }, },);

  panel.agentRevokeId = "  ";
  panel.beginRevokeById();
  expect(panel.agentRevokeTarget,).toBeNull();
  expect(panel.agentError,).toBe(t("admin.agentTokens.required",),);

  panel.agentRevokeId = "tok-9";
  panel.beginRevokeById();
  panel.cancelRevoke();
  expect(panel.agentRevokeTarget,).toBeNull();
  expect(calls.length,).toBe(0,);

  panel.agentRevokeId = "x/y";
  panel.beginRevokeById();
  await panel.confirmRevoke();
  const del = calls.find((c,) => c.opts?.method === "DELETE");
  expect(del?.url,).toBe("/api/v1/admin/agent-tokens/x%2Fy",);
  expect(panel.agentRevokeId,).toBe("",);
});

test("tokenState distinguishes active, revoked and expired rows", () => {
  const base: AgentTokenRow = {
    id: "t",
    scope: "agent:check",
    expiresAt: "2999-01-01T00:00:00Z",
    revokedAt: null,
  };

  expect(panel.tokenState(base,),).toBe("active",);
  expect(panel.tokenState({ ...base, revokedAt: "2027-01-03T00:00:00Z", },),).toBe("revoked",);
  expect(panel.tokenState({ ...base, expiresAt: "2020-01-01T00:00:00Z", },),).toBe("expired",);
});
