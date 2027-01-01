// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { t, } from "./i18n";
import {
  buildLicensePayload,
  createWorldLicense,
  parseImportValidation,
  parseLicenseManifest,
  type WorldLicense,
  worldLicense,
  type WorldLicenseState,
} from "./world-license";

type ApiOptions = RequestInit & { allowNon2xx?: boolean };
type StubFetch = (url: string, opts?: ApiOptions,) => Promise<Response>;

const g = globalThis as unknown as {
  apiFetch?: StubFetch;
  confirm?: (message: string,) => boolean;
};

const originalFetch = g.apiFetch;
const originalConfirm = g.confirm;

let calls: { url: string; opts?: ApiOptions }[] = [];
let handler: StubFetch = async () => Response.json({},);
let state: WorldLicenseState;

const SPDX_LICENSE: WorldLicense = {
  worldId: "w1",
  kind: "spdx",
  spdxId: "MIT",
  licenseText: null,
  attribution: { author: "Ada", notice: "Keep credit", },
  allowedUse: ["view", "share",],
  prohibitedUse: ["commercial",],
};

const CUSTOM_LICENSE: WorldLicense = {
  worldId: "w1",
  kind: "custom",
  spdxId: null,
  licenseText: "New terms here",
  attribution: { author: "Ada", },
  allowedUse: ["share",],
  prohibitedUse: ["commercial",],
};

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.confirm = () => true;
  state = worldLicense("w1",);
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.confirm = originalConfirm;
},);

test("init loads license and use-flag vocabulary", async () => {
  handler = async (url,) => {
    if (url === "/api/v1/worlds/w1/license") { return Response.json(SPDX_LICENSE,); }
    if (url === "/api/v1/worlds/w1/license/use-flags") {
      return Response.json({ data: ["view", "share", "commercial",], },);
    }

    if (url === "/api/v1/worlds/w1/license/manifest") { return Response.json(MANIFEST_WIRE,); }

    throw new Error(`unexpected url ${url}`,);
  };

  await state.init();

  expect(calls.map((c,) => c.url).sort(),).toEqual([
    "/api/v1/worlds/w1/license",
    "/api/v1/worlds/w1/license/manifest",
    "/api/v1/worlds/w1/license/use-flags",
  ],);

  expect(calls.every((c,) => c.opts?.allowNon2xx === true),).toBe(true,);
  expect(state.loading,).toBe(false,);
  expect(state.loadError,).toBe(false,);
  expect(state.useFlagsError,).toBe(false,);
  expect(state.license,).toEqual(SPDX_LICENSE,);
  expect(state.useFlags,).toEqual(["view", "share", "commercial",],);
});

test("a 200-null license GET is unlicensed, not a load error", async () => {
  handler = async (url,) =>
    url.endsWith("/use-flags",)
      ? Response.json({ data: ["view",], },)
      : Response.json(null,);

  await state.init();

  expect(state.license,).toBeNull();
  expect(state.loadError,).toBe(false,);
  expect(state.useFlags,).toEqual(["view",],);
});

test("a legacy 404 license GET is unlicensed, not a load error", async () => {
  handler = async (url,) =>
    url.endsWith("/use-flags",)
      ? Response.json({ data: ["view",], },)
      : Response.json({ error: "World has no license", }, { status: 404, },);

  await state.init();

  expect(state.license,).toBeNull();
  expect(state.loadError,).toBe(false,);
  expect(state.useFlags,).toEqual(["view",],);
});

test("license and use-flags failures surface separately", async () => {
  handler = async (url,) =>
    url.endsWith("/use-flags",)
      ? Response.json({ error: "no flags", }, { status: 500, },)
      : Response.json({ error: "Forbidden", }, { status: 403, },);

  await state.init();

  expect(state.loading,).toBe(false,);
  expect(state.loadError,).toBe(true,);
  expect(state.useFlagsError,).toBe(true,);
});

