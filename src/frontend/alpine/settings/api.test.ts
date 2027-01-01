// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the settings UI write/read path: account-scoped prefs go through
 * the existing settings API and hydrate back from it, while an anonymous
 * session uses the device store only.
 */
import "../i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import type { LLMProvider, } from "../../../generation/providers/types";
import { api, applyLocalePin, canTestProviderConnection, } from "./api";
import { general, } from "./general";

interface Call {
  url: string;
  body?: string;
}

interface Host {
  theme: string;
  locale: string;
  contentLocale: string;
  enterToSend: boolean;
  autoScroll: boolean;
  inlinePreview: boolean;
  detailLevel: string;
  displayName: string;
  loaded: boolean;
  saving: boolean;
  provider: string;
  model: string;
  maxTokens: number;
  temperature: number;
  apiEndpoint: string;
  apiKey: string;
  locales: unknown[];
  persistSettings(payload: Record<string, unknown>,): Promise<void>;
  loadSettings(): Promise<void>;
}

const globals = globalThis as unknown as Record<string, unknown>;
const originalApiFetch = globals.apiFetch;
const originalLocalStorage = globals.localStorage;
const originalDocument = globals.document;
const originalAlpine = globals.Alpine;
const originalUserId = globals.__USER_ID;
const originalThemes = globals.__THEMES;

let calls: Call[] = [];
let storage = new Map<string, string>();
let links = new Map<string, { disabled: boolean }>();
let settingsResponse: () => Response = () => Response.json({},);

/** Install a minimal Storage backed by a Map. */
function installStorage(): void {
  globals.localStorage = {
    getItem: (key: string,) => storage.get(key,) ?? null,
    setItem: (key: string, value: string,) => void storage.set(key, value,),
    removeItem: (key: string,) => void storage.delete(key,),
  };
}

/** Extra exact-match selector stubs per test (reset in beforeEach). */
let extraSelectors = new Map<string, unknown>();

/** Install a minimal document with theme links the helper can toggle. */
function installDocument(): void {
  globals.document = {
    cookie: "",
    querySelector: (selector: string,) => {
      const match = /^#theme-(.+)$/.exec(selector,);
      if (!match) { return extraSelectors.get(selector,) ?? null; }
      const id = match[1] ?? "";
      let link = links.get(id,);
      if (!link) {
        link = { disabled: true, };
        links.set(id, link,);
      }

      return link;
    },
    body: { classList: { toggle: (_name: string, _on: boolean,) => {}, }, },
  };
}

/** @returns a host composed like the real settings page */
function freshHost(): Host {
  const host = Object.assign(
    {
      theme: "default",
      locale: "en",
      contentLocale: "",
      enterToSend: true,
      autoScroll: true,
      inlinePreview: true,
      detailLevel: "Immersion",
      displayName: "",
      loaded: false,
      saving: false,
      provider: "OpenAI",
      model: "",
      maxTokens: 128_000,
      temperature: 1,
      apiEndpoint: "",
      apiKey: "",
      locales: [],
    },
    api(),
    general(),
  );

  return host as unknown as Host;
}

beforeEach(() => {
  calls = [];
  extraSelectors = new Map<string, unknown>();
  storage = new Map<string, string>();
  links = new Map<string, { disabled: boolean }>();
  settingsResponse = () => Response.json({},);
  globals.__USER_ID = "user-1";
  globals.__THEMES = [{ id: "dark", name: "Dark", },];
  installStorage();
  installDocument();
  globals.apiFetch = (url: string, opts?: RequestInit,) => {
    calls.push({ url, body: typeof opts?.body === "string" ? opts.body : undefined, },);
    return url === "/api/v1/settings" ? settingsResponse() : Response.json({ ok: true, },);
  };
},);

afterEach(() => {
  globals.apiFetch = originalApiFetch;
  globals.localStorage = originalLocalStorage;
  globals.document = originalDocument;
  globals.Alpine = originalAlpine;
  globals.__USER_ID = originalUserId;
  globals.__THEMES = originalThemes;
},);

