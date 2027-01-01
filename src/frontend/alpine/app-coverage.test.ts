// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, test, } from "bun:test";

const host = globalThis as unknown as Record<string, unknown>;

interface AppState {
  toasts: Array<{ type: string; msg: string; icon: string }>;
  currentTheme: string;
  currentLocale: string;
  localeMode: string;
  localeStrings: Record<string, unknown>;
  _keynavUnsub: (() => void) | null;
  __(key: string, fallback?: string,): string;
  init(): void;
  destroy(): void;
  applyTheme(themeId: string,): void;
  iconFor(type: string,): string;
  closeAllModals(): void;
  loadLocale(locale: string,): Promise<void>;
  toast(type: string, message: string,): void;
  setTheme(themeId: string,): void;
  getThemeName(): string;
  setLocale(localeId: string,): void;
  logout(): Promise<void>;
}

const originals = new Map<string, unknown>();
const remember = (...keys: string[]): void => {
  for (const key of keys) { originals.set(key, host[key],); }
};

afterEach(() => {
  for (const [key, value,] of originals) {
    if (value === undefined) { delete host[key]; }
    else { host[key] = value; }
  }

  originals.clear();
},);

test("app() covers locale handoff and cheap UI branches", async () => {
  remember(
    "document",
    "localStorage",
    "window",
    "app",
    "__localeStrings",
    "apiFetch",
    "location",
    "Alpine",
    "__THEMES",
    "__appInitCount",
    "currentLocale",
    "setTimeout",
    "addEventListener",
    "removeEventListener",
  );

  const store = new Map<string, string>();
  let assigned = "";
  host.document = {
    cookie: "",
    documentElement: { lang: "en", dir: "ltr", },
    body: { classList: { toggle: () => {}, }, },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (selector: string,) => selector.startsWith("#theme-",) ? { disabled: false, } : null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({ style: {}, setAttribute: () => {}, }),
  };

  host.localStorage = {
    getItem: (key: string,) => store.get(key,) ?? null,
    setItem: (key: string, value: string,) => {
      store.set(key, value,);
    },
    removeItem: (key: string,) => {
      store.delete(key,);
    },
  };

  host.window = host;
  host.location = {
    pathname: "/views/chat",
    assign: (url: string,) => {
      assigned = url;
    },
  };

  host.addEventListener = () => {};
  host.removeEventListener = () => {};
  host.apiFetch = async () => Response.json({ common: { save: "Save", }, },);
  host.setTimeout = () => 0;
  host.__THEMES = [{ id: "dark", name: "Dark", }, { id: "no-icons", name: "No icons", },];

  const spec: string = "./app.ts?coverage=1";
  await import(spec);
  const state = (host.app as () => AppState)();

  state.init();
  state.destroy();
  expect(host.__appInitCount,).toBe(1,);
  expect(state.localeMode,).toBe("auto",);

  state.localeStrings = { common: { save: "Save", }, } as unknown as Record<string, unknown>;
  expect(state.__("common.save",),).toBe("Save",);
  expect(state.__("missing.key", "fallback",),).toBe("fallback",);
  expect(state.__("missing.key",),).toBe("missing.key",);

  state.applyTheme("dark",);
  state.applyTheme("unknown",);
  state.setTheme("dark",);
  expect(state.getThemeName(),).toBe("Dark",);
  state.currentTheme = "unknown";
  expect(state.getThemeName(),).toBe("Default",);
  expect(store.get("theme-preference",),).toBe("dark",);

  expect(state.iconFor("success",),).toBe("✓",);
  expect(state.iconFor("other",),).toBe("ℹ",);

  const ui = { open: true, count: 1, };
  host.Alpine = { store: () => ui, };
  state.closeAllModals();
  expect(ui.open,).toBe(false,);
  expect(ui.count,).toBe(1,);
  host.Alpine = undefined;
  state.closeAllModals();

  state.toast("info", "hello",);
  expect(state.toasts[0]?.type,).toBe("info",);
  expect(state.toasts[0]?.icon,).toBe("ℹ",);

  state.setLocale("ar",);
  expect(state.currentLocale,).toBe("ar",);
  expect(state.localeMode,).toBe("ar",);
  state.setLocale("auto",);
  expect(state.localeMode,).toBe("auto",);
  expect(state.currentLocale,).toBe("ar",);
  await state.loadLocale("ar",);
  await state.logout();
  expect(assigned,).toBe("/views/login",);
});
