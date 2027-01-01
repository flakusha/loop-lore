// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for the five read-only admin GET helpers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import {
  ADMIN_ONLY,
  batchDeleteAdminWorlds,
  createDbBackup,
  createIntegrationToken,
  createUserWorktreeGrant,
  deleteAdminChat,
  deleteAdminUser,
  deleteAdminWorld,
  loadAdminAudit,
  loadAdminAuditEntry,
  loadAdminChat,
  loadAdminChats,
  loadAdminStats,
  loadAdminUser,
  loadAdminUsers,
  loadAdminWorld,
  loadAdminWorlds,
  loadCronJobs,
  loadDbBackups,
  loadHealth,
  loadIntegrationTokens,
  loadIntegrityStatus,
  loadModerationFlags,
  loadTelemetryAux,
  loadUserWorktreeGrants,
  loadWatchdogEvents,
  pinAdminChat,
  previewOwnerSweep,
  recoverIntegrity,
  revokeAgentToken,
  revokeIntegrationToken,
  revokeUserWorktreeGrant,
  runCronJob,
  setFetch,
  updateAdminChat,
  updateAdminUserRole,
} from "./admin-status-api";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/** Direct wire tests for the five read-only admin GET helpers. */

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

/** Stub a successful response while recording the exact request options. */
function stub(data: unknown,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

/** Stub a successful response with a caller-set status (e.g. 204). */
function stubStatus(data: unknown, status: number,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: data as T, status, headers: new Headers(), },);
    },
  );
}

/** Assert one recorded call by URL fragment, method and optional body. */
function expectCall(index: number, urlPart: string, method: string, body?: unknown,): void {
  expect(calls[index]!.url,).toContain(urlPart,);
  expect(calls[index]!.options.method,).toBe(method,);
  expect(calls[index]!.options.auth,).toEqual({ sessionToken: "tok", },);
  if (body !== undefined) { expect(calls[index]!.options.body,).toEqual(body,); }
}

