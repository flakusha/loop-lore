// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** TUI locale selection and the shared `tui.*` key set across catalogs. */
import { afterEach, describe, expect, it, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { setTuiLocale, tuiConfiguredLocale, tuiT, } from "./i18n";

const LOCALES = ["en", "ru", "zh", "de", "es", "fr", "ja", "ko", "pt", "ar",] as const;
const savedLocale = process.env.LOOP_LORE_LOCALE;

afterEach(() => {
  setTuiLocale(undefined,);
  if (savedLocale === undefined) { delete process.env.LOOP_LORE_LOCALE; }
  else { process.env.LOOP_LORE_LOCALE = savedLocale; }
},);

function tuiKeys(value: Record<string, unknown>, prefix = "",): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, leaf,] of Object.entries(value,)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof leaf === "string") { out.set(full, leaf,); }
    else if (leaf && typeof leaf === "object") {
      for (const [nested, text,] of tuiKeys(leaf as Record<string, unknown>, full,)) {
        out.set(nested, text,);
      }
    }
  }

  return out;
}

function catalog(locale: string,): Map<string, string> {
  const raw = readFileSync(join(import.meta.dir, "../public/locales", `${locale}.json`,), "utf8",);
  const parsed = JSON.parse(raw,) as Record<string, Record<string, unknown>>;
  return tuiKeys(parsed.tui!,);
}

function placeholders(text: string,): string[] {
  return [...text.matchAll(/\{([^{}]+)\}/g,),].map((match,) => match[1]!).sort();
}

describe("tuiT", () => {
  it("falls back to en for unset or invalid locales", () => {
    delete process.env.LOOP_LORE_LOCALE;
    const english = tuiT("tui.ready",);
    expect(english,).toContain("? help",);
    process.env.LOOP_LORE_LOCALE = "xx";
    expect(tuiT("tui.ready",),).toBe(english,);
  });

  it("uses [tui].locale when env is unset, and lets env win", () => {
    delete process.env.LOOP_LORE_LOCALE;
    const english = tuiT("tui.ready",);
    setTuiLocale("de",);
    const german = tuiT("tui.ready",);
    expect(german,).not.toBe(english,);
    process.env.LOOP_LORE_LOCALE = "en";
    expect(tuiT("tui.ready",),).toBe(english,);
    setTuiLocale("xx",);
    expect(tuiT("tui.ready",),).toBe(english,);
  });

  it("uses a validated env locale and interpolates without throwing", () => {
    const english = tuiT("tui.ready",);
    process.env.LOOP_LORE_LOCALE = " DE ";
    expect(tuiT("tui.ready",),).not.toBe(english,);
    expect(tuiT("tui.adminFooter", { url: "http://localhost:3000/admin", },),).toContain(
      "http://localhost:3000/admin",
    );

    expect(tuiT("tui.does.not.exist",),).toBe("tui.does.not.exist",);
  });

  it("keeps the tui key and placeholder sets identical across all catalogs", () => {
    const source = catalog("en",);
    const sourceKeys = [...source.keys(),].sort();
    expect(sourceKeys.length,).toBeGreaterThan(10,);
    for (const locale of LOCALES) {
      const translated = catalog(locale,);
      expect([...translated.keys(),].sort(),).toEqual(sourceKeys,);
      for (const [key, text,] of source) {
        expect(placeholders(translated.get(key,)!,),).toEqual(placeholders(text,),);
        if (locale !== "en") { expect(translated.get(key,),).not.toBe(text,); }
      }
    }
  });
});

describe("tuiConfiguredLocale", () => {
  it("prefers validated env over [tui].locale and falls back to undefined", () => {
    delete process.env.LOOP_LORE_LOCALE;
    expect(tuiConfiguredLocale(),).toBeUndefined();
    setTuiLocale("de",);
    expect(tuiConfiguredLocale(),).toBe("de",);
    process.env.LOOP_LORE_LOCALE = " FR ";
    expect(tuiConfiguredLocale(),).toBe("fr",);
    process.env.LOOP_LORE_LOCALE = "xx";
    expect(tuiConfiguredLocale(),).toBe("de",);
  });
});
