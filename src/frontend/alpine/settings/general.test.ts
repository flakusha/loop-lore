// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the settings "general" Alpine mixin (src/frontend/alpine/settings/general.ts).
 *
 * The mixin talks to the server through the ambient `apiFetch` global and
 * reads preferences through `storageGet` (localStorage). bun has no DOM and
 * no localStorage, so the globals are stubbed per test — same convention as
 * admin-import-wizard.test.ts.
 */
import "../i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { describeOrSkip, } from "../../../test-utils/isolate-only";
import { t, } from "../i18n";
import { general, } from "./general";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;

interface Consent {
  nsfwEnabled: boolean;
  maxRating: string;
  accessStatus: string;
  shadowNsfw: boolean;
  nsfwBlurMedia: boolean;
  blockReason: string | null;
}

interface Host {
  theme: string;
  locale: string;
  contentLocale: string;
  enterToSend: boolean;
  autoScroll: boolean;
  inlinePreview: boolean;
  localInferenceOptIn: boolean;
  detailLevel: string;
  temperature: number;
  locales: { id: string; name: string; nativeName: string; direction: string }[];
  providerList: { name: string; label: string; status: string }[];
  providerListNotice: string;
  displayName: string;
  birthDate: string;
  confirmDeleteText: string;
  loaded: boolean;
  nsfwConsent: Consent | null;
  persistedPayloads: Record<string, unknown>[];
  pendingRestartLoads: number;
  persistSettings(payload: Record<string, unknown>,): Promise<void>;
  loadPendingRestart(): Promise<void>;
  quotaStateLoads: number;
  loadQuotaState(): Promise<void>;
  init(): Promise<void>;
  loadLocales(): Promise<void>;
  loadSettings(): Promise<void>;
  loadProviders(): Promise<void>;
  loadNsfwConsent(): Promise<void>;
  nsfwRestrictionText(): string;
  onNsfwBlurChange(): Promise<void>;
  saveNsfwPrefs(patch: { nsfwEnabled?: boolean; maxRating?: string; nsfwBlurMedia?: boolean },): Promise<void>;
  onNsfwEnabledChange(): Promise<void>;
  onNsfwMaxRatingChange(): Promise<void>;
  saveGeneral(): Promise<void>;
  onLocaleChange(): Promise<void>;
  exportAllData(): Promise<void>;
  importChats(event: Event,): Promise<void>;
  onConfirmDeleteInput(): void;
  deleteAllData(): Promise<void>;
}

interface Call {
  url: string;
  opts?: RequestInit;
}

const globals = globalThis as unknown as Record<string, unknown>;
const originalApiFetch = globals.apiFetch;
const originalShowToast = globals.showToast;
const originalT = globals.t;
const originalConfirm = globalThis.confirm;
const originalDocument = globalThis.document;
const originalLocation = globalThis.location;
const originalLocalStorage = globalThis.localStorage;
const originalUserId = globalThis.__USER_ID;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

let calls: Call[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];
let confirmResult = true;
let confirmMessages: string[] = [];
let storage = new Map<string, string>();
let reloads = 0;
let clickedAnchors: { href: string; download: string }[] = [];
let appendedElements: unknown[] = [];
let deleteButton: { disabled: boolean } | null = null;

/**
 * A fake Storage backed by a Map — bun ships no localStorage.
 */
function installStorage(): void {
  globals.localStorage = {
    getItem: (key: string,) => storage.get(key,) ?? null,
    setItem: (key: string, value: string,) => void storage.set(key, String(value,),),
    removeItem: (key: string,) => void storage.delete(key,),
    clear: () => storage.clear(),
    key: () => null,
    length: 0,
  };
}

/**
 * A fake Document with just the surface the mixin touches.
 */
