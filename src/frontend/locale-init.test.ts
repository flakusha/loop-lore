// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it as bunIt, } from "bun:test";

// Serial: tests swap globalThis document/localStorage per test — --concurrent interleaving breaks them.
const it = bunIt.serial;

const host = globalThis as unknown as {
  document?: { documentElement: { lang: string; dir: string } };
  localStorage?: Storage;
  currentLocale?: string;
};

const originalDocument = host.document;
const originalStorage = host.localStorage;
const originalLocale = host.currentLocale;

/** Install a server-rendered <html lang> plus an optional stored preference. */
function install(lang: string, saved?: string,): void {
  host.document = { documentElement: { lang, dir: lang === "ar" ? "rtl" : "ltr", }, };
  const store = new Map<string, string>();
  if (saved) { store.set("locale", saved,); }
  host.localStorage = {
    getItem: (key: string,) => store.get(key,) ?? null,
    setItem: (key: string, value: string,) => void store.set(key, String(value,),),
    removeItem: (key: string,) => void store.delete(key,),
    clear: () => store.clear(),
    key: (index: number,) => Array.from(store.keys(),)[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

afterEach(() => {
  host.document = originalDocument;
  host.localStorage = originalStorage;
  host.currentLocale = originalLocale;
},);

describe("locale-init first visit", () => {
  // Query-suffixed imports intentionally re-run this side-effect module per
  // case; a static import would evaluate once, before the DOM stubs exist.
  it("keeps the server lang when no locale is stored", async () => {
    install("ja",);
    const specJa: string = "./locale-init.ts?case=ja";
    await import(specJa);
    expect(host.document?.documentElement.lang,).toBe("ja",);
    expect(host.currentLocale,).toBe("ja",);
  });

  it("keeps an explicit stored preference over the server lang", async () => {
    install("ja", "de",);
    const specDe: string = "./locale-init.ts?case=de";
    await import(specDe);
    expect(host.document?.documentElement.lang,).toBe("de",);
    expect(host.currentLocale,).toBe("de",);
  });

  it("sets RTL direction for an Arabic server locale", async () => {
    install("ar",);
    const specAr: string = "./locale-init.ts?case=ar";
    await import(specAr);
    expect(host.document?.documentElement.dir,).toBe("rtl",);
    expect(host.currentLocale,).toBe("ar",);
  });

  it("resolves an auto pin to the server locale, never the sentinel", async () => {
    install("ja", "auto",);
    const specAuto: string = "./locale-init.ts?case=auto";
    await import(specAuto);
    expect(host.document?.documentElement.lang,).toBe("ja",);
    expect(host.currentLocale,).toBe("ja",);
  });
});
