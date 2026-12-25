// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "../i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import {
  buildPluginConfigPayload,
  initializePluginConfigValues,
  mapPluginConfigFields,
  pluginConfigControl,
  type PluginConfigField,
} from "./plugin-config";
import { pluginConfigState, } from "./plugin-config-state";
import { pluginState, } from "./plugins";

type ApiOptions = RequestInit & { allowNon2xx?: boolean };
type StubFetch = (url: string, opts?: ApiOptions,) => Promise<Response>;

const g = globalThis as unknown as {
  apiFetch?: StubFetch;
  showToast?: (...args: unknown[]) => void;
};

const originalFetch = g.apiFetch;
const originalToast = g.showToast;

let calls: { url: string; opts: ApiOptions }[] = [];
let handler: StubFetch = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

function mockFetch(status: number, body: unknown = {},): void {
  handler = async () => Response.json(body, { status, },);
}

// Mirror feFetch: non-2xx responses throw unless the caller opts into
// allowNon2xx, with the server's message on the thrown Error.
async function fetchWithRealErrorSemantics(url: string, opts?: ApiOptions,): Promise<Response> {
  const res = await handler(url, opts,);
  if (!res.ok && opts?.allowNon2xx !== true) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.clone().json() as { error?: string; message?: string };
      message = body.message ?? body.error ?? message;
    } catch { /* non-JSON error body */ }

    throw new Error(message,);
  }

  return res;
}

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts: opts ?? {}, },);
    return fetchWithRealErrorSemantics(url, opts,);
  };

  g.showToast = (type, message,) => {
    toasts.push({ type: type as string, message: message as string, },);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

const FORM = [
  { key: "endpoint", type: "string", required: true, writeOnly: false, },
  { key: "apiKey", type: "string", required: false, writeOnly: true, },
  { key: "retries", type: "integer", required: false, writeOnly: false, },
  { key: "enabled", type: "boolean", required: false, writeOnly: false, },
  { key: "options", type: "object", required: false, writeOnly: false, },
  { key: "tags", type: "array", required: false, writeOnly: false, },
];

const FIELDS = mapPluginConfigFields(FORM,);
const REQUIRED_SECRET_FIELDS = mapPluginConfigFields([
  { key: "endpoint", type: "string", required: true, writeOnly: false, },
  { key: "apiKey", type: "string", required: true, writeOnly: true, },
],);

function makeCtx() {
  return {
    ...pluginState,
    editingPluginConfig: null as string | null,
    loadingPluginConfig: false,
    savingPluginConfig: false,
    pluginConfigForm: [] as PluginConfigField[],
    pluginConfigValues: {} as Record<string, string>,
    pluginConfigExisting: {} as Record<string, boolean>,
    pluginConfigErrors: {} as Record<string, string>,
    pluginConfigError: "",
    pluginConfigStored: {},
  };
}

describe("pluginConfig exports", () => {
  test("selects controls from field type and write-only flag", () => {
    expect(pluginConfigControl("string", true,),).toBe("password",);
    expect(pluginConfigControl("string", false,),).toBe("string",);
    expect(pluginConfigControl("integer", false,),).toBe("number",);
    expect(pluginConfigControl("boolean", false,),).toBe("boolean",);
    expect(pluginConfigControl("object", false,),).toBe("json",);
  });

  test("pluginConfigState methods drive a standalone editor context", async () => {
    mockFetch(200, {
      config: { endpoint: "https://api.example", },
      form: FORM,
    },);

    const ctx = makeCtx();
    await pluginConfigState.openPluginConfig.call(ctx, "sample",);
    expect(ctx.editingPluginConfig,).toBe("sample",);

    pluginConfigState.setPluginConfigValue.call(ctx, "endpoint", "https://changed.example",);
    expect(ctx.pluginConfigValues.endpoint,).toBe("https://changed.example",);

    pluginConfigState.closePluginConfig.call(ctx,);
    expect(ctx.editingPluginConfig,).toBeNull();
  });
});

describe("plugin config form mapping", () => {
  test("maps returned form entries to controls and ignores malformed entries", () => {
    const fields = mapPluginConfigFields([
      ...FORM,
      { key: "pin", type: "string", required: false, writeOnly: false, },
      { key: "", type: "string", required: false, writeOnly: false, },
      null,
    ],);

    expect(fields.map((field,) => [field.key, field.control,]),).toEqual([
      ["endpoint", "string",],
      ["apiKey", "password",],
      ["retries", "number",],
      ["enabled", "boolean",],
      ["options", "json",],
      ["tags", "json",],
      ["pin", "string",],
    ],);

    expect(fields[0]!.required,).toBe(true,);
    expect(fields[1]!.writeOnly,).toBe(true,);
  });

  test("maps hasDefault from returned form entries", () => {
    const fields = mapPluginConfigFields([
      { key: "endpoint", type: "string", required: true, writeOnly: false, hasDefault: true, },
      { key: "plain", type: "string", required: false, writeOnly: false, },
    ],);

    expect(fields[0]!.hasDefault,).toBe(true,);
    expect(fields[1]!.hasDefault,).toBe(false,);
  });

  test("seeds non-secret values and leaves write-only controls blank", () => {
    const init = initializePluginConfigValues(FIELDS, {
      endpoint: "https://api.example",
      apiKey: "[REDACTED]",
      retries: 3,
      enabled: true,
      options: { a: 1, },
    },);

    expect(init.values.endpoint,).toBe("https://api.example",);
    expect(init.values.apiKey,).toBe("",);
    expect(init.values.retries,).toBe("3",);
    expect(init.values.enabled,).toBe("true",);
    expect(JSON.parse(init.values.options!,),).toEqual({ a: 1, },);
    expect(init.values.tags,).toBe("",);
    expect(init.existing.apiKey,).toBe(true,);
    expect(init.existing.tags,).toBe(false,);
  });
});

describe("plugin config payload builder", () => {
  test("omits untouched write-only keys and preserves keys outside the form", () => {
    const result = buildPluginConfigPayload(
      FIELDS,
      { apiKey: "[REDACTED]", legacyFlag: true, },
      {
        endpoint: "https://api.example",
        apiKey: "",
        retries: "5",
        enabled: "false",
        options: '{"a":1}',
        tags: '["x"]',
      },
    );

    expect(result,).toEqual({
      ok: true,
      payload: {
        legacyFlag: true,
        endpoint: "https://api.example",
        retries: 5,
        enabled: false,
        options: { a: 1, },
        tags: ["x",],
      },
    },);
  });

  test("submits an explicitly re-entered secret and never submits the redaction marker", () => {
    const reentered = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      { endpoint: "https://api.example", apiKey: "fresh-secret", },
    );

    expect(reentered.ok,).toBe(true,);
    if (reentered.ok) {
      expect(reentered.payload.apiKey,).toBe("fresh-secret",);
    }

    const marker = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      { endpoint: "https://api.example", apiKey: "[REDACTED]", },
    );

    expect(marker.ok,).toBe(true,);
    if (marker.ok) {
      expect("apiKey" in marker.payload,).toBe(false,);
    }
  });

  test("allows a stored required secret to stay omitted and still reports required scalars", () => {
    const blocked = buildPluginConfigPayload(
      REQUIRED_SECRET_FIELDS,
      { apiKey: "[REDACTED]", },
      { endpoint: "", apiKey: "", },
    );

    expect(blocked.ok,).toBe(false,);
    if (!blocked.ok) {
      expect(blocked.fieldErrors.endpoint,).toBeTruthy();
      expect(blocked.fieldErrors.apiKey,).toBeUndefined();
    }

    const saved = buildPluginConfigPayload(
      REQUIRED_SECRET_FIELDS,
      { apiKey: "[REDACTED]", },
      { endpoint: "https://api.example", apiKey: "", },
    );

    expect(saved.ok,).toBe(true,);
    if (saved.ok) {
      expect("apiKey" in saved.payload,).toBe(false,);
    }

    const missing = buildPluginConfigPayload(
      REQUIRED_SECRET_FIELDS,
      {},
      { endpoint: "https://api.example", apiKey: "", },
    );

    expect(missing.ok,).toBe(false,);
    if (!missing.ok) {
      expect(missing.fieldErrors.apiKey,).toBeTruthy();
    }

    const retained = buildPluginConfigPayload(
      REQUIRED_SECRET_FIELDS,
      { apiKey: "[REDACTED]", },
      { endpoint: "https://api.example", apiKey: "new-secret", },
    );

    expect(retained.ok,).toBe(true,);
    if (retained.ok) {
      expect(retained.payload.apiKey,).toBe("new-secret",);
    }
  });

  test("omits empty required fields that have a manifest default", () => {
    const fields = mapPluginConfigFields([
      { key: "endpoint", type: "string", required: true, writeOnly: false, hasDefault: true, },
      { key: "apiKey", type: "string", required: true, writeOnly: true, hasDefault: true, },
    ],);

    const result = buildPluginConfigPayload(fields, {}, { endpoint: "", apiKey: "", },);
    expect(result,).toEqual({ ok: true, payload: {}, },);

    const withExistingSecret = buildPluginConfigPayload(
      fields,
      { apiKey: "[REDACTED]", },
      { endpoint: "", apiKey: "[REDACTED]", },
    );

    expect(withExistingSecret,).toEqual({ ok: true, payload: {}, },);
  });

  test("rejects redaction markers in copied unknown stored values and nested values", () => {
    const values = {
      endpoint: "https://api.example",
      apiKey: "",
      retries: "",
      enabled: "",
      options: "",
      tags: "",
    };

    const topLevel = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", apiKey: "[REDACTED]", legacySecret: "[REDACTED]", },
      values,
    );

    expect(topLevel.ok,).toBe(false,);
    if (!topLevel.ok) {
      expect(topLevel.error,).toContain('"legacySecret"',);
      expect(topLevel.fieldErrors,).toEqual({},);
    }

    const nested = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", apiKey: "[REDACTED]", nested: { list: ["[REDACTED]",], }, },
      values,
    );

    expect(nested.ok,).toBe(false,);
    if (!nested.ok) {
      expect(nested.error,).toContain('"nested"',);
    }
  });

  test("rejects redaction markers in form values inline", () => {
    const direct = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      { endpoint: "[REDACTED]", apiKey: "", },
    );

    expect(direct.ok,).toBe(false,);
    if (!direct.ok) {
      expect(direct.fieldErrors.endpoint,).toContain('"endpoint"',);
    }

    const nested = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      { endpoint: "https://api.example", apiKey: "", options: '{"secret":"[REDACTED]"}', },
    );

    expect(nested.ok,).toBe(false,);
    if (!nested.ok) {
      expect(nested.fieldErrors.options,).toContain('"options"',);
    }
  });

  test("reports invalid number, JSON, and container type errors inline", () => {
    const result = buildPluginConfigPayload(
      FIELDS,
      { endpoint: "https://api.example", },
      { endpoint: "https://api.example", apiKey: "secret", retries: "1.5", options: "{bad", tags: "{}", },
    );

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(Object.keys(result.fieldErrors,).sort(),).toEqual(["options", "retries", "tags",],);
    }

    const wrongObject = buildPluginConfigPayload(
      [{ key: "options", type: "object", required: false, writeOnly: false, hasDefault: false, control: "json", },],
      {},
      { options: "[]", },
    );

    expect(wrongObject.ok,).toBe(false,);
  });
});