function installDocument(): void {
  globals.document = {
    cookie: "",
    querySelector: (selector: string,) => (selector === "#delete-all-btn" ? deleteButton : null),
    createElement: (tag: string,) => {
      if (tag !== "a") { return { click: () => {}, }; }
      const anchor = {
        href: "",
        download: "",
        click: () => {
          clickedAnchors.push({ href: anchor.href, download: anchor.download, },);
        },
        remove: () => {},
      };

      return anchor;
    },
    body: {
      append: (el: unknown,) => void appendedElements.push(el,),
      classList: { toggle: (_name: string, _on: boolean,) => {}, },
    },
  };
}

function freshHost(): Host {
  const host: Host = {
    theme: "default",
    locale: "auto",
    contentLocale: "",
    enterToSend: true,
    autoScroll: true,
    inlinePreview: true,
    localInferenceOptIn: false,
    detailLevel: "Immersion",
    temperature: 1,
    locales: [],
    providerList: [],
    providerListNotice: "",
    displayName: "",
    birthDate: "",
    confirmDeleteText: "",
    loaded: false,
    nsfwConsent: null,
    persistedPayloads: [],
    pendingRestartLoads: 0,
    persistSettings: async (payload: Record<string, unknown>,) => {
      host.persistedPayloads.push(payload,);
    },
    loadPendingRestart: async () => {
      host.pendingRestartLoads += 1;
    },
    quotaStateLoads: 0,
    loadQuotaState: async () => {
      host.quotaStateLoads += 1;
    },
    init: async () => {},
    loadLocales: async () => {},
    loadSettings: async () => {},
    loadProviders: async () => {},
    loadNsfwConsent: async () => {},
    nsfwRestrictionText: () => "",
    onNsfwBlurChange: async () => {},
    saveNsfwPrefs: async () => {},
    onNsfwEnabledChange: async () => {},
    onNsfwMaxRatingChange: async () => {},
    saveGeneral: async () => {},
    onLocaleChange: async () => {},
    exportAllData: async () => {},
    importChats: async () => {},
    onConfirmDeleteInput: () => {},
    deleteAllData: async () => {},
  };

  // The mixin's own methods replace the placeholder stubs above.
  Object.assign(host, general(),);
  return host;
}

/** Run the explicit load action with the sibling loaders stubbed out. */
async function initHost(host: Host,): Promise<void> {
  host.loadLocales = async () => {};
  host.loadProviders = async () => {};
  host.loadNsfwConsent = async () => {};
  host.loadPendingRestart = async () => {};
  host.loadQuotaState = async () => {};
  await host.init();
}