describe("settings account-scoped persistence", () => {
  test("prefs written through the account API read back on load", async () => {
    const host = freshHost();
    const payload = {
      theme: "dark",
      locale: "de",
      contentLocale: "",
      enterToSend: false,
      autoScroll: false,
      inlinePreview: true,
    };

    await host.persistSettings(payload,);

    const patch = calls.find((c,) => c.url === "/api/v1/users/me/settings");
    expect(patch,).toBeDefined();
    const saved = JSON.parse(patch?.body ?? "{}",) as Record<string, unknown>;
    expect(saved,).toEqual(payload,);

    // Reset local state so the values can only come from the read path.
    host.theme = "default";
    host.locale = "en";
    host.contentLocale = "unset";
    host.enterToSend = true;
    host.autoScroll = true;
    settingsResponse = () => Response.json(saved,);

    await host.loadSettings();

    expect(host.theme,).toBe("dark",);
    expect(host.locale,).toBe("de",);
    expect(host.contentLocale,).toBe("",);
    expect(host.enterToSend,).toBe(false,);
    expect(host.autoScroll,).toBe(false,);
    expect(host.inlinePreview,).toBe(true,);
    expect(links.get("dark",)?.disabled,).toBe(false,);
  });

  test("an anonymous session keeps the prefs on device and skips the account API", async () => {
    globals.__USER_ID = undefined;
    const host = freshHost();

    await host.persistSettings({ theme: "dark", locale: "fr", enterToSend: false, },);

    expect(storage.get("theme-preference",),).toBe("dark",);
    expect(storage.get("locale",),).toBe("fr",);
    expect(calls.some((c,) => c.url === "/api/v1/users/me/settings"),).toBe(false,);
    expect(calls.some((c,) => c.url === "/api/v1/i18n/locale"),).toBe(false,);
  });

  test("a throwing storage backend does not abort the cookie clear", () => {
    globals.localStorage = {
      getItem: () => {
        throw new Error("SecurityError",);
      },
      setItem: () => {
        throw new Error("QuotaExceededError",);
      },
      removeItem: () => {
        throw new Error("SecurityError",);
      },
    };

    expect(() => applyLocalePin("auto",)).not.toThrow();
    expect((globals.document as { cookie: string }).cookie,).toBe(
      "ll_locale=; path=/; SameSite=Lax; max-age=0",
    );

    expect(() => applyLocalePin("fr",)).not.toThrow();
  });
});

