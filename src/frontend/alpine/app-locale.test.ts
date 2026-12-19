// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";

const host = globalThis as unknown as Record<string, unknown>;

// install()/tests swap these globals and never restored them — leaked
// window/apiFetch/__localeStrings poisoned later files in a shared process.
const SWAPPED_KEYS = ["document", "localStorage", "window", "apiFetch", "__localeStrings", "app",] as const;
let savedGlobals: Map<string, unknown> | null = null;

beforeEach(() => {
  savedGlobals = new Map();
  for (const key of SWAPPED_KEYS) { savedGlobals.set(key, host[key],); }
},);

afterEach(() => {
  if (!savedGlobals) { return; }
  for (const [key, value,] of savedGlobals) {
    if (value === undefined) { delete host[key]; }
    else { host[key] = value; }
  }

  savedGlobals = null;
},);

interface AppState {
  currentLocale: string;
  localeMode: string;
  loadLocale: (locale: string,) => Promise<void>;
}

/** Install the DOM surface app.ts touches at import time. */
function install(lang: string,): void {
  host.document = {
    cookie: "",
    documentElement: { lang, dir: lang === "ar" ? "rtl" : "ltr", },
    body: { classList: { toggle: () => {}, }, },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({ style: {}, setAttribute: () => {}, }),
  };

  host.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };

  host.window = host;
}

describe("app catalog handoff", () => {
  // Query-suffixed imports intentionally re-evaluate the side-effect module so
  // each case sees its own server-rendered <html lang> at module load.
  it("keeps the server-injected catalog when the locale matches", async () => {
    install("ja",);
    const specMatch: string = "./app.ts?locale=match";
    await import(specMatch);

    const injected = { common: { save: "保存", }, };
    host.__localeStrings = injected;
    let fetched = false;
    host.apiFetch = async () => {
      fetched = true;
      return Response.json({ common: { save: "Save", }, },);
    };

    const state = (host.app as () => AppState)();
    expect(state.localeMode,).toBe("auto",);
    expect(state.currentLocale,).toBe("ja",);
    await state.loadLocale("ja",);
    expect(fetched,).toBe(false,);
    expect(host.__localeStrings,).toBe(injected,);
  });

  it("replaces the catalog when the requested locale differs", async () => {
    install("ja",);
    const specMismatch: string = "./app.ts?locale=mismatch";
    await import(specMismatch);

    host.__localeStrings = { common: { save: "保存", }, };

    host.apiFetch = async () => Response.json({ common: { save: "Save", }, },);

    const state = (host.app as () => AppState)();
    await state.loadLocale("de",);
    expect(host.__localeStrings,).toEqual({ common: { save: "Save", }, },);
  });
});