test("network failure and malformed license response set loadError", async () => {
  handler = async () => {
    throw new Error("offline",);
  };

  await state.init();
  expect(state.loadError,).toBe(true,);
  expect(state.useFlagsError,).toBe(true,);

  handler = async (url,) =>
    url.endsWith("/use-flags",)
      ? Response.json({ data: [], },)
      : Response.json({ worldId: "w1", kind: "bogus", },);

  const malformedState = createWorldLicense("w1",);
  await malformedState.init();
  expect(malformedState.loadError,).toBe(true,);
});

test("startEdit prefills the draft from the loaded license and cancel closes it", async () => {
  handler = async (url,) =>
    url.endsWith("/use-flags",)
      ? Response.json({ data: ["view",], },)
      : Response.json(SPDX_LICENSE,);

  await state.init();

  state.startEdit();

  expect(state.editing,).toBe(true,);
  expect(state.draft,).toEqual({
    mode: "spdx",
    spdxId: "MIT",
    licenseText: "",
    author: "Ada",
    url: "",
    notice: "Keep credit",
    allowedUse: ["view", "share",],
    prohibitedUse: ["commercial",],
  },);

  state.cancelEdit();
  expect(state.editing,).toBe(false,);
});

test("startEdit on an unlicensed world opens an empty SPDX draft", () => {
  state.startEdit();
  expect(state.editing,).toBe(true,);
  expect(state.draft.mode,).toBe("spdx",);
  expect(state.draft.spdxId,).toBe("",);
  expect(state.draft.allowedUse,).toEqual([],);
});

test("read-only panel blocks opening the editor and sending a PUT", async () => {
  const readOnly = createWorldLicense("w1", false,);
  handler = async (url,) =>
    url.endsWith("/use-flags",)
      ? Response.json({ data: ["view",], },)
      : Response.json(SPDX_LICENSE,);

  await readOnly.init();
  expect(readOnly.canEdit,).toBe(false,);

  readOnly.startEdit();
  expect(readOnly.editing,).toBe(false,);

  await readOnly.save();
  expect(calls.some((c,) => c.opts?.method === "PUT"),).toBe(false,);
  expect(readOnly.saveError,).toBe(false,);

  await readOnly.removeLicense();
  expect(calls.some((c,) => c.opts?.method === "DELETE"),).toBe(false,);
  expect(readOnly.deleteError,).toBe(false,);
});

test("buildLicensePayload sends exactly one nonempty SPDX id or custom text", () => {
  const spdx = buildLicensePayload({
    mode: "spdx",
    spdxId: "  MIT  ",
    licenseText: "  stale custom text  ",
    author: " Ada ",
    url: " ",
    notice: " Notice ",
    allowedUse: ["view",],
    prohibitedUse: ["commercial",],
  },);

  expect(spdx,).toEqual({
    ok: true,
    body: {
      spdxId: "MIT",
      licenseText: null,
      attribution: { author: "Ada", notice: "Notice", },
      allowedUse: ["view",],
      prohibitedUse: ["commercial",],
    },
  },);

  const custom = buildLicensePayload({
    mode: "custom",
    spdxId: "MIT",
    licenseText: "  Custom terms here  ",
    author: "",
    url: "https://example.test/w",
    notice: "",
    allowedUse: [],
    prohibitedUse: ["train_model",],
  },);

  expect(custom,).toEqual({
    ok: true,
    body: {
      spdxId: null,
      licenseText: "Custom terms here",
      attribution: { url: "https://example.test/w", },
      allowedUse: [],
      prohibitedUse: ["train_model",],
    },
  },);
});

test("buildLicensePayload rejects the empty chosen field", () => {
  const emptySpdx = buildLicensePayload({
    mode: "spdx",
    spdxId: "   ",
    licenseText: "plenty of custom text",
    author: "",
    url: "",
    notice: "",
    allowedUse: [],
    prohibitedUse: [],
  },);

  expect(emptySpdx,).toEqual({ ok: false, errorKey: "worlds.license.spdxRequired", },);

  const emptyCustom = buildLicensePayload({
    mode: "custom",
    spdxId: "MIT",
    licenseText: "   ",
    author: "",
    url: "",
    notice: "",
    allowedUse: [],
    prohibitedUse: [],
  },);

  expect(emptyCustom,).toEqual({ ok: false, errorKey: "worlds.license.customRequired", },);
});

