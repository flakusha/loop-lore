/**
 * Frontend i18n tests
 */

import { afterEach, describe, expect, it, } from "bun:test";
import {
  applyDirection,
  DEFAULT_LOCALE,
  flattenTranslations,
  getSavedLocale,
  getSavedLocaleSelection,
  interpolate,
  resolveAutoLocale,
  resolveKey,
  saveLocale,
  SUPPORTED_LOCALES,
  type TranslationMap,
  UI_LOCALE_AUTO,
} from "./i18n";

describe("resolveKey", () => {
  it("resolves a simple key", () => {
    const map: TranslationMap = { greeting: "Hello", };
    expect(resolveKey(map, "greeting",),).toBe("Hello",);
  });

  it("resolves nested keys", () => {
    const map: TranslationMap = { auth: { login: "Log In", logout: "Log Out", }, };
    expect(resolveKey(map, "auth.login",),).toBe("Log In",);
    expect(resolveKey(map, "auth.logout",),).toBe("Log Out",);
  });

  it("returns undefined for missing keys", () => {
    const map: TranslationMap = { greeting: "Hello", };
    expect(resolveKey(map, "missing",),).toBeUndefined();
  });

  it("returns undefined for partial nested keys", () => {
    const map: TranslationMap = { auth: { login: "Log In", }, };
    expect(resolveKey(map, "auth",),).toBeUndefined();
  });
});

describe("flattenTranslations", () => {
  it("flattens nested structure", () => {
    const map: TranslationMap = {
      common: { save: "Save", cancel: "Cancel", },
      auth: { login: "Log In", },
    };

    const result = flattenTranslations(map,);

    expect(result.get("common.save",),).toBe("Save",);
    expect(result.get("common.cancel",),).toBe("Cancel",);
    expect(result.get("auth.login",),).toBe("Log In",);
  });

  it("handles empty map", () => {
    const result = flattenTranslations({},);
    expect(result.size,).toBe(0,);
  });
});

describe("interpolate", () => {
  it("replaces single placeholder", () => {
    expect(interpolate("Hello, {name}!", { name: "World", },),).toBe("Hello, World!",);
  });

  it("replaces multiple placeholders", () => {
    expect(
      interpolate("{greeting}, {name}! Welcome to {place}.", {
        greeting: "Hello",
        name: "World",
        place: "loop-lore",
      },),
    ).toBe("Hello, World! Welcome to loop-lore.",);
  });

  it("leaves missing placeholders unchanged", () => {
    expect(interpolate("Hello, {name}!", {},),).toBe("Hello, {name}!",);
  });

  it("handles empty params", () => {
    expect(interpolate("Hello, World!", {},),).toBe("Hello, World!",);
  });
});

describe("locale utilities", () => {
  it("has supported locales", () => {
    expect(SUPPORTED_LOCALES,).toContain("en",);
    expect(SUPPORTED_LOCALES,).toContain("es",);
    expect(SUPPORTED_LOCALES,).toContain("fr",);
    expect(SUPPORTED_LOCALES.length,).toBeGreaterThan(5,);
  });

  it("has English as default", () => {
    expect(DEFAULT_LOCALE,).toBe("en",);
  });
});

describe("getSavedLocale server-rendered fallback", () => {
  const host = globalThis as unknown as {
    document?: { documentElement: { lang: string; dir: string } };
    localStorage?: Storage;
  };

  const originalDocument = host.document;
  const originalStorage = host.localStorage;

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
  },);

  it("uses the server-rendered lang when nothing is stored", () => {
    install("ja",);
    expect(getSavedLocale(),).toBe("ja",);
  });

  it("keeps an explicit stored preference over the server lang", () => {
    install("ja", "de",);
    expect(getSavedLocale(),).toBe("de",);
  });

  it("derives RTL direction from the locale registry data", () => {
    install("ar",);
    expect(getSavedLocale(),).toBe("ar",);
    applyDirection("ar",);
    expect(host.document?.documentElement.dir,).toBe("rtl",);
    expect(host.document?.documentElement.lang,).toBe("ar",);
    applyDirection("fr",);
    expect(host.document?.documentElement.dir,).toBe("ltr",);
    expect(host.document?.documentElement.lang,).toBe("fr",);
  });
});

describe("auto locale selection", () => {
  const host = globalThis as unknown as {
    document?: { documentElement: { lang: string; dir: string }; cookie?: string };
    localStorage?: Storage;
    navigator?: { languages?: string[]; language?: string };
    currentLocale?: string;
  };

  const originals = {
    document: host.document,
    localStorage: host.localStorage,
    navigator: host.navigator,
    currentLocale: host.currentLocale,
  };

  function install(lang: string, saved?: string,): void {
    host.document = { cookie: "", documentElement: { lang, dir: "ltr", }, };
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
    host.document = originals.document;
    host.localStorage = originals.localStorage;
    host.navigator = originals.navigator;
    host.currentLocale = originals.currentLocale;
  },);

  it("treats a missing, auto, or invalid pin as auto, keeping the server locale", () => {
    install("ja",);
    expect(getSavedLocaleSelection(),).toBe(UI_LOCALE_AUTO,);
    expect(getSavedLocale(),).toBe("ja",);

    install("ja", "auto",);
    expect(getSavedLocaleSelection(),).toBe(UI_LOCALE_AUTO,);
    expect(getSavedLocale(),).toBe("ja",);

    install("ja", "not-a-locale",);
    expect(getSavedLocaleSelection(),).toBe(UI_LOCALE_AUTO,);
    expect(host.localStorage?.getItem("locale",),).toBeNull();
    expect(getSavedLocale(),).toBe("ja",);
  });

  it("honours an explicit pinned selection", () => {
    install("ja", "de",);
    host.navigator = { languages: ["fr",], language: "fr", };
    expect(getSavedLocaleSelection(),).toBe("de",);
    expect(getSavedLocale(),).toBe("de",);
  });

  it("resolves browser preferences through the shared matcher", () => {
    install("",);
    host.navigator = { languages: ["pt-BR", "en",], language: "pt-BR", };
    expect(resolveAutoLocale(),).toBe("pt",);
    expect(getSavedLocale(),).toBe("pt",);
  });

  it("saves an explicit pin to storage and the server cookie", () => {
    install("ja",);
    saveLocale("de",);
    expect(host.localStorage?.getItem("locale",),).toBe("de",);
    expect(host.document?.cookie,).toContain("ll_locale=de;",);
    expect(host.document?.documentElement.lang,).toBe("de",);
  });

  it("clears the stored pin and resolves an effective locale when saving auto", () => {
    install("de", "de",);
    host.navigator = {};
    saveLocale(UI_LOCALE_AUTO,);
    expect(host.localStorage?.getItem("locale",),).toBeNull();
    expect(host.document?.cookie,).toContain("ll_locale=;",);
    expect(host.document?.cookie,).toContain("max-age=0",);
    expect(host.document?.documentElement.lang,).toBe("de",);
    expect(host.currentLocale,).not.toBe(UI_LOCALE_AUTO,);
  });

  it("resolves saving auto html-first, not navigator-first", () => {
    install("ja", "de",);
    host.navigator = { languages: ["fr",], language: "fr", };
    saveLocale(UI_LOCALE_AUTO,);
    expect(host.currentLocale,).toBe("ja",);
    expect(host.document?.documentElement.lang,).toBe("ja",);
    expect(getSavedLocale(),).toBe("ja",);
  });
});
