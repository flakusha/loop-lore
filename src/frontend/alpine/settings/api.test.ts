// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the settings UI write/read path: account-scoped prefs go through
 * the existing settings API and hydrate back from it, while an anonymous
 * session uses the device store only.
 */
import "../i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { api, } from "./api";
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
  };
}

/** Install a minimal document with theme links the helper can toggle. */
function installDocument(): void {
  globals.document = {
    querySelector: (selector: string,) => {
      const match = /^#theme-(.+)$/.exec(selector,);
      if (!match) { return null; }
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
});
