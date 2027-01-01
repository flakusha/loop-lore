// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 436
// Cohesive world-license display/editor Alpine root; splitting its state and actions would add cross-module coupling for a gate unblock.

/**
 * World license display + owner/admin editor (W08).
 *
 * Reads GET /api/v1/worlds/:worldId/license (200 null = unlicensed) and the
 * `/license/use-flags` vocabulary, then replaces the terms with PUT
 * /api/v1/worlds/:worldId/license. Exactly one nonempty SPDX id or custom
 * license text is sent; the field the server validates is selected by
 * `draft.mode`, and the other is sent as null. An owner/admin can also remove
 * the license with DELETE /api/v1/worlds/:worldId/license behind a confirmation
 * dialog (204 on success, 404 when no license is set).
 *
 * Registered on globalThis as `worldLicense` so the shared
 * `components/world-license-panel.html` partial works on both the world
 * detail page and the admin worlds panel.
 */
import { safeJsonStringify, safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "world-license", },);

/** License terms shape returned by the worlds license routes. */
export interface WorldLicense {
  worldId: string;
  kind: "spdx" | "custom";
  spdxId: string | null;
  licenseText: string | null;
  attribution: LicenseAttribution;
  allowedUse: string[];
  prohibitedUse: string[];
}

export interface LicenseAttribution {
  author?: string;
  url?: string;
  notice?: string;
}

export type LicenseMode = "spdx" | "custom";

/** Editable copy of the license fields. */
export interface WorldLicenseDraft {
  mode: LicenseMode;
  spdxId: string;
  licenseText: string;
  author: string;
  url: string;
  notice: string;
  allowedUse: string[];
  prohibitedUse: string[];
}

/** PUT body accepted by the license replacement route. */
export interface WorldLicensePayload {
  spdxId: string | null;
  licenseText: string | null;
  attribution: LicenseAttribution;
  allowedUse: string[];
  prohibitedUse: string[];
}

export type BuildLicenseResult =
  | { ok: true; body: WorldLicensePayload }
  | { ok: false; errorKey: string };

/**
 * License manifest as returned verbatim by GET .../license/manifest
 * (snake_case wire format — rendered as-is, never camel-mapped).
 */
export interface LicenseManifestWire {
  world_id: string;
  spdx_or_custom: string;
  spdx_id: string | null;
  license_text: string | null;
  attribution: LicenseAttribution;
  allowed_use: string[];
  prohibited_use: string[];
}

/** Parse a manifest response; null when the payload is not a manifest. */
export function parseLicenseManifest(raw: unknown,): LicenseManifestWire | null {
  if (typeof raw !== "object" || raw === null) { return null; }
  if (!("world_id" in raw) || !("spdx_or_custom" in raw)) { return null; }
  return {
    world_id: typeof raw.world_id === "string" ? raw.world_id : "",
    spdx_or_custom: typeof raw.spdx_or_custom === "string" ? raw.spdx_or_custom : "",
    spdx_id: "spdx_id" in raw && typeof raw.spdx_id === "string" ? raw.spdx_id : null,
    license_text: "license_text" in raw && typeof raw.license_text === "string" ? raw.license_text : null,
    attribution: "attribution" in raw ? parseAttribution(raw.attribution,) : {},
    allowed_use: "allowed_use" in raw ? stringList(raw.allowed_use,) : [],
    prohibited_use: "prohibited_use" in raw ? stringList(raw.prohibited_use,) : [],
  };
}

/** Parsed POST .../license/validate-import reply. */
export interface ImportValidation {
  ok: boolean;
  violations: string[];
}

/** Parse a validate-import response; null when malformed. */
export function parseImportValidation(raw: unknown,): ImportValidation | null {
  if (typeof raw !== "object" || raw === null || !("ok" in raw) || typeof raw.ok !== "boolean") { return null; }
  return { ok: raw.ok, violations: "violations" in raw ? stringList(raw.violations,) : [], };
}