/** Stub a refused response whose body must never reach the UI. */
function refused(status: number,): void {
  setFetch(
    <T,>() =>
      Promise.resolve({
        ok: false,
        error: new Error("body: secret",),
        status,
        headers: new Headers(),
      },) as Promise<FetchResult<T>>,
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("admin-status-api", () => {
  it("loads admin stats with the bearer token", async () => {
    const data = { users: 2, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, };
    stub(data,);
    expect(await loadAdminStats("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/stats",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("loads health from the unversioned route", async () => {
    const data = { status: "ok", uptime: 42, providers: [], };
    stub(data,);
    expect(await loadHealth("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/health",);
    expect(calls[0]!.url,).not.toContain("/api/v1",);
  });

  it("loads a bounded watchdog events tail", async () => {
    const data = { state: "idle", events: [{ at_ms: 1, decision_kind: "escalate", },], };
    stub(data,);
    expect(await loadWatchdogEvents("tok", 3,),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/watchdog/events?limit=3",);
  });

  it("loads cron jobs", async () => {
    const data = [{ name: "cleanup", schedule: "* * * * *", enabled: true, runCount: 2, },];
    stub(data,);
    expect(await loadCronJobs("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/cron/jobs",);
  });

  it("loads aggregate-only auxiliary telemetry", async () => {
    const data = { total: 1, aggregates: [], };
    stub(data,);
    expect(await loadTelemetryAux("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/telemetry/aux?aggregate_only=true",);
  });

  it("loads the pending moderation flag queue", async () => {
    const data = {
      flags: [{
        id: "f1",
        contentType: "message",
        flagReason: "explicit content",
        status: "pending",
        resolution: null,
        resolvedBy: null,
        resolvedAt: null,
        reporterHash: "deadbeef",
        createdAt: "2026-12-31",
      },],
      total: 1,
    };

    stub(data,);
    expect(await loadModerationFlags("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/nsfw/moderation/flags?limit=5",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("maps a refused moderation queue read to the admin-only line", async () => {
    refused(403,);
    expect(await loadModerationFlags("user-tok",),).toEqual({
      ok: false,
      error: ADMIN_ONLY,
      status: 403,
    },);
  });

  it("maps a 403 to the single admin-only line without the response body", async () => {
    refused(403,);
    expect(await loadAdminStats("user-tok",),).toEqual({ ok: false, error: ADMIN_ONLY, status: 403, },);
  });

  it("runs a named cron job through POST with the bearer token", async () => {
    const data = { name: "a.job", result: null, };
    stub(data,);
    expect(await runCronJob("tok", "a.job",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/cron/jobs/a.job/run",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("maps a refused cron run to the admin-only line", async () => {
    refused(403,);
    expect(await runCronJob("user-tok", "cleanup",),).toEqual({ ok: false, error: ADMIN_ONLY, status: 403, },);
  });

  it("loads and patches users, and treats a 204 delete as ok", async () => {
    stub([{ id: "u1", username: "alice", role: "viewer", },],);
    await loadAdminUsers("tok", "a b",);
    expectCall(0, "/api/v1/admin/users?q=a%20b", "GET",);
    await loadAdminUser("tok", "u1",);
    expectCall(1, "/api/v1/admin/users/u1", "GET",);
    await updateAdminUserRole("tok", "u1", "editor",);
    expectCall(2, "/api/v1/admin/users/u1/role", "PATCH", { role: "editor", },);
    stubStatus(undefined, 204,);
    expect(await deleteAdminUser("tok", "u1",),).toEqual({ ok: true, data: undefined, },);
    expectCall(3, "/api/v1/admin/users/u1", "DELETE",);
  });

  it("loads worlds and chats, patches pin, batches and deletes", async () => {
    stub([{ id: "w1", },],);
    await loadAdminWorlds("tok",);
    expectCall(0, "/api/v1/admin/worlds", "GET",);
    await loadAdminWorld("tok", "w 1",);
    expectCall(1, "/api/v1/admin/worlds/w%201", "GET",);
    await batchDeleteAdminWorlds("tok", ["w1", "w2",],);
    expectCall(2, "/api/v1/admin/worlds/batch/delete", "POST", { ids: ["w1", "w2",], },);
    stubStatus(undefined, 204,);
    expect(await deleteAdminWorld("tok", "w1",),).toEqual({ ok: true, data: undefined, },);
    expectCall(3, "/api/v1/admin/worlds/w1", "DELETE",);
    calls.length = 0;
    stub([{ id: "c1", },],);
    await loadAdminChats("tok",);
    expectCall(0, "/api/v1/admin/chats", "GET",);
    await loadAdminChat("tok", "c1",);
    expectCall(1, "/api/v1/admin/chats/c1", "GET",);
    await updateAdminChat("tok", "c1", { status: "active", },);
    expectCall(2, "/api/v1/admin/chats/c1", "PATCH", { status: "active", },);
    await pinAdminChat("tok", "c1", true,);
    expectCall(3, "/api/v1/admin/chats/c1", "PATCH", { is_pinned: "pinned", },);
    stubStatus(undefined, 204,);
    expect(await deleteAdminChat("tok", "c1",),).toEqual({ ok: true, data: undefined, },);
    expectCall(4, "/api/v1/admin/chats/c1", "DELETE",);
  });

  it("loads audit rows and sends the sweep preview as dryRun only", async () => {
    stub([{ id: 1, event: "login", module: "auth", },],);
    await loadAdminAudit("tok",);
    expectCall(0, "/api/v1/admin/audit", "GET",);
    await loadAdminAuditEntry("tok", "1",);
    expectCall(1, "/api/v1/admin/audit/1", "GET",);
    await previewOwnerSweep("tok", "old-instance",);
    expectCall(2, "/api/v1/admin/instances/sweep-owner", "POST", { ownerSlug: "old-instance", dryRun: true, },);
  });

  it("loads integrity and posts recover, lists and creates backups", async () => {
    stub({ status: "ok", },);
    await loadIntegrityStatus("tok",);
    expectCall(0, "/api/v1/admin/integrity/status", "GET",);
    await recoverIntegrity("tok",);
    expectCall(1, "/api/v1/admin/integrity/recover", "POST",);
    await loadDbBackups("tok",);
    expectCall(2, "/api/v1/admin/db/backup", "GET",);
    await createDbBackup("tok",);
    expectCall(3, "/api/v1/admin/db/backup", "POST",);
  });

  it("returns the raw integration token once on create and revokes by id", async () => {
    const created = { id: "t1", name: "ci", scopes: "read", token: "raw-token-once", };
    stub(created,);
    expect(await createIntegrationToken("tok", { name: "ci", scopes: "read", },),).toEqual({
      ok: true,
      data: created,
    },);

    expectCall(0, "/api/v1/admin/integration-tokens", "POST", { name: "ci", scopes: "read", },);
    await loadIntegrationTokens("tok",);
    expectCall(1, "/api/v1/admin/integration-tokens", "GET",);
    stubStatus(undefined, 204,);
    expect(await revokeIntegrationToken("tok", "t1",),).toEqual({ ok: true, data: undefined, },);
    expectCall(2, "/api/v1/admin/integration-tokens/t1", "DELETE",);
    expect(await revokeAgentToken("tok", "a1",),).toEqual({ ok: true, data: undefined, },);
    expectCall(3, "/api/v1/admin/agent-tokens/a1", "DELETE",);
  });

  it("lists, creates and revokes worktree grants", async () => {
    stub([{ userId: "u1", worktreeRef: "wt-a", },],);
    await loadUserWorktreeGrants("tok", "u1",);
    expectCall(0, "/api/v1/admin/user-worktree-grants/u1", "GET",);
    await createUserWorktreeGrant("tok", { userId: "u1", worktreeRef: "wt-a", },);
    expectCall(1, "/api/v1/admin/user-worktree-grants", "POST", { userId: "u1", worktreeRef: "wt-a", },);
    stubStatus(undefined, 204,);
    expect(await revokeUserWorktreeGrant("tok", "u1", "wt-a",),).toEqual({ ok: true, data: undefined, },);
    expectCall(2, "/api/v1/admin/user-worktree-grants/u1/wt-a", "DELETE",);
  });

  it("maps a 403 on a write helper to the admin-only line without the body", async () => {
    refused(403,);
    expect(await updateAdminUserRole("user-tok", "u1", "admin",),).toEqual({
      ok: false,
      error: ADMIN_ONLY,
      status: 403,
    },);
  });
});
