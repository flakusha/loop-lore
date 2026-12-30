// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminInferenceResource,
  type AdminResourcesState,
  type AdminStorageResource,
  createAdminResources,
} from "./admin-resources";
import { t, } from "./i18n";

const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (...args: unknown[]) => void;
  confirm?: (message?: string,) => boolean;
};

const originalFetch = g.apiFetch;
const originalToast = g.showToast;
const originalConfirm = g.confirm;

const INFERENCE: AdminInferenceResource = {
  id: "inf-1",
  ownerId: "admin-1",
  kind: "llm",
  provider: "openai",
  endpoint: "https://llm.example/v1",
  quota: { requestsPerMinute: 60, },
  status: "active",
};

const STORAGE: AdminStorageResource = {
  id: "sto-1",
  ownerId: "admin-1",
  kind: "s3",
  endpoint: "https://s3.example/bucket",
  storageQuotaBytes: 0,
  status: "active",
};

let calls: { url: string; opts?: RequestInit }[] = [];
let confirms: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminResourcesState;

/** JSON response helper. */
function json(data: unknown, status = 200,): Response {
  return Response.json(data, { status, },);
}

/** Empty list responses for the two GET paths. */
function listsHandler(extra?: ApiFetchMock,): ApiFetchMock {
  return async (url, opts,) => {
    if (extra) { return await extra(url, opts,); }
    if (url === "/api/v1/admin/resources/inference") { return json({ resources: [INFERENCE,], },); }
    if (url === "/api/v1/admin/resources/storage") { return json({ resources: [STORAGE,], },); }
    return json({},);
  };
}

beforeEach(() => {
  calls = [];
  confirms = [];
  handler = listsHandler();
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = () => {};
  g.confirm = (message?: string,) => {
    confirms.push(message ?? "",);
    return true;
  };

  state = createAdminResources();
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
  g.confirm = originalConfirm;
},);

test("load lists inference and storage resources and clears the loading flag", async () => {
  await state.load();

  expect(state.inferenceResources,).toEqual([INFERENCE,],);
  expect(state.storageResources,).toEqual([STORAGE,],);
  expect(state.loading,).toBe(false,);
  expect(state.error,).toBe("",);
  expect(calls.map((c,) => c.url).sort(),).toEqual([
    "/api/v1/admin/resources/inference",
    "/api/v1/admin/resources/storage",
  ],);
});

test("load surfaces the server error message from a thrown non-2xx", async () => {
  handler = async () => {
    throw Object.assign(new Error("Forbidden",), { status: 403, body: { error: "Admin access required", }, },);
  };

  await state.load();

  expect(state.error,).toBe("Admin access required",);
  expect(state.inferenceResources,).toEqual([],);
  expect(state.loading,).toBe(false,);
});

test("load falls back to the localized message when the thrown error carries no body", async () => {
  handler = async () => {
    throw Object.assign(new Error("Forbidden",), { status: 403, },);
  };

  await state.load();

  expect(state.error,).toBe(t("admin.resources.loadFailed",),);
});

