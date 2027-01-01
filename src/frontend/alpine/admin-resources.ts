// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 380
// Cohesive single Alpine panel state for the provisioned-resources admin tab.

/**
 * Admin provisioned-resources panel state.
 *
 * Talks to the shipped routes in src/routes/admin/resources.ts and
 * resources-storage.ts:
 *   GET/POST /api/v1/admin/resources/inference, DELETE /inference/:id, POST /inference/:id/test
 *   GET/POST /api/v1/admin/resources/storage, DELETE /storage/:id, POST /storage/:id/test
 *   POST /api/v1/admin/resources/backups, POST /api/v1/admin/resources/backups/:id/verify
 *
 * Secrets are write-only: form state clears on submit and responses never carry
 * credential material. Backup payloads are echoed by the API but never copied
 * into panel state.
 */
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

export type InferenceKind = "llm" | "sd" | "comfyui";
export type StorageKind = "s3" | "webdav";
export type ProbeTable = "inference" | "storage";

/** One provisioned inference endpoint (no credential material). */
export interface AdminInferenceResource {
  id: string;
  ownerId: string;
  kind: InferenceKind;
  provider: string;
  endpoint: string;
  quota: { requestsPerMinute: number; tokensPerMinute?: number };
  status: string;
}

/** One provisioned storage endpoint (no credential material). */
export interface AdminStorageResource {
  id: string;
  ownerId: string;
  kind: StorageKind;
  endpoint: string;
  storageQuotaBytes: number;
  status: string;
}

/** Probe result shown on one resource row. */
export interface ResourceProbeView {
  ok: boolean;
  status: string;
  reason: string;
  fallback: string;
}

/** Returned backup summary — never includes the echoed payload. */
export interface AdminBackupSummary {
  id: string;
  resourceType: string;
  ownerId: string;
  contentHash: string;
  serverHash: string | null;
  version: number;
  storageQuotaBytes: number;
  ok: boolean | null;
}

/** Add-inference form fields (numbers stay strings until submit). */
export interface InferenceForm {
  kind: InferenceKind;
  provider: string;
  endpoint: string;
  secret: string;
  requestsPerMinute: string;
  tokensPerMinute: string;
}

/** Add-storage form fields. */
export interface StorageForm {
  kind: StorageKind;
  endpoint: string;
  secret: string;
  storageQuotaBytes: string;
}

/** Backup write form fields. */
export interface BackupForm {
  resourceType: string;
  payload: string;
  storageQuotaBytes: string;
}

/** Alpine component state for the provisioned-resources panel. */
export interface AdminResourcesState {
  inferenceResources: AdminInferenceResource[];
  storageResources: AdminStorageResource[];
  inferenceProbes: Record<string, ResourceProbeView>;
  storageProbes: Record<string, ResourceProbeView>;
  inferenceForm: InferenceForm;
  storageForm: StorageForm;
  backupForm: BackupForm;
  verifyId: string;
  backupResult: AdminBackupSummary | null;
  loading: boolean;
  // ponytail: one mutation lock; split per-row if concurrent probes matter.
  working: boolean;
  error: string;
  message: string;
  /** Alpine lifecycle hook — loads both resource lists. */
  init(): Promise<void>;
  /** Refresh inference and storage lists. */
  load(): Promise<void>;
  /** Add an inference endpoint, then reload the lists. */
  addInference(): Promise<void>;
  /** Add a storage endpoint, then reload the lists. */
  addStorage(): Promise<void>;
  /** Revoke an inference endpoint after confirmation. */
  revokeInference(id: string,): Promise<void>;
  /** Revoke a storage endpoint after confirmation. */
  revokeStorage(id: string,): Promise<void>;
  /** Dry-run probe an inference endpoint. */
  probeInference(id: string,): Promise<void>;
  /** Dry-run probe a storage endpoint. */
  probeStorage(id: string,): Promise<void>;
  /** Write a hash-checked backup and show its summary (no payload). */
  writeBackup(): Promise<void>;
  /** Verify one backup by id and show its summary. */
  verifyBackup(): Promise<void>;
  /** Probe display state for one row, when probed. */
  probeFor(table: ProbeTable, id: string,): ResourceProbeView | null;
}

/**
 * Parse an optional non-negative integer form field.
 * @param text - raw input value
 * @returns parsed count, undefined when blank, or null when invalid
 */
function parseOptionalCount(text: string,): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") { return undefined; }
  const value = Number(trimmed,);
  return Number.isInteger(value,) && value >= 0 ? value : null;
}

/**
 * Extract backup fields from an API record without keeping the payload.
 * @param value - backup object from the response envelope
 * @param ok - verify outcome, or null for a write response
 * @returns {AdminBackupSummary}
 * @throws {Error} when the record is missing or malformed
 */
