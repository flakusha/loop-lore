// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminAudit, } from "./admin-audit";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

const ENTRY = {
  id: "a-1",
  level: 30,
  message: "signed in",
  module: "auth",
  event_type: "login",
  entity_type: null,
  entity_id: null,
  user_id: "u-1",
  session_id: null,
  request_id: null,
  meta: null,
  action: null,
  timestamp: null,
  time: null,
  created_at: "2026-01-01T00:00:00Z",
};

const LIST_BODY = { data: [ENTRY,], total: 12, page: 1, pageSize: 50, };

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function freshHost() {
  const host = {
    ...adminAudit,
    pageSize: 50,
  };

  return host;
}

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadAudit stores rows and encodes filters", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const host = freshHost();
  host.auditPage = 2;
  host.auditEventType = "login";
  host.auditEntityType = "user";
  host.auditSearch = "a b";
  host.auditUserId = "u-1";

  await host.loadAudit();

  expect(calls[0]?.url,).toBe(
    "/api/v1/admin/audit?page=2&pageSize=50&event_type=login&entity_type=user&q=a%20b&user_id=u-1",
  );

  expect(host.auditEntries.length,).toBe(1,);
  expect(host.auditEntries[0]?.id,).toBe("a-1",);
  expect(host.auditTotal,).toBe(12,);
  expect(host.loadingAudit,).toBe(false,);
  expect(host.auditError,).toBe("",);

  host.clearAuditFilters();
  expect(host.auditUserId,).toBe("",);
  expect(calls[1]?.url,).toBe("/api/v1/admin/audit?page=1&pageSize=50",);
});

test("loadAudit sets auditError on non-ok and network failure, and clears it on retry", async () => {
  handler = async () => {
    throw Object.assign(new Error("Server error",), { status: 500, body: {}, },);
  };

  const host = freshHost();

  await host.loadAudit();
  expect(host.auditError,).toBe("Failed to load",);
  expect(host.loadingAudit,).toBe(false,);

  handler = async () => {
    throw new Error("offline",);
  };

  await host.loadAudit();
  expect(host.auditError,).toBe("Failed to load",);
  expect(host.loadingAudit,).toBe(false,);

  handler = async () => Response.json(LIST_BODY,);
  await host.loadAudit();
  expect(host.auditError,).toBe("",);
  expect(host.auditEntries.length,).toBe(1,);
});

test("loadAudit drops a stale response that resolves after a newer search", async () => {
  const gates: ((res: Response,) => void)[] = [];
  handler = () => {
    const { promise, resolve, } = Promise.withResolvers<Response>();
    gates.push(resolve,);
    return promise;
  };

  const host = freshHost();

  const first = host.loadAudit();
  host.auditSearch = "newer";
  const second = host.loadAudit();

  gates[1]?.(Response.json({ data: [{ ...ENTRY, id: "a-2", },], total: 2, page: 1, pageSize: 50, },),);
  await second;
  expect(host.auditEntries[0]?.id,).toBe("a-2",);
  expect(host.auditTotal,).toBe(2,);

  // The older request resolves last — its rows must be dropped.
  gates[0]?.(Response.json(LIST_BODY,),);
  await first;

  expect(host.auditEntries[0]?.id,).toBe("a-2",);
  expect(host.auditTotal,).toBe(2,);
  expect(host.loadingAudit,).toBe(false,);
});

test("loadAuditDetail fetches one row and clears it on close", async () => {
  handler = async () => Response.json(ENTRY,);
  const host = freshHost();

  await host.loadAuditDetail("a-1",);

  expect(calls[0]?.url,).toBe("/api/v1/admin/audit/a-1",);
  expect(host.auditDetail?.id,).toBe("a-1",);
  expect(host.loadingAuditDetail,).toBe(false,);
  expect(host.auditError,).toBe("",);

  host.closeAuditDetail();
  expect(host.auditDetail,).toBeNull();
  expect(host.auditDetailId,).toBe("",);
});

test("loadAuditDetail surfaces a server error and clears the detail", async () => {
  handler = async () => {
    throw Object.assign(new Error("Not found",), { status: 404, body: {}, },);
  };

  const host = freshHost();

  await host.loadAuditDetail("missing",);

  expect(host.auditDetail,).toBeNull();
  expect(host.auditError,).toBe("Failed to load",);
  expect(host.loadingAuditDetail,).toBe(false,);
});

test("exportAudit passes the active filters and triggers a blob download", async () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalDocument = (globalThis as Record<string, unknown>).document;
  const clicked: string[] = [];
  const revoked: string[] = [];
  let downloadName = "";
  URL.createObjectURL = ((_blob: Blob,) => "blob:audit") as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((url: string,) => {
    revoked.push(url,);
  }) as typeof URL.revokeObjectURL;

  (globalThis as Record<string, unknown>).document = {
    createElement: () => ({
      href: "",
      download: "",
      click(this: { href: string; download: string },) {
        clicked.push(this.href,);
        downloadName = this.download;
      },
      remove() {},
    }),
    body: { appendChild() {}, },
  };

  handler = async () => new Response(new Blob(["[]",],), { status: 200, },);
  const host = freshHost();
  host.auditEventType = "login";
  host.auditEntityType = "user";
  host.auditUserId = "u 1";

  try {
    await host.exportAudit("csv",);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    (globalThis as Record<string, unknown>).document = originalDocument;
  }

  expect(calls[0]?.url,).toBe(
    "/api/v1/admin/audit/export?format=csv&event_type=login&entity_type=user&user_id=u%201",
  );

  expect(clicked,).toEqual(["blob:audit",],);
  expect(downloadName,).toBe("audit-log.csv",);
  expect(revoked,).toEqual(["blob:audit",],);
  expect(host.exportingAudit,).toBe(false,);
});

test("exportAudit reports a failed export without downloading", async () => {
  handler = async () => {
    throw Object.assign(new Error("Forbidden",), { status: 403, body: {}, },);
  };

  const host = freshHost();

  await host.exportAudit("json",);

  expect(host.auditError,).toBe("Failed to load",);
  expect(host.exportingAudit,).toBe(false,);
});