describe("pluginState config editor", () => {
  test("openPluginConfig GETs config and form into editor state", async () => {
    mockFetch(200, {
      config: { endpoint: "https://api.example", apiKey: "[REDACTED]", enabled: true, },
      form: FORM,
    },);

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);

    expect(calls[0]!.url,).toBe("/api/v1/plugins/sample/config",);
    expect(calls[0]!.opts.allowNon2xx,).toBe(true,);
    expect(ctx.editingPluginConfig,).toBe("sample",);
    expect(ctx.loadingPluginConfig,).toBe(false,);
    expect(ctx.pluginConfigForm,).toHaveLength(6,);
    expect(ctx.pluginConfigValues.endpoint,).toBe("https://api.example",);
    expect(ctx.pluginConfigValues.apiKey,).toBe("",);
    expect(ctx.pluginConfigExisting.apiKey,).toBe(true,);
    expect(ctx.pluginConfigExisting.retries,).toBe(false,);
  });

  test("openPluginConfig surfaces load errors inline", async () => {
    mockFetch(404, { error: "Plugin not found", },);
    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "missing",);

    expect(ctx.pluginConfigError,).toBe("Plugin not found",);
    expect(ctx.loadingPluginConfig,).toBe(false,);
    expect(ctx.pluginConfigForm,).toHaveLength(0,);
  });

  test("savePluginConfig PUTs the edited object and refreshes from the redacted response", async () => {
    let putBody: unknown = null;
    handler = async (_url, opts,) => {
      if (opts?.method === "PUT") {
        putBody = JSON.parse(String(opts.body,),);
        return Response.json({
          config: { endpoint: "https://new.example", apiKey: "[REDACTED]", retries: 4, },
        },);
      }

      return Response.json({
        config: { endpoint: "https://old.example", apiKey: "[REDACTED]", retries: 2, },
        form: FORM,
      },);
    };

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    pluginState.setPluginConfigValue!.call(ctx, "endpoint", "https://new.example",);
    pluginState.setPluginConfigValue!.call(ctx, "retries", "4",);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(calls[1]!.url,).toBe("/api/v1/plugins/sample/config",);
    expect(calls[1]!.opts.method,).toBe("PUT",);
    expect(calls[1]!.opts.allowNon2xx,).toBe(true,);
    expect(putBody,).toEqual({
      endpoint: "https://new.example",
      retries: 4,
    },);

    expect(ctx.savingPluginConfig,).toBe(false,);
    expect(ctx.pluginConfigValues.endpoint,).toBe("https://new.example",);
    expect(ctx.pluginConfigValues.retries,).toBe("4",);
    expect(ctx.pluginConfigValues.apiKey,).toBe("",);
    expect(ctx.pluginConfigExisting.apiKey,).toBe(true,);
    expect(toasts[0]?.type,).toBe("success",);
  });

  test("savePluginConfig sends a re-entered secret and clears the password input", async () => {
    let putBody: Record<string, unknown> = {};
    handler = async (_url, opts,) => {
      if (opts?.method === "PUT") {
        putBody = JSON.parse(String(opts.body,),) as Record<string, unknown>;
        return Response.json({
          config: { endpoint: "https://api.example", apiKey: "[REDACTED]", },
        },);
      }

      return Response.json({
        config: { endpoint: "https://api.example", apiKey: "[REDACTED]", },
        form: FORM,
      },);
    };

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    pluginState.setPluginConfigValue!.call(ctx, "apiKey", "fresh-secret",);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(putBody.endpoint,).toBe("https://api.example",);
    expect(putBody.apiKey,).toBe("fresh-secret",);
    expect(ctx.pluginConfigValues.apiKey,).toBe("",);
    expect(ctx.pluginConfigExisting.apiKey,).toBe(true,);
  });

  test("savePluginConfig surfaces 400 validation errors inline and keeps the editor open", async () => {
    handler = async (_url, opts,) => {
      if (opts?.method === "PUT") {
        return Response.json({ error: "Plugin config missing required field: endpoint", }, { status: 400, },);
      }

      return Response.json({ config: { endpoint: "https://api.example", apiKey: "[REDACTED]", }, form: FORM, },);
    };

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(ctx.editingPluginConfig,).toBe("sample",);
    expect(ctx.pluginConfigError,).toBe("Plugin config missing required field: endpoint",);
    expect(ctx.savingPluginConfig,).toBe(false,);
    expect(ctx.pluginConfigValues.endpoint,).toBe("https://api.example",);
    expect(toasts[0]?.type,).toBe("error",);
  });

  test("savePluginConfig surfaces 500 server errors inline under throwing apiFetch", async () => {
    handler = async (_url, opts,) => {
      if (opts?.method === "PUT") {
        return Response.json({ error: "Failed to persist plugin config", }, { status: 500, },);
      }

      return Response.json({ config: { endpoint: "https://api.example", apiKey: "[REDACTED]", }, form: FORM, },);
    };

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(calls[1]!.opts.allowNon2xx,).toBe(true,);
    expect(ctx.editingPluginConfig,).toBe("sample",);
    expect(ctx.pluginConfigError,).toBe("Failed to persist plugin config",);
    expect(ctx.savingPluginConfig,).toBe(false,);
    expect(toasts[0],).toEqual({ type: "error", message: "Failed to persist plugin config", },);
  });

  test("savePluginConfig blocks client validation failures before any PUT", async () => {
    mockFetch(200, {
      config: { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      form: FORM,
    },);

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    pluginState.setPluginConfigValue!.call(ctx, "options", "{not-json",);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(calls,).toHaveLength(1,);
    expect(ctx.pluginConfigErrors.options,).toBeTruthy();
    expect(ctx.savingPluginConfig,).toBe(false,);
  });

  test("savePluginConfig blocks a stored redaction marker without sending PUT", async () => {
    mockFetch(200, {
      config: { endpoint: "https://api.example", apiKey: "[REDACTED]", legacySecret: "[REDACTED]", },
      form: FORM,
    },);

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(calls,).toHaveLength(1,);
    expect(ctx.pluginConfigErrors,).toEqual({},);
    expect(ctx.pluginConfigError,).toContain('"legacySecret"',);
    expect(ctx.savingPluginConfig,).toBe(false,);
  });

  test("savePluginConfig blocks a redaction marker inside a JSON field without sending PUT", async () => {
    mockFetch(200, {
      config: { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      form: FORM,
    },);

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    pluginState.setPluginConfigValue!.call(ctx, "options", '{"secret":"[REDACTED]"}',);
    await pluginState.savePluginConfig!.call(ctx,);

    expect(calls,).toHaveLength(1,);
    expect(ctx.pluginConfigErrors.options,).toContain('"options"',);
    expect(ctx.pluginConfigError,).toBe("",);
    expect(ctx.savingPluginConfig,).toBe(false,);
  });

  test("setPluginConfigValue clears that field error and close resets the editor", async () => {
    mockFetch(200, {
      config: { endpoint: "https://api.example", apiKey: "[REDACTED]", },
      form: FORM,
    },);

    const ctx = makeCtx();
    await pluginState.openPluginConfig!.call(ctx, "sample",);
    pluginState.setPluginConfigValue!.call(ctx, "apiKey", "",);
    ctx.pluginConfigErrors = { apiKey: "Required", endpoint: "Required", };
    pluginState.setPluginConfigValue!.call(ctx, "apiKey", "secret",);
    expect(ctx.pluginConfigErrors.apiKey,).toBeUndefined();
    expect(ctx.pluginConfigErrors.endpoint,).toBe("Required",);

    pluginState.closePluginConfig!.call(ctx,);
    expect(ctx.editingPluginConfig,).toBeNull();
    expect(ctx.pluginConfigForm,).toHaveLength(0,);
    expect(ctx.pluginConfigValues,).toEqual({},);
    expect(ctx.pluginConfigError,).toBe("",);
  });
});