beforeEach(() => {
  calls = [];
  toasts = [];
  confirmResult = true;
  confirmMessages = [];
  storage = new Map<string, string>();
  reloads = 0;
  clickedAnchors = [];
  appendedElements = [];
  deleteButton = null;
  handler = async () => Response.json({},);

  globals.apiFetch = (url: string, opts?: RequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  globals.showToast = (type: string, message: string,) => {
    toasts.push({ type, message, },);
  };

  globals.t = t;
  globalThis.confirm = (message?: string,) => {
    confirmMessages.push(message ?? "",);
    return confirmResult;
  };

  globals.location = {
    reload: () => {
      reloads += 1;
    },
  };

  globalThis.__USER_ID = undefined;

  installStorage();
  installDocument();

  URL.createObjectURL = () => "blob:settings-export";
  URL.revokeObjectURL = () => {};
},);

afterEach(() => {
  globals.apiFetch = originalApiFetch;
  globals.showToast = originalShowToast;
  globals.t = originalT;
  globalThis.confirm = originalConfirm;
  globalThis.document = originalDocument;
  globalThis.location = originalLocation;
  globalThis.localStorage = originalLocalStorage;
  globalThis.__USER_ID = originalUserId;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
},);

// ── init ─────────────────────────────────────────────────────────────

describe("settings general init", () => {
  test("restores the six persisted preferences from localStorage", async () => {
    storage.set("theme-preference", "no-icons",);
    storage.set("locale", "fr",);
    storage.set("chat-enter-to-send", "0",);
    storage.set("chat-auto-scroll", "0",);
    storage.set("chat-inline-preview", "1",);
    storage.set("chat-detail-level", "Explicit",);

    const host = freshHost();
    await host.init();

    expect(host.theme,).toBe("no-icons",);
    expect(host.locale,).toBe("fr",);
    expect(host.enterToSend,).toBe(false,);
    expect(host.autoScroll,).toBe(false,);
    expect(host.inlinePreview,).toBe(true,);
    expect(host.detailLevel,).toBe("Explicit",);
  });

  test("keeps the defaults when nothing is persisted", async () => {
    const host = freshHost();
    await host.init();

    expect(host.theme,).toBe("default",);
    expect(host.locale,).toBe("auto",);
    expect(host.enterToSend,).toBe(true,);
    expect(host.autoScroll,).toBe(true,);
    expect(host.inlinePreview,).toBe(true,);
    expect(host.detailLevel,).toBe("Immersion",);
  });

  test('an explicit "0" turns a boolean preference off', async () => {
    storage.set("chat-enter-to-send", "0",);
    storage.set("chat-auto-scroll", "0",);
    storage.set("chat-inline-preview", "0",);

    const host = freshHost();
    await host.init();

    expect(host.enterToSend,).toBe(false,);
    expect(host.autoScroll,).toBe(false,);
    expect(host.inlinePreview,).toBe(false,);
  });

  test("mirrors the local-inference opt-in flag", async () => {
    const host = freshHost();
    await host.init();
    expect(host.localInferenceOptIn,).toBe(false,);

    storage.set("local-inference-optin", "1",);
    const optedIn = freshHost();
    await optedIn.init();
    expect(optedIn.localInferenceOptIn,).toBe(true,);
  });

  test("loads locales, providers, settings, consent and the restart banner", async () => {
    handler = async (url: string,) => {
      if (url === "/api/v1/i18n/locales") { return Response.json({ locales: [{ id: "en", },], },); }
      if (url === "/api/v1/providers") { return Response.json({ providers: [], },); }
      if (url === "/api/v1/settings") { return Response.json({ displayName: "Ada", },); }
      return Response.json({},);
    };

    const host = freshHost();
    await host.init();

    const urls = calls.map((c,) => c.url);
    expect(urls,).toContain("/api/v1/i18n/locales",);
    expect(urls,).toContain("/api/v1/providers",);
    expect(urls,).toContain("/api/v1/settings",);
    expect(host.pendingRestartLoads,).toBe(1,);
    expect(host.quotaStateLoads,).toBe(1,);
  });

  test("an account ignores device-local prefs in favour of server settings", async () => {
    globalThis.__USER_ID = "user-1";
    storage.set("theme-preference", "no-icons",);
    storage.set("locale", "fr",);
    storage.set("chat-enter-to-send", "0",);
    handler = async (url: string,) => {
      if (url === "/api/v1/settings") {
        return Response.json({ theme: "dark", locale: "de", enterToSend: true, },);
      }

      return Response.json({},);
    };

    const host = freshHost();
    host.loadLocales = async () => {};
    host.loadProviders = async () => {};
    host.loadNsfwConsent = async () => {};
    host.loadPendingRestart = async () => {};
    host.loadQuotaState = async () => {};

    await host.init();

    expect(host.theme,).toBe("dark",);
    expect(host.locale,).toBe("de",);
    expect(host.enterToSend,).toBe(true,);
  });
});

// ── loadLocales ──────────────────────────────────────────────────────

describe("settings general loadLocales", () => {
  test("uses the locales the server returns", async () => {
    handler = async () =>
      Response.json({
        locales: [{ id: "en", name: "English", nativeName: "English", direction: "ltr", },],
      },);

    const host = freshHost();
    await host.loadLocales();

    expect(host.locales.length,).toBe(1,);
    expect(host.locales[0]?.id,).toBe("en",);
  });

  test("falls back to the built-in locale list when the request throws", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const host = freshHost();
    await host.loadLocales();

    expect(host.locales.length,).toBe(10,);
    expect(host.locales[0]?.id,).toBe("en",);
    expect(host.locales.map((l,) => l.id),).toContain("ru",);
    const arabic = host.locales.find((l,) => l.id === "ar");
    expect(arabic?.direction,).toBe("rtl",);
    expect(arabic?.nativeName,).toBe("العربية",);
  });

  test("leaves the locale list untouched when the server answers with an error", async () => {
    handler = async () => new Response("nope", { status: 500, },);

    const host = freshHost();
    host.locales = [{ id: "de", name: "German", nativeName: "Deutsch", direction: "ltr", },];
    await host.loadLocales();

    expect(host.locales.length,).toBe(1,);
    expect(host.locales[0]?.id,).toBe("de",);
  });
});

