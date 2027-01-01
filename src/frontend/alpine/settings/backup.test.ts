// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the settings backup Alpine mixin (src/frontend/alpine/settings/backup.ts).
 *
 * Same harness as general.test.ts: the mixin talks through the ambient
 * `apiFetch` global (stubbed per test) and the ambient `confirm` +
 * `localStorage` globals (stubbed per test).
 */
import "../i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import {
  backup,
  type BackupLocalRecord,
  type BackupServerState,
  classifyBackupStatus,
  reconcileBackups,
} from "./backup";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;

interface Call {
  url: string;
  opts?: RequestInit;
}

interface Host {
  backupEnabled: boolean;
  backupTypes: Record<string, boolean>;
  backupReport: { backupId: string; resourceId: string; status: string }[];
  backupNotice: string;
  persistSettings(payload: Record<string, unknown>,): Promise<void>;
  loadBackupPrefs(): Promise<void>;
  toggleBackup(enabled: boolean,): Promise<void>;
  toggleBackupType(type: string,): Promise<void>;
  saveBackupPrefs(): Promise<void>;
  refreshBackupDashboard(
    locals: { resourceId: string; resourceType: string; contentHash: string; version: number }[],
  ): Promise<void>;
  recoverBackup(backupId: string,): Promise<void>;
}

const globals = globalThis as unknown as Record<string, unknown>;
const originalApiFetch = globals.apiFetch;
const originalConfirm = (globals as { confirm?: unknown }).confirm;
const originalLocalStorage = globals.localStorage;