/** Alpine component state for the shared world-license panel. */
export interface WorldLicenseState {
  worldId: string;
  canEdit: boolean;
  loading: boolean;
  loadError: boolean;
  license: WorldLicense | null;
  useFlags: string[];
  useFlagsError: boolean;
  editing: boolean;
  saving: boolean;
  saveError: boolean;
  saveMessage: string | null;
  deleting: boolean;
  deleteError: boolean;
  deleteMessage: string | null;
  draft: WorldLicenseDraft;
  /** Manifest wire payload (snake_case verbatim); null when unlicensed. */
  manifest: LicenseManifestWire | null;
  /** Pretty-printed manifest JSON for the details block. */
  manifestText: string;
  /** Declared uses for the validate-import checker (multi-select). */
  declaredUses: string[];
  /** Violations from the last validate-import call; null = not run. */
  violations: string[] | null;
  validateError: boolean;
  validating: boolean;
  init(): Promise<void>;
  loadLicense(): Promise<void>;
  loadUseFlags(): Promise<void>;
  /** Load the manifest preview (only when a license exists; it 404s otherwise). */
  loadManifest(): Promise<void>;
  /** POST declaredProhibitedUse to validate-import and store violations. */
  validateImport(): Promise<void>;
  refresh(): Promise<void>;
  startEdit(): void;
  cancelEdit(): void;
  save(): Promise<void>;
  removeLicense(): Promise<void>;
  flagLabel(flag: string,): string;
}

function emptyDraft(mode: LicenseMode = "spdx",): WorldLicenseDraft {
  return {
    mode,
    spdxId: "",
    licenseText: "",
    author: "",
    url: "",
    notice: "",
    allowedUse: [],
    prohibitedUse: [],
  };
}

function draftFromLicense(license: WorldLicense,): WorldLicenseDraft {
  return {
    mode: license.kind,
    spdxId: license.spdxId ?? "",
    licenseText: license.licenseText ?? "",
    author: license.attribution.author ?? "",
    url: license.attribution.url ?? "",
    notice: license.attribution.notice ?? "",
    allowedUse: [...license.allowedUse,],
    prohibitedUse: [...license.prohibitedUse,],
  };
}

/**
 * Validate the draft locally and build the PUT body.
 * @param draft editable license fields
 * @returns the payload or the i18n key of the failing field
 */
export function buildLicensePayload(draft: WorldLicenseDraft,): BuildLicenseResult {
  const spdxId = draft.spdxId.trim();
  const licenseText = draft.licenseText.trim();

  let identity: { spdxId: string | null; licenseText: string | null };
  if (draft.mode === "spdx") {
    if (spdxId === "") { return { ok: false, errorKey: "worlds.license.spdxRequired", }; }
    identity = { spdxId, licenseText: null, };
  } else if (draft.mode === "custom") {
    if (licenseText === "") { return { ok: false, errorKey: "worlds.license.customRequired", }; }
    identity = { spdxId: null, licenseText, };
  } else {
    return { ok: false, errorKey: "worlds.license.invalid", };
  }

  const attribution: LicenseAttribution = {};
  const author = draft.author.trim();
  const url = draft.url.trim();
  const notice = draft.notice.trim();
  if (author !== "") { attribution.author = author; }
  if (url !== "") { attribution.url = url; }
  if (notice !== "") { attribution.notice = notice; }

  return {
    ok: true,
    body: {
      ...identity,
      attribution,
      allowedUse: [...draft.allowedUse,],
      prohibitedUse: [...draft.prohibitedUse,],
    },
  };
}

function stringList(value: unknown,): string[] {
  if (!Array.isArray(value,)) { return []; }
  return value.filter((item,): item is string => typeof item === "string");
}

function parseAttribution(value: unknown,): LicenseAttribution {
  const attribution: LicenseAttribution = {};
  if (typeof value !== "object" || value === null) { return attribution; }
  if ("author" in value && typeof value.author === "string") { attribution.author = value.author; }
  if ("url" in value && typeof value.url === "string") { attribution.url = value.url; }
  if ("notice" in value && typeof value.notice === "string") { attribution.notice = value.notice; }
  return attribution;
}

/**
 * Normalize a license response into the panel shape.
 * @param worldId expected world
 * @param raw parsed JSON body
 * @returns the normalized license
 * @throws {Error} when the payload is not a license
 */