function parseBackup(value: unknown, ok: boolean | null,): AdminBackupSummary {
  if (typeof value !== "object" || value === null) { throw new Error("Malformed JSON response",); }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string") { throw new Error("Malformed JSON response",); }
  return {
    id: record.id,
    resourceType: typeof record.resourceType === "string" ? record.resourceType : "",
    ownerId: typeof record.ownerId === "string" ? record.ownerId : "",
    contentHash: typeof record.contentHash === "string" ? record.contentHash : "",
    serverHash: typeof record.serverHash === "string" ? record.serverHash : null,
    version: typeof record.version === "number" ? record.version : 0,
    storageQuotaBytes: typeof record.storageQuotaBytes === "number" ? record.storageQuotaBytes : 0,
    ok,
  };
}

/**
 * Map a probe body to its row display state.
 * @param raw - parsed probe response
 * @returns {ResourceProbeView}
 * @throws {Error} when the body is not an object
 */
function parseProbe(raw: unknown,): ResourceProbeView {
  if (typeof raw !== "object" || raw === null) { throw new Error("Malformed JSON response",); }
  const body = raw as { ok?: unknown; resource?: { status?: unknown }; reason?: unknown; fallback?: unknown };
  if (body.ok === true) {
    const status = typeof body.resource?.status === "string" ? body.resource.status : "";
    return { ok: true, status, reason: "", fallback: "", };
  }

  return {
    ok: false,
    status: "",
    reason: typeof body.reason === "string" ? body.reason : "unknown",
    fallback: typeof body.fallback === "string" ? body.fallback : "",
  };
}

/**
 * Classify backup verify failures so 404/409 read clearly.
 * @param error - the thrown request error
 * @param id - the verified backup id
 * @returns {string}
 */
function verifyErrorMessage(error: unknown, id: string,): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 404) { return t("admin.resources.verifyNotFound", { id, },); }
  if (status === 409) { return getThrownErrorMessage(error, t("admin.resources.verifyMismatch", { id, },),); }
  return getThrownErrorMessage(error, t("admin.resources.verifyFailed",),);
}

/**
 * GET one JSON endpoint and reject malformed bodies.
 * @param url - request path
 * @returns parsed JSON
 * @throws {Error} when the body is not valid JSON
 */
async function fetchJson(url: string,): Promise<unknown> {
  const raw = await safeResponseJson(await apiFetch(url, { headers: { Accept: "application/json", }, },),);
  if (raw === null) { throw new Error("Malformed JSON response",); }
  return raw;
}

/**
 * POST JSON (or an empty body) and return the parsed response.
 * @param url - request path
 * @param body - optional JSON payload
 * @returns parsed JSON
 * @throws {Error} when the body is not valid JSON
 */
async function postJson(url: string, body?: unknown,): Promise<unknown> {
  const raw = await safeResponseJson(
    await apiFetch(url, {
      method: "POST",
      headers: body === undefined
        ? { Accept: "application/json", }
        : { "Content-Type": "application/json", Accept: "application/json", },
      ...(body === undefined ? {} : { body: jsonBody(body,), }),
    },),
  );

  if (raw === null) { throw new Error("Malformed JSON response",); }
  return raw;
}

/**
 * Build fresh resources panel state, registered globally for
 * `x-data="adminResources()"`.
 * @returns {AdminResourcesState}
 */
