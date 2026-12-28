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
  handler = async () => Response.json({ error: "nope", }, { status: 500, },);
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