function parseLicense(worldId: string, raw: unknown,): WorldLicense {
  if (typeof raw !== "object" || raw === null || !("kind" in raw)) {
    throw new Error("Malformed license response",);
  }

  const kind = raw.kind;
  if (kind !== "spdx" && kind !== "custom") {
    throw new Error("Malformed license response",);
  }

  return {
    worldId: "worldId" in raw && typeof raw.worldId === "string" ? raw.worldId : worldId,
    kind,
    spdxId: "spdxId" in raw && typeof raw.spdxId === "string" ? raw.spdxId : null,
    licenseText: "licenseText" in raw && typeof raw.licenseText === "string" ? raw.licenseText : null,
    attribution: "attribution" in raw ? parseAttribution(raw.attribution,) : {},
    allowedUse: "allowedUse" in raw ? stringList(raw.allowedUse,) : [],
    prohibitedUse: "prohibitedUse" in raw ? stringList(raw.prohibitedUse,) : [],
  };
}

function errorMessageFromBody(body: unknown,): string | null {
  if (typeof body !== "object" || body === null) { return null; }
  const message = "message" in body && typeof body.message === "string" ? body.message : undefined;
  const fallback = "error" in body && typeof body.error === "string" ? body.error : undefined;
  const value = message ?? fallback;
  if (value === undefined) { return null; }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Build a fresh world-license panel state.
 * @param worldId the world whose license is managed
 * @param canEdit whether the viewer may edit the license (owner/admin)
 * @returns the Alpine component state
 */
export function createWorldLicense(worldId: string, canEdit = true,): WorldLicenseState {
  const baseUrl = `/api/v1/worlds/${encodeURIComponent(worldId,)}/license`;

  return {
    worldId,
    canEdit,
    loading: true,
    loadError: false,
    license: null,
    useFlags: [],
    useFlagsError: false,
    editing: false,
    saving: false,
    saveError: false,
    saveMessage: null,
    deleting: false,
    deleteError: false,
    deleteMessage: null,
    draft: emptyDraft(),
    manifest: null,
    manifestText: "",
    declaredUses: [],
    violations: null,
    validateError: false,
    validating: false,

    async init() {
      this.loading = true;
      this.loadError = false;
      this.useFlagsError = false;
      try {
        await Promise.allSettled([this.loadLicense(), this.loadUseFlags(),],);
        if (this.license) { await this.loadManifest(); }
      } finally {
        this.loading = false;
      }
    },

    async loadLicense() {
      this.loadError = false;
      try {
        const res = await apiFetch(baseUrl, {
          headers: { Accept: "application/json", },
          allowNon2xx: true,
        },);

        if (res.status === 404) {
          this.license = null;
          return;
        }

        if (!res.ok) {
          this.loadError = true;
          return;
        }

        const body = await safeResponseJson(res,);
        // 200-null is the designed unlicensed empty state (the GET no longer
        // 404s: the panel fetches on every detail view and a 404 response
        // console-errors in the browser). The 404 branch above tolerates
        // pre-fix cached responses during service-worker rollover.
        this.license = body === null ? null : parseLicense(this.worldId, body,);
      } catch (error) {
        log.warn("license load failed", { error: String(error,), },);
        this.loadError = true;
      }
    },

    async loadUseFlags() {
      this.useFlagsError = false;
      try {
        const res = await apiFetch(`${baseUrl}/use-flags`, {
          headers: { Accept: "application/json", },
          allowNon2xx: true,
        },);

        if (!res.ok) {
          this.useFlagsError = true;
          return;
        }

        const body = await safeResponseJson(res,);
        if (typeof body !== "object" || body === null || !("data" in body) || !Array.isArray(body.data,)) {
          this.useFlagsError = true;
          return;
        }

        this.useFlags = stringList(body.data,);
      } catch (error) {
        log.warn("license use-flags load failed", { error: String(error,), },);
        this.useFlagsError = true;
      }
    },

    async refresh() {
      await this.loadLicense();
      this.manifest = null;
      this.manifestText = "";
      this.violations = null;
      if (this.license) { await this.loadManifest(); }
    },

    async loadManifest() {
      try {
        const res = await apiFetch(`${baseUrl}/manifest`, {
          headers: { Accept: "application/json", },
          allowNon2xx: true,
        },);

        if (!res.ok) {
          this.manifest = null;
          this.manifestText = "";
          return;
        }

        const parsed = parseLicenseManifest(await safeResponseJson(res,),);
        this.manifest = parsed;
        const serialized = parsed ? safeJsonStringify(parsed, 2,) : null;
        this.manifestText = serialized?.ok ? serialized.value : "";
      } catch (error) {
        log.warn("license manifest load failed", { error: String(error,), },);
        this.manifest = null;
        this.manifestText = "";
      }
    },

    async validateImport() {
      if (!this.license || this.validating) { return; }
      this.validating = true;
      this.validateError = false;
      this.violations = null;
      try {
        const res = await apiFetch(`${baseUrl}/validate-import`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ declaredProhibitedUse: [...this.declaredUses,], },),
          allowNon2xx: true,
        },);

        if (!res.ok) {
          this.validateError = true;
          return;
        }

        const parsed = parseImportValidation(await safeResponseJson(res,),);
        if (!parsed) {
          this.validateError = true;
          return;
        }

        this.violations = parsed.ok ? [] : parsed.violations;
      } catch (error) {
        log.warn("license validate-import failed", { error: String(error,), },);
        this.validateError = true;
      } finally {
        this.validating = false;
      }
    },

    startEdit() {
      if (!this.canEdit) { return; }
      this.draft = this.license ? draftFromLicense(this.license,) : emptyDraft();
      this.saveError = false;
      this.saveMessage = null;
      this.editing = true;
    },

    cancelEdit() {
      this.editing = false;
      this.saveError = false;
      this.saveMessage = null;
    },

    async save() {
      if (!this.canEdit || this.saving) { return; }
      const built = buildLicensePayload(this.draft,);
      if (!built.ok) {
        this.saveError = true;
        this.saveMessage = t(built.errorKey,); // i18n-dynamic-key
        return;
      }

      this.saving = true;
      this.saveError = false;
      this.saveMessage = null;
      try {
        const res = await apiFetch(baseUrl, {
          method: "PUT",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody(built.body,),
          allowNon2xx: true,
        },);

        const body = await safeResponseJson(res,);

        if (!res.ok) {
          const fallback = res.status === 400
            ? t("worlds.license.invalid",)
            : res.status === 403
            ? t("worlds.license.forbidden",)
            : t("worlds.license.saveFailed",);

          this.saveError = true;
          this.saveMessage = errorMessageFromBody(body,) ?? fallback;
          return;
        }

        if (typeof body === "object" && body !== null) {
          try {
            this.license = parseLicense(this.worldId, body,);
          } catch {
            // The PUT succeeded; refresh() below is the source of truth.
          }
        }

        this.editing = false;
        await this.refresh();
      } catch (error) {
        log.warn("license save failed", { error: String(error,), },);
        this.saveError = true;
        this.saveMessage = t("worlds.license.networkError",);
      } finally {
        this.saving = false;
      }
    },

    async removeLicense() {
      if (!this.canEdit || this.deleting) { return; }
      if (!confirm(t("worlds.license.deleteConfirm",),)) { return; }

      this.deleting = true;
      this.deleteError = false;
      this.deleteMessage = null;
      try {
        const res = await apiFetch(baseUrl, {
          method: "DELETE",
          headers: { Accept: "application/json", },
          allowNon2xx: true,
        },);

        if (res.status === 404) {
          // Already unlicensed (e.g. another tab removed it): settle on the
          // same 200-null empty state as a normal delete.
          this.editing = false;
          await this.refresh();
          return;
        }

        if (!res.ok) {
          const body = await safeResponseJson(res,);
          const fallback = res.status === 403
            ? t("worlds.license.forbidden",)
            : t("worlds.license.deleteFailed",);

          this.deleteError = true;
          this.deleteMessage = errorMessageFromBody(body,) ?? fallback;
          return;
        }

        this.editing = false;
        await this.refresh();
      } catch (error) {
        log.warn("license delete failed", { error: String(error,), },);
        this.deleteError = true;
        this.deleteMessage = t("worlds.license.deleteNetworkError",);
      } finally {
        this.deleting = false;
      }
    },

    flagLabel(flag: string,): string {
      const key = `worlds.license.useFlags.${flag}`;
      const label = t(key,); // i18n-dynamic-key
      return label === key ? flag : label;
    },
  };
}

(globalThis as unknown as Record<string, unknown>)["worldLicense"] = createWorldLicense;

export { createWorldLicense as worldLicense, };