// ── loadSettings ─────────────────────────────────────────────────────

describe("settings general loadSettings", () => {
  test("applies the stored settings", async () => {
    handler = async () =>
      Response.json({
        displayName: "Ada",
        birthDate: "1990-01-02",
        theme: "no-icons",
        locale: "de",
        provider: "Local",
        apiEndpoint: "http://localhost:1234",
        model: "gpt",
        maxTokens: 4096,
        detailLevel: "Explicit",
        temperature: 0.4,
      },);

    const host = freshHost();
    await host.loadSettings();

    expect(host.displayName,).toBe("Ada",);
    expect(host.birthDate,).toBe("1990-01-02",);
    expect(host.theme,).toBe("no-icons",);
    expect(host.locale,).toBe("de",);
    expect(host.detailLevel,).toBe("Explicit",);
    expect(host.temperature,).toBe(0.4,);
    expect(host.loaded,).toBe(true,);
  });

  test("only trusts real booleans for the chat flags", async () => {
    handler = async () =>
      Response.json({
        enterToSend: "false",
        autoScroll: false,
        inlinePreview: true,
      },);

    const host = freshHost();
    host.enterToSend = true;
    await host.loadSettings();

    expect(host.enterToSend,).toBe(true,);
    expect(host.autoScroll,).toBe(false,);
    expect(host.inlinePreview,).toBe(true,);
  });

  test("marks the settings as loaded even when the request fails", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const host = freshHost();
    await host.loadSettings();

    expect(host.loaded,).toBe(true,);
    expect(host.displayName,).toBe("",);
  });

  test("hydrates false and empty-string preferences from the account", async () => {
    handler = async () =>
      Response.json({
        theme: "dark",
        contentLocale: "",
        enterToSend: false,
        autoScroll: false,
        inlinePreview: false,
      },);

    const host = freshHost();
    await host.loadSettings();

    expect(host.theme,).toBe("dark",);
    expect(host.contentLocale,).toBe("",);
    expect(host.enterToSend,).toBe(false,);
    expect(host.autoScroll,).toBe(false,);
    expect(host.inlinePreview,).toBe(false,);
  });

  test("auto stored locale maps to auto", async () => {
    handler = async () => Response.json({ locale: "auto", },);
    const host = freshHost();
    host.locale = "de";
    await host.loadSettings();
    expect(host.locale,).toBe("auto",);

    handler = async () => Response.json({},);
    const fresh = freshHost();
    await fresh.loadSettings();
    expect(fresh.locale,).toBe("auto",);
  });

  test("stored auto clears a stale cookie and localStorage pin", async () => {
    globals.__USER_ID = "user-1";
    handler = async () => Response.json({ locale: "auto", },);
    storage.set("locale", "de",);
    globals.document = { ...(globals.document as Record<string, unknown>), cookie: "ll_locale=de; path=/", };
    const host = freshHost();
    host.locale = "de";

    await initHost(host,);

    expect(host.locale,).toBe("auto",);
    expect(storage.has("locale",),).toBe(false,);
    expect(globals.document,).toMatchObject({
      cookie: "ll_locale=; path=/; SameSite=Lax; max-age=0",
    },);
  });

  test("unsupported stored locale maps to auto and clears the device pin", async () => {
    globals.__USER_ID = "user-1";
    handler = async () => Response.json({ locale: "xx", },);
    storage.set("locale", "fr",);
    globals.document = { ...(globals.document as Record<string, unknown>), cookie: "ll_locale=fr; path=/", };
    const host = freshHost();

    await initHost(host,);

    expect(host.locale,).toBe("auto",);
    expect(storage.has("locale",),).toBe(false,);
  });

  test("an account with no locale key clears a stale device pin", async () => {
    globals.__USER_ID = "user-1";
    handler = async () => Response.json({ displayName: "Ada", },);
    storage.set("locale", "de",);
    globals.document = { ...(globals.document as Record<string, unknown>), cookie: "ll_locale=de; path=/", };
    const host = freshHost();

    await initHost(host,);

    expect(host.locale,).toBe("auto",);
    expect(storage.has("locale",),).toBe(false,);
    expect(globals.document,).toMatchObject({
      cookie: "ll_locale=; path=/; SameSite=Lax; max-age=0",
    },);
  });

  test("only a successful settings read clears the device pin", async () => {
    globals.__USER_ID = "user-1";
    storage.set("locale", "de",);
    globals.document = { ...(globals.document as Record<string, unknown>), cookie: "ll_locale=de; path=/", };
    const host = freshHost();

    handler = async () => new Response(null, { status: 500, },);
    await initHost(host,);

    expect(host.locale,).toBe("auto",);
    expect(storage.get("locale",),).toBe("de",);
    expect(globals.document,).toMatchObject({ cookie: "ll_locale=de; path=/", },);

    handler = async () => Response.json({ locale: "auto", },);
    await initHost(host,);

    expect(host.locale,).toBe("auto",);
    expect(storage.has("locale",),).toBe(false,);
    expect(globals.document,).toMatchObject({
      cookie: "ll_locale=; path=/; SameSite=Lax; max-age=0",
    },);
  });

  test("an anonymous session keeps its device locale pin when the blob has no locale key", async () => {
    handler = async () => Response.json({ displayName: "Ada", },);
    storage.set("locale", "de",);
    globals.document = { ...(globals.document as Record<string, unknown>), cookie: "ll_locale=de; path=/", };
    const host = freshHost();
    host.locale = "de";

    await initHost(host,);

    expect(host.locale,).toBe("de",);
    expect(storage.get("locale",),).toBe("de",);
    expect(globals.document,).toMatchObject({ cookie: "ll_locale=de; path=/", },);
  });
});