test("save PUTs the body, updates state and refreshes the displayed license", async () => {
  let putBody: unknown = null;
  let putCount = 0;
  handler = async (url, opts,) => {
    if (url.endsWith("/use-flags",)) {
      return Response.json({ data: ["view", "share", "commercial",], },);
    }

    if (opts?.method === "PUT") {
      putCount += 1;
      putBody = JSON.parse(String(opts.body,),);
      return Response.json(CUSTOM_LICENSE,);
    }

    return Response.json(putCount === 0 ? SPDX_LICENSE : CUSTOM_LICENSE,);
  };

  await state.init();
  state.startEdit();
  state.draft.mode = "custom";
  state.draft.licenseText = "  New terms here  ";
  state.draft.url = "https://example.test/world";
  state.draft.allowedUse = ["share",];
  state.draft.prohibitedUse = ["commercial",];

  await state.save();

  expect(putCount,).toBe(1,);
  expect(putBody,).toEqual({
    spdxId: null,
    licenseText: "New terms here",
    attribution: { author: "Ada", url: "https://example.test/world", notice: "Keep credit", },
    allowedUse: ["share",],
    prohibitedUse: ["commercial",],
  },);

  const licenseGets = calls.filter((c,) => c.url === "/api/v1/worlds/w1/license" && c.opts?.method !== "PUT");
  expect(licenseGets,).toHaveLength(2,);
  expect(state.editing,).toBe(false,);
  expect(state.saving,).toBe(false,);
  expect(state.saveError,).toBe(false,);
  expect(state.license,).toEqual(CUSTOM_LICENSE,);
});

test("client validation blocks save before any request", async () => {
  state.startEdit();
  state.draft.spdxId = "  ";
  await state.save();

  expect(calls,).toEqual([],);
  expect(state.saveError,).toBe(true,);
  expect(state.saveMessage,).toBe(t("worlds.license.spdxRequired",),);
  expect(state.editing,).toBe(true,);
});

test("save surfaces server 400/403 messages and status fallbacks inline", async () => {
  state.license = SPDX_LICENSE;
  state.startEdit();
  state.draft.spdxId = "MIT";

  handler = async () =>
    Response.json({ error: "Provide an SPDX id or custom license text, not both", }, { status: 400, },);

  await state.save();
  expect(state.saveError,).toBe(true,);
  expect(state.saveMessage,).toBe("Provide an SPDX id or custom license text, not both",);
  expect(state.editing,).toBe(true,);

  handler = async () => Response.json({ error: "Forbidden", }, { status: 403, },);
  await state.save();
  expect(state.saveMessage,).toBe("Forbidden",);

  handler = async () => new Response(null, { status: 403, },);
  await state.save();
  expect(state.saveMessage,).toBe(t("worlds.license.forbidden",),);

  handler = async () => new Response(null, { status: 400, },);
  await state.save();
  expect(state.saveMessage,).toBe(t("worlds.license.invalid",),);
});

test("save network failure surfaces an inline network error", async () => {
  state.license = SPDX_LICENSE;
  state.startEdit();
  state.draft.spdxId = "Apache-2.0";
  handler = async () => {
    throw new Error("offline",);
  };

  await state.save();

  expect(state.saveError,).toBe(true,);
  expect(state.saveMessage,).toBe(t("worlds.license.networkError",),);
  expect(state.editing,).toBe(true,);
  expect(state.license,).toEqual(SPDX_LICENSE,);
});

test("url segments encode the world id", async () => {
  const encodedState = createWorldLicense("w/with space",);
  handler = async (url,) =>
    url.endsWith("/use-flags",) ? Response.json({ data: [], },) : new Response(null, { status: 404, },);

  await encodedState.init();
  expect(calls.map((c,) => c.url).sort(),).toEqual([
    "/api/v1/worlds/w%2Fwith%20space/license",
    "/api/v1/worlds/w%2Fwith%20space/license/use-flags",
  ],);
});