describe("settings api write path", () => {
  test("saveApi posts provider payload, clears the key and resets saving", async () => {
    const host = freshHost() as unknown as Record<string, unknown> & {
      saveApi(): Promise<void>;
      persistSettings(payload: Record<string, unknown>,): Promise<void>;
    };

    host.provider = "Custom";
    host.model = "m1";
    host.maxTokens = 4096;
    host.temperature = 0.5;
    host.apiEndpoint = "https://example.com";
    host.apiKey = "secret";

    await host.saveApi();

    const patch = calls.find((c,) => c.url === "/api/v1/users/me/settings");
    expect(patch,).toBeDefined();
    const saved = JSON.parse(patch?.body ?? "{}",) as Record<string, unknown>;
    expect(saved.provider,).toBe("Custom",);
    expect(saved.apiEndpoint,).toBe("https://example.com",);
    expect(saved.apiKey,).toBe("secret",);
    expect(host.apiKey,).toBe("",);
    expect(host.saving,).toBe(false,);
  });

  test("saveApi omits empty endpoint and key", async () => {
    const host = freshHost() as unknown as Record<string, unknown> & {
      saveApi(): Promise<void>;
    };

    await host.saveApi();

    const patch = calls.find((c,) => c.url === "/api/v1/users/me/settings");
    const saved = JSON.parse(patch?.body ?? "{}",) as Record<string, unknown>;
    expect("apiEndpoint" in saved,).toBe(false,);
    expect("apiKey" in saved,).toBe(false,);
    expect(host.saving,).toBe(false,);
  });

  test("testConnection posts provider/model and surfaces success", async () => {
    const host = freshHost() as unknown as {
      provider: string;
      model: string;
      apiTestNotice: string;
      apiTestOk: boolean;
      testConnection(): Promise<void>;
    };

    host.provider = "OpenAI";
    host.model = "gpt-test";

    await host.testConnection();

    const call = calls.find((c,) => c.url === "/api/v1/generation/test-connection");
    expect(call,).toBeDefined();
    const body = JSON.parse(call?.body ?? "{}",) as Record<string, unknown>;
    expect(body.provider,).toBe("OpenAI",);
    expect(body.model,).toBe("gpt-test",);
    expect(host.apiTestOk,).toBe(true,);
    expect(host.apiTestNotice.length > 0,).toBe(true,);
  });

  test("testConnection blocks when provider is missing", async () => {
    const host = freshHost() as unknown as {
      provider: string;
      apiTestNotice: string;
      apiTestOk: boolean;
      testConnection(): Promise<void>;
    };

    host.provider = "";

    await host.testConnection();

    expect(calls.some((c,) => c.url === "/api/v1/generation/test-connection"),).toBe(false,);
    expect(host.apiTestOk,).toBe(false,);
    expect(host.apiTestNotice,).toContain("Select a provider",);
  });

  test("testConnection allows Custom provider and surfaces server error", async () => {
    globals.apiFetch = (_url: string, _opts?: RequestInit,) =>
      Promise.resolve(Response.json({ ok: false, status: "error", error: "No Custom API endpoint configured.", },),);

    const host = freshHost() as unknown as {
      provider: string;
      model: string;
      apiTestNotice: string;
      apiTestOk: boolean;
      testConnection(): Promise<void>;
    };

    host.provider = "Custom";
    host.model = "";

    await host.testConnection();

    expect(host.apiTestOk,).toBe(false,);
    expect(host.apiTestNotice,).toContain("No Custom API endpoint configured.",);
  });

  test("testConnection surfaces thrown errors without rejecting", async () => {
    globals.apiFetch = () => {
      throw new Error("boom",);
    };

    const host = freshHost() as unknown as {
      provider: string;
      apiTestNotice: string;
      apiTestOk: boolean;
      testConnection(): Promise<void>;
    };

    host.provider = "OpenAI";

    await host.testConnection();
    expect(host.apiTestOk,).toBe(false,);
    expect(host.apiTestNotice.length > 0,).toBe(true,);
  });

  test("testConnection posts the selected provider and model — the body the live handler requires", async () => {
    const host = freshHost() as unknown as {
      provider: string;
      model: string;
      testConnection(): Promise<void>;
    };

    host.provider = "settings-contract-provider";
    host.model = "contract-model";

    let sent: { url: string; opts?: RequestInit } | undefined;
    globals.apiFetch = (url: string, opts?: RequestInit,) => {
      sent = { url, opts, };
      return Promise.resolve(Response.json({ ok: true, },),);
    };

    await host.testConnection();

    expect(sent?.url,).toBe("/api/v1/generation/test-connection",);
    expect(sent?.opts?.method,).toBe("POST",);
    const raw = sent?.opts?.body;
    expect(typeof raw,).toBe("string",);
    const body = JSON.parse(typeof raw === "string" ? raw : "",) as Record<string, unknown>;
    expect(body,).toEqual({ provider: "settings-contract-provider", model: "contract-model", },);

    // Round-trip the exact payload through the live handler. Before the fix the
    // request carried no body and the handler answered 400 "provider is required".
    const { handleTestConnection, } = await import("../../../generation/generation-routes/test-connection");
    const { registerProvider, unregisterProvider, } = await import("../../../generation/providers/registry");
    registerProvider("settings-contract-provider", {
      capabilities: { streaming: false, tools: false, vision: false, thinking: false, },
      healthCheck: async () => ({ status: "ok" as const, model: "contract-model", latencyMs: 1, }),
    } as unknown as LLMProvider,);

    try {
      const config = {
        generation: {
          defaultProvider: "settings-contract-provider",
          defaultModels: {},
          providers: { openaiCompatible: [], },
        },
        byoKey: { enabled: false, },
      } as unknown as Config;

      const db = {
        selectFrom: () => ({
          select: () => ({ where: () => ({ executeTakeFirst: async () => undefined, }), }),
          selectAll: () => ({ where: () => ({ where: () => ({ executeTakeFirst: async () => undefined, }), }), }),
        }),
      } as unknown as Kysely<DB>;

      const res = await handleTestConnection(body, config, "user-1", db,);
      expect(res.status,).toBe(200,);
      expect(await res.json(),).toMatchObject({ ok: true, status: "ok", model: "contract-model", },);
    } finally {
      unregisterProvider("settings-contract-provider",);
    }
  });

  test("testConnection probes Custom and unknown providers through the server", async () => {
    const host = freshHost() as unknown as {
      provider: string;
      providerList: { name: string; label: string; status: string }[];
      apiTestNotice: string;
      apiTestOk: boolean;
      testConnection(): Promise<void>;
    };

    let called = 0;
    globals.apiFetch = () => {
      called += 1;
      return Promise.resolve(Response.json({ ok: true, status: "ok", },),);
    };

    host.provider = "Custom";
    await host.testConnection();
    expect(called,).toBe(1,);
    expect(host.apiTestOk,).toBe(true,);

    host.provider = "BYOK-only";
    host.providerList = [{ name: "OpenAI", label: "OpenAI", status: "healthy", },];
    await host.testConnection();
    expect(called,).toBe(2,);

    host.provider = "OpenAI";
    await host.testConnection();
    expect(called,).toBe(3,);
  });

  test("canTestProviderConnection blocks Custom and unknown server providers", () => {
    expect(canTestProviderConnection("Custom", [],),).toBe(false,);
    expect(canTestProviderConnection("OpenAI", [{ name: "OpenAI", label: "OpenAI", status: "healthy", },],),)
      .toBe(true,);

    expect(canTestProviderConnection("BYOK-only", [{ name: "OpenAI", label: "OpenAI", status: "healthy", },],),)
      .toBe(false,);

    expect(canTestProviderConnection("OpenAI", [],),).toBe(true,);
    expect(canTestProviderConnection("OpenAI", undefined,),).toBe(true,);
  });

  test("persistSettings with a displayName also updates the profile", async () => {
    const host = freshHost() as unknown as {
      persistSettings(payload: Record<string, unknown>,): Promise<void>;
    };

    await host.persistSettings({ theme: "dark", displayName: "Aria", },);

    const profile = calls.find((c,) => c.url === "/api/v1/users/me");
    expect(profile,).toBeDefined();
    expect(JSON.parse(profile?.body ?? "{}",),).toEqual({ displayName: "Aria", },);
  });

  test("persistSettings with a locale patches i18n and notifies the app", async () => {
    const locales: string[] = [];
    globals.Alpine = {
      $data: () => ({ setLocale: (locale: string,) => void locales.push(locale,), }),
    };

    extraSelectors.set("[x-data]", {},);
    const host = freshHost() as unknown as {
      persistSettings(payload: Record<string, unknown>,): Promise<void>;
    };

    await host.persistSettings({ locale: "de", },);

    expect(calls.some((c,) => c.url === "/api/v1/i18n/locale"),).toBe(true,);
    expect(locales,).toEqual(["de",],);
  });

  test("persistSettings with auto clears the locale pin and skips the i18n patch", async () => {
    storage.set("locale", "de",);
    const host = freshHost() as unknown as {
      persistSettings(payload: Record<string, unknown>,): Promise<void>;
    };

    await host.persistSettings({ locale: "auto", },);

    expect(storage.has("locale",),).toBe(false,);
    expect((globals.document as { cookie: string }).cookie,).toBe(
      "ll_locale=; path=/; SameSite=Lax; max-age=0",
    );

    expect(calls.some((c,) => c.url === "/api/v1/i18n/locale"),).toBe(false,);
    expect(calls.some((c,) => c.url === "/api/v1/users/me/settings"),).toBe(true,);
  });

  test("persistSettings resolves when the account API throws", async () => {
    globals.apiFetch = () => {
      throw new Error("offline",);
    };

    const host = freshHost() as unknown as {
      persistSettings(payload: Record<string, unknown>,): Promise<void>;
    };

    await host.persistSettings({ theme: "dark", },);
    expect(storage.get("theme-preference",),).toBe("dark",);
  });

  test("clearApiKey empties the key", () => {
    const host = freshHost() as unknown as { apiKey: string; clearApiKey(): void };
    host.apiKey = "secret";
    host.clearApiKey();
    expect(host.apiKey,).toBe("",);
  });

  test("onProviderChange toggles the endpoint group for Custom", () => {
    const group = { style: { display: "none", }, };
    extraSelectors.set("#api-endpoint-group", group,);
    const host = freshHost() as unknown as { provider: string; onProviderChange(): void };

    host.provider = "Custom";
    host.onProviderChange();
    expect(group.style.display,).toBe("",);

    host.provider = "OpenAI";
    host.onProviderChange();
    expect(group.style.display,).toBe("none",);

    extraSelectors.delete("#api-endpoint-group",);
    host.onProviderChange();
  });

  test("onTempInput mirrors the temperature into the label", () => {
    const label = { textContent: "", };
    extraSelectors.set("#temp-value", label,);
    const host = freshHost() as unknown as { temperature: number; onTempInput(): void };

    host.temperature = 0.7;
    host.onTempInput();
    expect(label.textContent,).toBe("0.7",);

    extraSelectors.delete("#temp-value",);
    host.onTempInput();
  });
});

describe("applyLocalePin", () => {
  test("auto removes the localStorage pin and expires the cookie", () => {
    storage.set("locale", "de",);
    (globals.document as { cookie: string }).cookie = "ll_locale=de; path=/";

    applyLocalePin("auto",);

    expect(storage.has("locale",),).toBe(false,);
    expect((globals.document as { cookie: string }).cookie,).toBe(
      "ll_locale=; path=/; SameSite=Lax; max-age=0",
    );
  });

  test("explicit locale pins localStorage and leaves the cookie untouched", () => {
    (globals.document as { cookie: string }).cookie = "ll_locale=de; path=/";

    applyLocalePin("fr",);

    expect(storage.get("locale",),).toBe("fr",);
    expect((globals.document as { cookie: string }).cookie,).toBe("ll_locale=de; path=/",);
  });
});