// ── loadProviders ────────────────────────────────────────────────────

describe("settings general loadProviders", () => {
  test("keeps only the healthy providers", async () => {
    handler = async () =>
      Response.json({
        providers: [
          { name: "ok", label: "OK", status: "healthy", },
          { name: "down", label: "Down", status: "unhealthy", },
          { name: "unknown", label: "Unknown", status: "unknown", },
        ],
      },);

    const host = freshHost();
    await host.loadProviders();

    expect(host.providerList.length,).toBe(1,);
    expect(host.providerList[0]?.name,).toBe("ok",);
  });

  test("an empty provider list is stored as an empty list", async () => {
    handler = async () => Response.json({},);

    const host = freshHost();
    await host.loadProviders();

    expect(host.providerList,).toEqual([],);
  });

  test("reports the admin-only refusal instead of silently emptying the list", async () => {
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 403",), { status: 403, body: "forbidden", },),);

    const host = freshHost();
    await host.loadProviders();

    expect(host.providerList,).toEqual([],);
    expect(host.providerListNotice,).toBe("common.providerListAdminOnly",);
  });
});

// ── loadNsfwConsent ──────────────────────────────────────────────────

describe("settings general loadNsfwConsent", () => {
  test("does nothing without a signed-in user", async () => {
    const host = freshHost();
    await host.loadNsfwConsent();

    expect(calls.length,).toBe(0,);
    expect(host.nsfwConsent,).toBeNull();
  });

  test("loads the consent state of the signed-in user", async () => {
    globalThis.__USER_ID = "user-1";
    handler = async () =>
      Response.json({
        data: {
          nsfwEnabled: true,
          maxRating: "pg13",
          accessStatus: "blocked",
          shadowNsfw: true,
          nsfwBlurMedia: true,
          blockReason: "policy",
        },
      },);

    const host = freshHost();
    await host.loadNsfwConsent();

    expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/preferences/user-1",);
    expect(host.nsfwConsent?.nsfwEnabled,).toBe(true,);
    expect(host.nsfwConsent?.maxRating,).toBe("pg13",);
    expect(host.nsfwConsent?.accessStatus,).toBe("blocked",);
    expect(host.nsfwConsent?.shadowNsfw,).toBe(true,);
    expect(host.nsfwConsent?.nsfwBlurMedia,).toBe(true,);
    expect(host.nsfwConsent?.blockReason,).toBe("policy",);
  });

  test("encodes the user id in the request path", async () => {
    globalThis.__USER_ID = "a b";
    handler = async () => Response.json({ data: {}, },);

    const host = freshHost();
    await host.loadNsfwConsent();

    expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/preferences/a%20b",);
  });

  test("falls back to safe defaults for missing or wrongly typed fields", async () => {
    globalThis.__USER_ID = "user-1";
    handler = async () => Response.json({ data: { nsfwEnabled: "yes", maxRating: 7, shadowNsfw: 1, }, },);

    const host = freshHost();
    await host.loadNsfwConsent();

    expect(host.nsfwConsent?.nsfwEnabled,).toBe(false,);
    expect(host.nsfwConsent?.maxRating,).toBe("",);
    expect(host.nsfwConsent?.accessStatus,).toBe("clear",);
    expect(host.nsfwConsent?.shadowNsfw,).toBe(false,);
    expect(host.nsfwConsent?.nsfwBlurMedia,).toBe(false,);
    expect(host.nsfwConsent?.blockReason,).toBeNull();
  });

  test("keeps the previous consent when the response carries no data", async () => {
    globalThis.__USER_ID = "user-1";
    handler = async () => Response.json({},);

    const host = freshHost();
    await host.loadNsfwConsent();

    expect(host.nsfwConsent,).toBeNull();
  });
});