test("flagLabel falls back to the raw flag when no translation exists", () => {
  expect(state.flagLabel("unmapped_flag",),).toBe("unmapped_flag",);
});

test("removeLicense confirms, sends DELETE, and refreshes to the unlicensed state", async () => {
  let confirmed = "";
  g.confirm = (message,) => {
    confirmed = message;
    return true;
  };

  let licenseGets = 0;
  let deleteCalls = 0;
  handler = async (url, opts,) => {
    if (url.endsWith("/use-flags",)) { return Response.json({ data: ["view",], },); }
    if (opts?.method === "DELETE") {
      deleteCalls += 1;
      return new Response(null, { status: 204, },);
    }

    licenseGets += 1;
    return Response.json(licenseGets === 1 ? SPDX_LICENSE : null,);
  };

  await state.init();
  state.startEdit();
  await state.removeLicense();

  expect(confirmed,).toBe(t("worlds.license.deleteConfirm",),);
  expect(deleteCalls,).toBe(1,);
  expect(calls.filter((c,) => c.opts?.method === "DELETE"),).toEqual([
    {
      url: "/api/v1/worlds/w1/license",
      opts: { method: "DELETE", headers: { Accept: "application/json", }, allowNon2xx: true, },
    },
  ],);

  expect(state.license,).toBeNull();
  expect(state.editing,).toBe(false,);
  expect(state.deleting,).toBe(false,);
  expect(state.deleteError,).toBe(false,);
  expect(state.deleteMessage,).toBeNull();
});

test("a declined confirmation sends no DELETE", async () => {
  g.confirm = () => false;
  state.license = SPDX_LICENSE;

  await state.removeLicense();

  expect(calls,).toEqual([],);
  expect(state.license,).toEqual(SPDX_LICENSE,);
});

test("removeLicense surfaces server errors and tolerates an already-unlicensed 404", async () => {
  state.license = SPDX_LICENSE;

  handler = async () => Response.json({ error: "Forbidden", }, { status: 403, },);
  await state.removeLicense();
  expect(state.deleteError,).toBe(true,);
  expect(state.deleteMessage,).toBe("Forbidden",);
  expect(state.license,).toEqual(SPDX_LICENSE,);

  handler = async () => new Response(null, { status: 500, },);
  await state.removeLicense();
  expect(state.deleteMessage,).toBe(t("worlds.license.deleteFailed",),);

  handler = async () => new Response(null, { status: 404, },);
  await state.removeLicense();
  expect(state.deleteError,).toBe(false,);
  expect(state.license,).toBeNull();

  handler = async () => {
    throw new Error("offline",);
  };

  await state.removeLicense();
  expect(state.deleteError,).toBe(true,);
  expect(state.deleteMessage,).toBe(t("worlds.license.deleteNetworkError",),);
});

test("panel wiring is included in world detail and admin worlds detail with delete", () => {
  const panel = readFileSync(
    join(import.meta.dir, "..", "..", "components", "world-license-panel.html",),
    "utf8",
  );

  const worldDetail = readFileSync(
    join(import.meta.dir, "..", "..", "views", "world-detail.html",),
    "utf8",
  );

  const adminWorlds = readFileSync(
    join(import.meta.dir, "..", "..", "components", "admin", "worlds-panel.html",),
    "utf8",
  );

  expect(panel,).toContain('x-data="worldLicense(worldId, canEditLicense)"',);
  expect(panel,).toContain('x-init="init()"',);
  expect(panel,).toContain('x-show="canEdit"',);
  expect(panel,).toContain('x-model="draft.mode"',);
  expect(panel,).toContain('value="spdx"',);
  expect(panel,).toContain('value="custom"',);
  expect(panel,).toContain('@submit.prevent="save()"',);
  expect(panel,).toContain('data-testid="world-license-save"',);
  expect(panel,).toContain('data-testid="world-license-cancel"',);
  expect(panel,).toContain('@click="removeLicense()"',);
  expect(panel,).toContain('data-testid="world-license-delete"',);
  expect(panel,).toContain('data-testid="world-license-delete-error"',);
  expect(panel,).not.toContain("There is no delete action",);
  expect(worldDetail,).toContain("{{> world-license-panel.html}}",);
  expect(worldDetail,).toContain("canEditLicense: '{{worldCanEdit}}' === 'true'",);
  expect(adminWorlds,).toContain("{{> world-license-panel.html}}",);
  expect(adminWorlds,).toContain("canEditLicense: true",);
});