export function createAdminResources(): AdminResourcesState {
  return {
    inferenceResources: [],
    storageResources: [],
    inferenceProbes: {},
    storageProbes: {},
    inferenceForm: {
      kind: "llm",
      provider: "",
      endpoint: "",
      secret: "",
      requestsPerMinute: "",
      tokensPerMinute: "",
    },
    storageForm: { kind: "s3", endpoint: "", secret: "", storageQuotaBytes: "", },
    backupForm: { resourceType: "", payload: "", storageQuotaBytes: "", },
    verifyId: "",
    backupResult: null,
    loading: false,
    working: false,
    error: "",
    message: "",

    async init() {
      await this.load();
    },

    async load() {
      if (this.loading) { return; }
      this.loading = true;
      this.error = "";
      try {
        const inferenceRaw = await fetchJson("/api/v1/admin/resources/inference",);
        const storageRaw = await fetchJson("/api/v1/admin/resources/storage",);
        const inferenceBody = inferenceRaw as { resources?: unknown };
        const storageBody = storageRaw as { resources?: unknown };
        this.inferenceResources = Array.isArray(inferenceBody.resources,)
          ? inferenceBody.resources as AdminInferenceResource[]
          : [];

        this.storageResources = Array.isArray(storageBody.resources,)
          ? storageBody.resources as AdminStorageResource[]
          : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.loadFailed",),);
      } finally {
        this.loading = false;
      }
    },

    async addInference() {
      if (this.working) { return; }
      this.error = "";
      this.message = "";
      const requestsPerMinute = parseOptionalCount(this.inferenceForm.requestsPerMinute,);
      const tokensPerMinute = parseOptionalCount(this.inferenceForm.tokensPerMinute,);
      if (requestsPerMinute === null || tokensPerMinute === null) {
        this.error = t("admin.resources.invalidNumber",);
        return;
      }

      const secret = this.inferenceForm.secret;
      this.inferenceForm.secret = "";
      const quota = requestsPerMinute === undefined && tokensPerMinute === undefined
        ? undefined
        : {
          ...(requestsPerMinute === undefined ? {} : { requestsPerMinute, }),
          ...(tokensPerMinute === undefined ? {} : { tokensPerMinute, }),
        };

      this.working = true;
      try {
        await postJson("/api/v1/admin/resources/inference", {
          kind: this.inferenceForm.kind,
          provider: this.inferenceForm.provider.trim(),
          endpoint: this.inferenceForm.endpoint.trim(),
          secret,
          ...(quota === undefined ? {} : { quota, }),
        },);

        await this.load();
        this.message = t("admin.resources.addInferenceDone",);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.addInferenceFailed",),);
      } finally {
        this.working = false;
      }
    },

    async addStorage() {
      if (this.working) { return; }
      this.error = "";
      this.message = "";
      const storageQuotaBytes = parseOptionalCount(this.storageForm.storageQuotaBytes,);
      if (storageQuotaBytes === null) {
        this.error = t("admin.resources.invalidNumber",);
        return;
      }

      const secret = this.storageForm.secret;
      this.storageForm.secret = "";
      this.working = true;
      try {
        await postJson("/api/v1/admin/resources/storage", {
          kind: this.storageForm.kind,
          endpoint: this.storageForm.endpoint.trim(),
          secret,
          ...(storageQuotaBytes === undefined ? {} : { storageQuotaBytes, }),
        },);

        await this.load();
        this.message = t("admin.resources.addStorageDone",);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.addStorageFailed",),);
      } finally {
        this.working = false;
      }
    },

    async revokeInference(id: string,) {
      if (this.working || !confirm(t("admin.resources.revokeConfirm", { id, },),)) { return; }
      this.working = true;
      this.error = "";
      this.message = "";
      try {
        await apiFetch(`/api/v1/admin/resources/inference/${encodeURIComponent(id,)}`, {
          method: "DELETE",
          headers: { Accept: "application/json", },
        },);

        delete this.inferenceProbes[id];
        await this.load();
        this.message = t("admin.resources.revoked", { id, },);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.revokeFailed",),);
      } finally {
        this.working = false;
      }
    },

    async revokeStorage(id: string,) {
      if (this.working || !confirm(t("admin.resources.revokeConfirm", { id, },),)) { return; }
      this.working = true;
      this.error = "";
      this.message = "";
      try {
        await apiFetch(`/api/v1/admin/resources/storage/${encodeURIComponent(id,)}`, {
          method: "DELETE",
          headers: { Accept: "application/json", },
        },);

        delete this.storageProbes[id];
        await this.load();
        this.message = t("admin.resources.revoked", { id, },);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.revokeFailed",),);
      } finally {
        this.working = false;
      }
    },

    async probeInference(id: string,) {
      if (this.working) { return; }
      this.working = true;
      this.error = "";
      try {
        const raw = await postJson(`/api/v1/admin/resources/inference/${encodeURIComponent(id,)}/test`,);
        this.inferenceProbes = { ...this.inferenceProbes, [id]: parseProbe(raw,), };
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.probeFailed",),);
      } finally {
        this.working = false;
      }
    },

    async probeStorage(id: string,) {
      if (this.working) { return; }
      this.working = true;
      this.error = "";
      try {
        const raw = await postJson(`/api/v1/admin/resources/storage/${encodeURIComponent(id,)}/test`,);
        this.storageProbes = { ...this.storageProbes, [id]: parseProbe(raw,), };
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.probeFailed",),);
      } finally {
        this.working = false;
      }
    },

    async writeBackup() {
      if (this.working) { return; }
      this.error = "";
      this.message = "";
      const storageQuotaBytes = parseOptionalCount(this.backupForm.storageQuotaBytes,);
      if (storageQuotaBytes === null) {
        this.error = t("admin.resources.invalidNumber",);
        return;
      }

      this.working = true;
      try {
        const raw = await postJson("/api/v1/admin/resources/backups", {
          resourceType: this.backupForm.resourceType.trim(),
          payload: this.backupForm.payload,
          ...(storageQuotaBytes === undefined ? {} : { storageQuotaBytes, }),
        },);

        const body = raw as { backup?: unknown };
        this.backupResult = parseBackup(body.backup, null,);
        this.message = t("admin.resources.backupWritten",);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("admin.resources.backupFailed",),);
      } finally {
        this.working = false;
      }
    },

    async verifyBackup() {
      if (this.working) { return; }
      const id = this.verifyId.trim();
      if (id === "") {
        this.error = t("admin.resources.verifyIdRequired",);
        return;
      }

      this.working = true;
      this.error = "";
      this.message = "";
      try {
        const raw = await postJson(`/api/v1/admin/resources/backups/${encodeURIComponent(id,)}/verify`,);
        const body = raw as { ok?: unknown; backup?: unknown };
        this.backupResult = parseBackup(body.backup, body.ok === true,);
        this.message = t("admin.resources.verifyDone",);
      } catch (error) {
        this.error = verifyErrorMessage(error, id,);
      } finally {
        this.working = false;
      }
    },

    probeFor(table: ProbeTable, id: string,): ResourceProbeView | null {
      const probes = table === "inference" ? this.inferenceProbes : this.storageProbes;
      return probes[id] ?? null;
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminResources = createAdminResources;