let calls: Call[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let persisted: Record<string, unknown>[] = [];
let store: Record<string, string> = {};
let confirmResult = true;

function freshHost(): Host {
  const host = {
    backupEnabled: false,
    backupTypes: { chat: false, asset: false, world: false, lore: false, },
    backupReport: [],
    backupNotice: "",
    persistSettings: async (payload: Record<string, unknown>,) => {
      persisted.push(payload,);
    },
    loadBackupPrefs: async () => {},
    toggleBackup: async () => {},
    toggleBackupType: async () => {},
    saveBackupPrefs: async () => {},
    refreshBackupDashboard: async () => {},
    recoverBackup: async () => {},
  } as unknown as Host;

  Object.assign(host, backup(),);
  return host;
}

beforeEach(() => {
  calls = [];
  persisted = [];
  store = {};
  confirmResult = true;
  handler = async () => Response.json({},);
  globals.apiFetch = (url: string, opts?: RequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  globals.localStorage = {
    getItem: (k: string,) => store[k] ?? null,
    setItem: (k: string, v: string,) => {
      store[k] = v;
    },
    removeItem: (k: string,) => {
      delete store[k];
    },
  };

  (globals as { confirm?: unknown }).confirm = () => confirmResult;
},);

afterEach(() => {
  globals.apiFetch = originalApiFetch;
  (globals as { confirm?: unknown }).confirm = originalConfirm;
  globals.localStorage = originalLocalStorage;
},);

describe("classifyBackupStatus", () => {
  test("missing server side is orphaned", () => {
    expect(classifyBackupStatus({ contentHash: "a", version: 1, }, {},),).toBe("orphaned",);
  });

  test("older local version is stale", () => {
    expect(classifyBackupStatus({ contentHash: "a", version: 1, }, { serverHash: "a", serverVersion: 2, },),).toBe(
      "stale",
    );
  });

  test("hash mismatch is drifted", () => {
    expect(classifyBackupStatus({ contentHash: "a", version: 2, }, { serverHash: "b", serverVersion: 2, },),).toBe(
      "drifted",
    );
  });

  test("matching hash and version is consistent", () => {
    expect(classifyBackupStatus({ contentHash: "a", version: 2, }, { serverHash: "a", serverVersion: 2, },),).toBe(
      "consistent",
    );
  });
});

describe("reconcileBackups", () => {
  const local: BackupLocalRecord = { resourceId: "chat:x", resourceType: "chat", contentHash: "a", version: 1, };

  function serverCopy({ backupId, serverHash, serverVersion = 1, }: {
    backupId: string;
    serverHash: string;
    serverVersion?: number;
  },): Record<string, BackupServerState> {
    return { [backupId]: { resourceId: "chat:x", serverHash, serverVersion, }, };
  }

  test("no server copy of the resource is orphaned", () => {
    const report = reconcileBackups([local,], {
      "srv-1": { resourceId: "chat:y", serverHash: "a", serverVersion: 1, },
    },);

    expect(report.length,).toBe(1,);
    expect(report[0]?.status,).toBe("orphaned",);
    expect(report[0]?.action,).toBe("no server copy (local only)",);
    expect(report[0]?.backupId,).toBe("chat:x",);
  });

  test("a local record without a server backup id correlates through resourceId", () => {
    const report = reconcileBackups([local,], serverCopy({ backupId: "srv-1", serverHash: "a", },),);
    expect(report[0]?.status,).toBe("consistent",);
    expect(report[0]?.backupId,).toBe("srv-1",);
  });

  test("a named server backup id matches by key", () => {
    const report = reconcileBackups(
      [{ ...local, backupId: "srv-1", contentHash: "z", },],
      serverCopy({ backupId: "srv-1", serverHash: "a", },),
    );

    expect(report[0]?.status,).toBe("drifted",);
    expect(report[0]?.backupId,).toBe("srv-1",);
  });

  test("among several server copies the matching hash wins, else the newest", () => {
    const both = {
      ...serverCopy({ backupId: "srv-1", serverHash: "b", },),
      ...serverCopy({ backupId: "srv-2", serverHash: "c", serverVersion: 2, },),
    };

    expect(reconcileBackups([local,], both,)[0]?.status,).toBe("stale",);
    expect(reconcileBackups([{ ...local, contentHash: "b", },], both,)[0]?.backupId,).toBe("srv-1",);
  });

  test("a named server backup id the server no longer lists falls back to the resource", () => {
    const report = reconcileBackups(
      [{ ...local, backupId: "gone", },],
      serverCopy({ backupId: "srv-1", serverHash: "a", },),
    );

    expect(report[0]?.status,).toBe("consistent",);
    expect(report[0]?.backupId,).toBe("srv-1",);
  });
});

describe("settings backup mixin", () => {
  test("toggle flips and persists via the settings merge", async () => {
    const host = freshHost();
    await host.toggleBackup(true,);
    expect(host.backupEnabled,).toBe(true,);
    expect(persisted[0]?.["backupEnabled"],).toBe(true,);
  });

  test("type selector flips one type and persists", async () => {
    const host = freshHost();
    await host.toggleBackupType("world",);
    expect(host.backupTypes["world"],).toBe(true,);
    expect(host.backupTypes["chat"],).toBe(false,);
    expect(persisted.length,).toBe(1,);
  });

  test("dashboard GETs the server hashes and reconciles per-item statuses", async () => {
    handler = async (url: string,) => {
      if (url === "/api/v1/settings/backups/hashes") {
        return Response.json({
          hashes: {
            "srv-1": { id: "srv-1", resourceType: "chat", resourceId: "chat:x", serverHash: "b", serverVersion: 1, },
          },
        },);
      }

      return Response.json({},);
    };

    const host = freshHost();
    await host.refreshBackupDashboard([{
      resourceId: "chat:x",
      resourceType: "chat",
      contentHash: "a",
      version: 1,
    },],);

    expect(calls[0]?.url,).toBe("/api/v1/settings/backups/hashes",);
    expect(calls[0]?.opts?.method,).toBeUndefined();
    expect(calls[0]?.opts?.headers,).toEqual({ Accept: "application/json", },);
    expect(host.backupReport.length,).toBe(1,);
    expect(host.backupReport[0]?.status,).toBe("drifted",);
    expect(host.backupNotice,).toBe("backupDrift",);
  });

  test("non-ok dashboard response fails safe (report untouched)", async () => {
    handler = async () => new Response("err", { status: 500, },);
    const host = freshHost();
    await host.refreshBackupDashboard([{
      resourceId: "chat:x",
      resourceType: "chat",
      contentHash: "a",
      version: 1,
    },],);

    expect(host.backupReport,).toEqual([],);
    expect(host.backupNotice,).toBe("",);
  });

  test("a missing backup route (404) clears the report and surfaces unavailability", async () => {
    handler = async () => new Response("not found", { status: 404, },);
    const host = freshHost();
    host.backupReport = [{
      backupId: "stale",
      resourceId: "chat:x",
      status: "consistent",
    },] as Host["backupReport"];

    await host.refreshBackupDashboard([{
      resourceId: "chat:x",
      resourceType: "chat",
      contentHash: "a",
      version: 1,
    },],);

    expect(host.backupReport,).toEqual([],);
    expect(host.backupNotice,).toBe("backupUnavailable",);
  });

  test("a refused hashes call leaves the report untouched", async () => {
    handler = async () => {
      throw Object.assign(new Error("Forbidden",), { status: 403, },);
    };

    const host = freshHost();
    await host.refreshBackupDashboard([{
      resourceId: "chat:x",
      resourceType: "chat",
      contentHash: "a",
      version: 1,
    },],);

    expect(host.backupReport,).toEqual([],);
    expect(host.backupNotice,).toBe("",);
  });

  test("recovery refuses without explicit confirm", async () => {
    confirmResult = false;
    const host = freshHost();
    await host.recoverBackup("b1",);
    expect(host.backupNotice,).toBe("backupConfirmRequired",);
    expect(calls.length,).toBe(0,);
  });

  test("confirmed recovery POSTs the confirm body to the restore endpoint", async () => {
    handler = async () => Response.json({ ok: true, restored: true, reason: "restored chat:x v1", },);
    const host = freshHost();
    await host.recoverBackup("b1",);
    expect(calls.length,).toBe(1,);
    expect(calls[0]?.url,).toBe("/api/v1/settings/backups/b1/restore",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(calls[0]?.opts?.headers,).toEqual({
      "Content-Type": "application/json",
      Accept: "application/json",
    },);

    expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ confirm: true, },);
    expect(host.backupNotice,).toBe("backupRestored",);
  });

  test("a 2xx body that does not say restored:true is not reported as a restore", async () => {
    handler = async () => Response.json({ ok: true, reason: "restored chat:x v1", },);
    const host = freshHost();
    await host.recoverBackup("b1",);
    expect(host.backupNotice,).toBe("backupRecoverFailed",);
  });

  test("failed restore reports backupRecoverFailed", async () => {
    handler = async () => new Response("tampered", { status: 409, },);
    const host = freshHost();
    await host.recoverBackup("b1",);
    expect(host.backupNotice,).toBe("backupRecoverFailed",);
  });

  test("restore network error reports backupRecoverFailed", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const host = freshHost();
    await host.recoverBackup("b1",);
    expect(host.backupNotice,).toBe("backupRecoverFailed",);
  });

  test("the server's refusals surface as backupRecoverFailed", async () => {
    async function refusedNotice(status: number,): Promise<string> {
      handler = async () => {
        throw Object.assign(new Error(`refused ${status}`,), { status, },);
      };

      const host = freshHost();
      await host.recoverBackup("b1",);
      return host.backupNotice;
    }

    expect(await refusedNotice(400,),).toBe("backupRecoverFailed",);
    expect(await refusedNotice(403,),).toBe("backupRecoverFailed",);
    expect(await refusedNotice(404,),).toBe("backupRecoverFailed",);
  });

  test("recovery targets the server backup id the dashboard correlated", async () => {
    handler = async (url: string,) => {
      if (url === "/api/v1/settings/backups/hashes") {
        return Response.json({
          hashes: {
            "srv-1": { id: "srv-1", resourceType: "chat", resourceId: "chat:x", serverHash: "a", serverVersion: 1, },
          },
        },);
      }

      return Response.json({ ok: true, restored: true, reason: "restored chat:x v1", },);
    };

    const host = freshHost();
    await host.refreshBackupDashboard([{
      resourceId: "chat:x",
      resourceType: "chat",
      contentHash: "a",
      version: 1,
    },],);

    expect(host.backupReport[0]?.backupId,).toBe("srv-1",);

    await host.recoverBackup(host.backupReport[0]?.backupId ?? "",);
    expect(calls[1]?.url,).toBe("/api/v1/settings/backups/srv-1/restore",);
    expect(host.backupNotice,).toBe("backupRestored",);
  });

  test("loadBackupPrefs merges server settings over defaults", async () => {
    handler = async (url: string,) => {
      if (url === "/api/v1/settings") {
        return Response.json({ backupEnabled: true, backupTypes: { chat: true, }, },);
      }

      return Response.json({},);
    };

    const host = freshHost();
    await host.loadBackupPrefs();
    expect(host.backupEnabled,).toBe(true,);
    expect(host.backupTypes["chat"],).toBe(true,);
    expect(host.backupTypes["world"],).toBe(false,);
  });

  test("loadBackupPrefs falls back to the localStorage mirror", async () => {
    handler = async () => new Response("offline", { status: 500, },);
    store["backup-prefs"] = JSON.stringify({ enabled: true, types: { lore: true, }, },);
    const host = freshHost();
    await host.loadBackupPrefs();
    expect(host.backupEnabled,).toBe(true,);
    expect(host.backupTypes["lore"],).toBe(true,);
  });

  test("loadBackupPrefs ignores malformed mirror json", async () => {
    store["backup-prefs"] = "{not json";
    const host = freshHost();
    await host.loadBackupPrefs();
    expect(host.backupEnabled,).toBe(false,);
  });

  test("saveBackupPrefs survives a throwing localStorage mirror", async () => {
    globals.localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota",);
      },
      removeItem: () => {},
    };

    const host = freshHost();
    await host.saveBackupPrefs();
    expect(persisted[0]?.["backupEnabled"],).toBe(false,);
  });
});