const MANIFEST_WIRE = {
  world_id: "w1",
  spdx_or_custom: "spdx",
  spdx_id: "MIT",
  license_text: null,
  attribution: { author: "Ada", },
  allowed_use: ["view",],
  prohibited_use: ["commercial",],
};

test("parseLicenseManifest keeps snake_case verbatim and rejects non-manifests", () => {
  expect(parseLicenseManifest(MANIFEST_WIRE,),).toEqual({
    world_id: "w1",
    spdx_or_custom: "spdx",
    spdx_id: "MIT",
    license_text: null,
    attribution: { author: "Ada", },
    allowed_use: ["view",],
    prohibited_use: ["commercial",],
  },);

  expect(parseLicenseManifest({ spdxId: "MIT", },),).toBeNull();
  expect(parseLicenseManifest(null,),).toBeNull();
});

test("parseImportValidation separates ok/violations from malformed bodies", () => {
  expect(parseImportValidation({ ok: false, violations: ["commercial",], },),).toEqual({
    ok: false,
    violations: ["commercial",],
  },);

  expect(parseImportValidation({ ok: true, },),).toEqual({ ok: true, violations: [], },);
  expect(parseImportValidation({ violations: [], },),).toBeNull();
});

test("init loads the manifest only when a license exists", async () => {
  handler = async (url,) => {
    if (url === "/api/v1/worlds/w1/license") { return Response.json(SPDX_LICENSE,); }
    if (url === "/api/v1/worlds/w1/license/use-flags") { return Response.json({ data: ["view",], },); }
    if (url === "/api/v1/worlds/w1/license/manifest") { return Response.json(MANIFEST_WIRE,); }
    return new Response("no", { status: 404, },);
  };

  await state.init();

  expect(state.manifest?.spdx_id,).toBe("MIT",);
  expect(state.manifestText,).toContain('"spdx_id": "MIT"',);
  expect(state.manifestText,).toContain('"world_id": "w1"',);
});

test("init does not call the manifest endpoint for an unlicensed world", async () => {
  handler = async (url,) => {
    if (url === "/api/v1/worlds/w1/license") { return Response.json(null,); }
    if (url === "/api/v1/worlds/w1/license/use-flags") { return Response.json({ data: ["view",], },); }
    return new Response("no", { status: 404, },);
  };

  await state.init();

  expect(state.manifest,).toBeNull();
  expect(calls.some((c,) => c.url.includes("/manifest",)),).toBe(false,);
});

test("validateImport POSTs declaredProhibitedUse and stores violations", async () => {
  state.license = SPDX_LICENSE;
  state.declaredUses = ["commercial", "view",];
  handler = async (url, opts,) => {
    if (url === "/api/v1/worlds/w1/license/validate-import") {
      expect(opts?.method,).toBe("POST",);
      expect(JSON.parse(String(opts?.body,),),).toEqual({ declaredProhibitedUse: ["commercial", "view",], },);
      return Response.json({ ok: false, violations: ["commercial",], },);
    }

    return new Response("no", { status: 404, },);
  };

  await state.validateImport();

  expect(state.violations,).toEqual(["commercial",],);
  expect(state.validateError,).toBe(false,);
  expect(state.validating,).toBe(false,);
});

test("validateImport is a no-op without a license and surfaces failures inline", async () => {
  state.license = null;
  await state.validateImport();
  expect(calls,).toHaveLength(0,);

  state.license = SPDX_LICENSE;
  handler = async () => new Response("no", { status: 404, },);
  await state.validateImport();
  expect(state.validateError,).toBe(true,);
  expect(state.violations,).toBeNull();
});