// ── onNsfwBlurChange ─────────────────────────────────────────────────

describe("settings general onNsfwBlurChange", () => {
  test("PUTs the flag and mirrors it to localStorage", async () => {
    globalThis.__USER_ID = "user-1";
    installStorage();
    handler = async () => Response.json({ data: {}, },);

    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: true,
      blockReason: null,
    };

    await host.onNsfwBlurChange();

    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/preferences/user-1",);
    expect(calls[0]?.opts?.method,).toBe("PUT",);
    expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ nsfwBlurMedia: true, },);
    expect(storage.get("nsfw-blur-media",),).toBe("1",);
  });

  test("mirrors OFF without contacting the server when signed out", async () => {
    globalThis.__USER_ID = undefined;
    installStorage();

    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    await host.onNsfwBlurChange();

    expect(calls,).toHaveLength(0,);
    expect(storage.get("nsfw-blur-media",),).toBe("0",);
  });

  test("a failing PUT still leaves the mirror written (warn only)", async () => {
    globalThis.__USER_ID = "user-1";
    installStorage();
    handler = async () => new Response("{}", { status: 500, },);

    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: true,
      blockReason: null,
    };

    await host.onNsfwBlurChange();

    expect(calls,).toHaveLength(1,);
    expect(storage.get("nsfw-blur-media",),).toBe("1",);
  });
});

// ── onNsfwEnabledChange / onNsfwMaxRatingChange ─────────────────────

describe("settings general onNsfwEnabledChange", () => {
  test("PUTs the enabled flag", async () => {
    globalThis.__USER_ID = "user-1";
    handler = async () => Response.json({ data: {}, },);

    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: false,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    await host.onNsfwEnabledChange();

    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/preferences/user-1",);
    expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ nsfwEnabled: false, },);
  });
});

describe("settings general onNsfwMaxRatingChange", () => {
  test("PUTs the selected rating", async () => {
    globalThis.__USER_ID = "user-1";
    handler = async () => Response.json({ data: {}, },);

    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "nsfw_moderate",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    await host.onNsfwMaxRatingChange();

    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/preferences/user-1",);
    expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ maxRating: "nsfw_moderate", },);
  });

  test("never sends an empty rating", async () => {
    globalThis.__USER_ID = "user-1";

    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    await host.onNsfwMaxRatingChange();

    expect(calls,).toHaveLength(0,);
  });
});