test("addInference POSTs the full payload, clears the secret, reloads and reports success", async () => {
  state.inferenceForm = {
    kind: "comfyui",
    provider: " local ",
    endpoint: " http://127.0.0.1:8188 ",
    secret: "s3cret",
    requestsPerMinute: "30",
    tokensPerMinute: "1000",
  };

  handler = listsHandler(async (url, opts,) => {
    if (url === "/api/v1/admin/resources/inference" && opts?.method === "POST") {
      return json({ resource: INFERENCE, }, 201,);
    }

    if (url === "/api/v1/admin/resources/inference") { return json({ resources: [INFERENCE,], },); }
    return json({ resources: [STORAGE,], },);
  },);

  await state.addInference();

  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(post?.url,).toBe("/api/v1/admin/resources/inference",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({
    kind: "comfyui",
    provider: "local",
    endpoint: "http://127.0.0.1:8188",
    secret: "s3cret",
    quota: { requestsPerMinute: 30, tokensPerMinute: 1000, },
  },);

  expect(state.inferenceForm.secret,).toBe("",);
  expect(state.inferenceResources,).toEqual([INFERENCE,],);
  expect(state.message,).toBe(t("admin.resources.addInferenceDone",),);
  expect(state.working,).toBe(false,);
});

test("addInference omits quota when both quota inputs are blank", async () => {
  state.inferenceForm.provider = "openai";
  state.inferenceForm.endpoint = "https://llm.example/v1";
  state.inferenceForm.secret = "s3cret";
  handler = listsHandler(async (url, opts,) => {
    if (opts?.method === "POST") { return json({ resource: INFERENCE, }, 201,); }
    if (url === "/api/v1/admin/resources/inference") { return json({ resources: [], },); }
    return json({ resources: [], },);
  },);

  await state.addInference();

  const post = calls.find((c,) => c.opts?.method === "POST");
  const body = JSON.parse(String(post?.opts?.body,),) as Record<string, unknown>;
  expect(body.quota,).toBeUndefined();
  expect(body.kind,).toBe("llm",);
});

test("addStorage POSTs the payload with the optional quota and no secret retained", async () => {
  state.storageForm = {
    kind: "webdav",
    endpoint: " https://dav.example/root ",
    secret: "dav-secret",
    storageQuotaBytes: "2048",
  };

  handler = listsHandler(async (url, opts,) => {
    if (url === "/api/v1/admin/resources/storage" && opts?.method === "POST") {
      return json({ resource: STORAGE, }, 201,);
    }

    if (url === "/api/v1/admin/resources/backups") { return json({ resources: [], },); }
    return json({ resources: [], },);
  },);

  await state.addStorage();

  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(post?.url,).toBe("/api/v1/admin/resources/storage",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({
    kind: "webdav",
    endpoint: "https://dav.example/root",
    secret: "dav-secret",
    storageQuotaBytes: 2048,
  },);

  expect(state.storageForm.secret,).toBe("",);
  expect(state.message,).toBe(t("admin.resources.addStorageDone",),);
  expect(state.working,).toBe(false,);
});

test("add failures surface the server reason and clear the working flag", async () => {
  state.inferenceForm.provider = "";
  state.inferenceForm.endpoint = "";
  state.inferenceForm.secret = "";
  handler = async () => {
    throw Object.assign(new Error("Bad Request",), {
      status: 400,
      body: { error: "provider, endpoint, and secret are required", },
    },);
  };

  await state.addInference();

  expect(state.error,).toBe("provider, endpoint, and secret are required",);
  expect(state.message,).toBe("",);
  expect(state.working,).toBe(false,);
});

test("revoke asks for confirmation and skips the request when cancelled", async () => {
  g.confirm = (message?: string,) => {
    confirms.push(message ?? "",);
    return false;
  };

  await state.revokeInference(INFERENCE.id,);

  expect(confirms,).toEqual([t("admin.resources.revokeConfirm", { id: INFERENCE.id, },),],);
  expect(calls,).toHaveLength(0,);
  expect(state.message,).toBe("",);
});

test("confirmed revoke DELETEs the resource, clears its probe and refreshes lists", async () => {
  state.inferenceProbes[INFERENCE.id] = { ok: true, status: "active", reason: "", fallback: "", };
  handler = listsHandler(async (url, opts,) => {
    if (url === "/api/v1/admin/resources/inference/inf-1" && opts?.method === "DELETE") {
      return json({ revoked: "inf-1", },);
    }

    if (url === "/api/v1/admin/resources/inference") { return json({ resources: [], },); }
    return json({ resources: [STORAGE,], },);
  },);

  await state.revokeInference(INFERENCE.id,);

  expect(calls[0]?.url,).toBe("/api/v1/admin/resources/inference/inf-1",);
  expect(calls[0]?.opts?.method,).toBe("DELETE",);
  expect(state.inferenceProbes[INFERENCE.id],).toBeUndefined();
  expect(state.inferenceResources,).toEqual([],);
  expect(state.message,).toBe(t("admin.resources.revoked", { id: INFERENCE.id, },),);
});

test("confirmed storage revoke hits the storage DELETE route and refreshes", async () => {
  handler = listsHandler(async (url, opts,) => {
    if (url === "/api/v1/admin/resources/storage/sto-1" && opts?.method === "DELETE") {
      return json({ revoked: "sto-1", },);
    }

    if (url === "/api/v1/admin/resources/storage") { return json({ resources: [], },); }
    return json({ resources: [], },);
  },);

  await state.revokeStorage(STORAGE.id,);

  expect(calls[0]?.url,).toBe("/api/v1/admin/resources/storage/sto-1",);
  expect(calls[0]?.opts?.method,).toBe("DELETE",);
  expect(state.storageResources,).toEqual([],);
});

test("revoke failures surface the server reason", async () => {
  handler = async () => {
    throw Object.assign(new Error("Not Found",), {
      status: 404,
      body: { error: 'Resource "inf-1" not found', },
    },);
  };

  await state.revokeInference(INFERENCE.id,);

  expect(state.error,).toBe('Resource "inf-1" not found',);
  expect(state.working,).toBe(false,);
});

test("probeInference stores an available row result from ok:true", async () => {
  handler = async (url, opts,) => {
    if (url === "/api/v1/admin/resources/inference/inf-1/test" && opts?.method === "POST") {
      return json({ ok: true, resource: INFERENCE, },);
    }

    return json({},);
  };

  await state.probeInference(INFERENCE.id,);

  expect(state.probeFor("inference", INFERENCE.id,),).toEqual({
    ok: true,
    status: "active",
    reason: "",
    fallback: "",
  },);

  expect(state.error,).toBe("",);
  expect(state.working,).toBe(false,);
});

test("probeStorage stores reason and fallback from ok:false", async () => {
  handler = async (url, opts,) => {
    if (url === "/api/v1/admin/resources/storage/sto-1/test" && opts?.method === "POST") {
      return json({
        ok: false,
        reason: "quota",
        fallback: "using local backup fallback.",
      },);
    }

    return json({},);
  };

  await state.probeStorage(STORAGE.id,);

  expect(state.probeFor("storage", STORAGE.id,),).toEqual({
    ok: false,
    status: "",
    reason: "quota",
    fallback: "using local backup fallback.",
  },);

  expect(state.probeFor("inference", STORAGE.id,),).toBeNull();
});

test("writeBackup POSTs the payload and keeps only the summary (never the echoed payload)", async () => {
  const payload = '{"secretContent":"do-not-retain"}';
  state.backupForm = { resourceType: " world ", payload, storageQuotaBytes: "4096", };
  handler = async (url, opts,) => {
    if (url === "/api/v1/admin/resources/backups" && opts?.method === "POST") {
      return json({
        backup: {
          id: "bk-1",
          resourceType: "world",
          ownerId: "admin-1",
          contentHash: "sha256:abc",
          serverHash: "sha256:abc",
          payload,
          version: 1,
          storageQuotaBytes: 4096,
        },
      }, 201,);
    }

    return json({},);
  };

  await state.writeBackup();

  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({
    resourceType: "world",
    payload,
    storageQuotaBytes: 4096,
  },);

  expect(state.backupResult,).toEqual({
    id: "bk-1",
    resourceType: "world",
    ownerId: "admin-1",
    contentHash: "sha256:abc",
    serverHash: "sha256:abc",
    version: 1,
    storageQuotaBytes: 4096,
    ok: null,
  },);

  expect(JSON.stringify(state.backupResult,),).not.toContain("do-not-retain",);
  expect(state.message,).toBe(t("admin.resources.backupWritten",),);
});

test("verifyBackup posts the verify route with no body and records ok:true", async () => {
  state.verifyId = " bk-1 ";
  handler = async (url, opts,) => {
    if (url === "/api/v1/admin/resources/backups/bk-1/verify" && opts?.method === "POST") {
      expect(opts.body,).toBeUndefined();
      return json({
        ok: true,
        backup: {
          id: "bk-1",
          resourceType: "world",
          ownerId: "admin-1",
          contentHash: "sha256:abc",
          serverHash: null,
          payload: "ignored",
          version: 1,
          storageQuotaBytes: 0,
        },
      },);
    }

    return json({},);
  };

  await state.verifyBackup();

  expect(state.backupResult?.ok,).toBe(true,);
  expect(state.backupResult?.id,).toBe("bk-1",);
  expect(state.backupResult?.serverHash,).toBeNull();
  expect(state.message,).toBe(t("admin.resources.verifyDone",),);
  expect(state.working,).toBe(false,);
});

test("verifyBackup surfaces a 409 hash mismatch with the server message", async () => {
  state.verifyId = "bk-1";
  handler = async () => {
    throw Object.assign(new Error("Conflict",), {
      status: 409,
      body: { error: 'Backup "bk-1" failed integrity check: content hash mismatch', },
    },);
  };

  await state.verifyBackup();

  expect(state.error,).toBe('Backup "bk-1" failed integrity check: content hash mismatch',);
  expect(state.backupResult,).toBeNull();
  expect(state.working,).toBe(false,);
});

test("verifyBackup surfaces a 404 as a clear not-found message", async () => {
  state.verifyId = "missing-bk";
  handler = async () => {
    throw Object.assign(new Error("Not Found",), { status: 404, },);
  };

  await state.verifyBackup();

  expect(state.error,).toBe(t("admin.resources.verifyNotFound", { id: "missing-bk", },),);
  expect(state.working,).toBe(false,);
});