// ── nsfwRestrictionText ──────────────────────────────────────────────

// ISOLATED-only (nsfwRestrictionText + exportAllData): these tests depend on
// the ambient locale catalog and swap fetch/document per test; a shared-
// process --concurrent run interleaves other files and breaks both.
describeOrSkip("settings general nsfwRestrictionText", () => {
  test("is empty without a consent state", () => {
    const host = freshHost();
    expect(host.nsfwRestrictionText(),).toBe("",);
  });

  test("reports a blocked account", () => {
    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: false,
      maxRating: "",
      accessStatus: "blocked",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    expect(host.nsfwRestrictionText(),).toBe("Blocked",);
  });

  test("reports a banned account", () => {
    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: false,
      maxRating: "",
      accessStatus: "banned",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    expect(host.nsfwRestrictionText(),).toBe("Banned",);
  });

  test("reports a shadow restriction", () => {
    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: true,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    expect(host.nsfwRestrictionText(),).toBe("Shadow-restricted",);
  });

  test("joins several restrictions and appends the block reason", () => {
    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: false,
      maxRating: "",
      accessStatus: "blocked",
      shadowNsfw: true,
      nsfwBlurMedia: false,
      blockReason: "policy",
    };

    expect(host.nsfwRestrictionText(),).toBe("Blocked, Shadow-restricted — policy",);
  });

  test("reports no restriction for a clear account", () => {
    const host = freshHost();
    host.nsfwConsent = {
      nsfwEnabled: true,
      maxRating: "",
      accessStatus: "clear",
      shadowNsfw: false,
      nsfwBlurMedia: false,
      blockReason: null,
    };

    expect(host.nsfwRestrictionText(),).toBe("None",);
  });
},);

// ── saveGeneral ──────────────────────────────────────────────────────

describe("settings general saveGeneral", () => {
  test("persists the general preferences", async () => {
    const host = freshHost();
    host.displayName = "Ada";
    host.birthDate = "1990-01-02";
    host.theme = "no-icons";
    host.locale = "de";

    await host.saveGeneral();

    expect(host.persistedPayloads.length,).toBe(1,);
    expect(host.persistedPayloads[0],).toEqual({
      displayName: "Ada",
      birthDate: "1990-01-02",
      theme: "no-icons",
      locale: "de",
      contentLocale: "",
    },);
  });
});

// ── onLocaleChange ───────────────────────────────────────────────────

describe("settings general onLocaleChange", () => {
  test("saves the choice, sets the cookie and reloads", async () => {
    const host = freshHost();
    host.locale = "fr";

    await host.onLocaleChange();

    expect(host.persistedPayloads[0]?.locale,).toBe("fr",);
    expect((globals.document as { cookie: string }).cookie,).toBe(
      "ll_locale=fr; path=/; SameSite=Lax; max-age=31536000",
    );

    expect(reloads,).toBe(1,);
  });

  test("auto expires the cookie instead of pinning one", async () => {
    const host = freshHost();
    host.locale = "auto";

    await host.onLocaleChange();

    expect(host.persistedPayloads[0]?.locale,).toBe("auto",);
    expect((globals.document as { cookie: string }).cookie,).toBe(
      "ll_locale=; path=/; SameSite=Lax; max-age=0",
    );

    expect(reloads,).toBe(1,);
  });
});

// ── exportAllData ────────────────────────────────────────────────────

describeOrSkip("settings general exportAllData", () => {
  test("downloads the export archive and confirms with a toast", async () => {
    handler = async () => new Response("zip-bytes", { status: 200, },);

    const host = freshHost();
    await host.exportAllData();

    expect(calls[0]?.url,).toBe("/api/v1/settings/export",);
    expect(clickedAnchors.length,).toBe(1,);
    expect(clickedAnchors[0]?.download,).toBe("loop-lore-export.zip",);
    expect(appendedElements.length,).toBe(1,);
    expect(toasts[0],).toEqual({ type: "success", message: "Export downloaded", },);
  });

  test("reports a failed export without downloading anything", async () => {
    handler = async () => new Response("nope", { status: 500, },);

    const host = freshHost();
    await host.exportAllData();

    expect(toasts[0],).toEqual({ type: "error", message: "Export failed", },);
    expect(clickedAnchors.length,).toBe(0,);
  });

  test("reports a failed export when the request throws", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const host = freshHost();
    await host.exportAllData();

    expect(toasts[0],).toEqual({ type: "error", message: "Export failed", },);
  });
},);

// ── importChats ─────────────────────────────────────────────────────

describeOrSkip("settings general importChats", () => {
  /** A fake file-input change event carrying one file. */
  function fileEvent(name: string, text: string,) {
    const input = { files: [{ name, text: async () => text, },], value: "selected", };
    return { event: { target: input, } as unknown as Event, input, };
  }

  test("posts the file text and confirms with a toast", async () => {
    handler = async () => Response.json({ chatId: "chat-1", },);
    const host = freshHost();
    const { event, input, } = fileEvent("chat.jsonl", "line-one",);

    await host.importChats(event,);

    expect(calls[0]?.url,).toBe("/api/v1/chats/import",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ content: "line-one", filename: "chat.jsonl", },);
    expect(input.value,).toBe("",);
    expect(toasts[0],).toEqual({ type: "success", message: "Import complete", },);
  });

  test("surfaces the server's readable error", async () => {
    handler = async () => Response.json({ error: "The file is empty.", }, { status: 400, },);
    const host = freshHost();

    await host.importChats(fileEvent("empty.json", "",).event,);

    expect(toasts[0],).toEqual({ type: "error", message: "The file is empty.", },);
  });

  test("reports a transport failure", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const host = freshHost();

    await host.importChats(fileEvent("chat.json", "{}",).event,);

    expect(toasts[0],).toEqual({ type: "error", message: "Import failed", },);
  });
},);

// ── onConfirmDeleteInput ─────────────────────────────────────────────

describe("settings general onConfirmDeleteInput", () => {
  test("keeps the delete button disabled until the phrase is typed", () => {
    deleteButton = { disabled: false, };

    const host = freshHost();
    host.confirmDeleteText = "DEL";
    host.onConfirmDeleteInput();
    expect(deleteButton.disabled,).toBe(true,);

    host.confirmDeleteText = "DELETE";
    host.onConfirmDeleteInput();
    expect(deleteButton.disabled,).toBe(false,);
  });

  test("does not fail when the button is absent", () => {
    deleteButton = null;

    const host = freshHost();
    expect(() => host.onConfirmDeleteInput()).not.toThrow();
  });
});

// ── deleteAllData ────────────────────────────────────────────────────

describe("settings general deleteAllData", () => {
  test("does nothing until the phrase is typed", async () => {
    const host = freshHost();
    host.confirmDeleteText = "delete";

    await host.deleteAllData();

    expect(calls.length,).toBe(0,);
    expect(confirmMessages.length,).toBe(0,);
  });

  test("does nothing when the confirmation is declined", async () => {
    confirmResult = false;
    const host = freshHost();
    host.confirmDeleteText = "DELETE";

    await host.deleteAllData();

    expect(calls.length,).toBe(0,);
    expect(confirmMessages[0],).toContain("permanently delete ALL your data",);
  });

  test("deletes the account when confirmed", async () => {
    const host = freshHost();
    host.confirmDeleteText = "DELETE";

    await host.deleteAllData();

    expect(calls[0]?.url,).toBe("/api/v1/users/me",);
    expect(calls[0]?.opts?.method,).toBe("DELETE",);
  });

  test("a failed delete is swallowed", async () => {
    handler = async () => new Response("nope", { status: 500, },);

    const host = freshHost();
    host.confirmDeleteText = "DELETE";

    await host.deleteAllData();

    expect(calls.length,).toBe(1,);
  });
});
