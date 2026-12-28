// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { join, } from "node:path";
import { getSupportedLocales, } from "../../../i18n/locale-registry";
import { createI18nContext, } from "../../../middleware/i18n";
import { msg, renderMessage, sys, } from "./system-message";

/** Every quoted `sys("…")` / `msg("…")` key in the command and dispatch sources. */
function quotedMessageKeys(): string[] {
  const src = join(import.meta.dir, "../../..",);
  const roots = [join(src, "assistant/commands",), join(src, "routes/messages",),];
  const files = roots
    .flatMap((root,) =>
      readdirSync(root, { recursive: true, encoding: "utf8", },)
        .filter((name,) => name.endsWith(".ts",) && !name.endsWith(".test.ts",))
        .map((name,) => join(root, name,))
    );

  const keys = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, "utf8",).matchAll(/\b(?:sys|msg)\(\s*"([\w-]+(?:\.[\w-]+)+)"/g,)) {
      keys.add(match[1]!,);
    }
  }

  return [...keys,].sort();
}

/** Resolve a dotted key in a nested catalog, or undefined when a segment is missing. */
function catalogValue(catalog: unknown, key: string,): unknown {
  let node = catalog;
  for (const segment of key.split(".",)) {
    if (node === null || typeof node !== "object") { return undefined; }
    node = (node as Record<string, unknown>)[segment];
  }

  return node;
}

describe("renderMessage", () => {
  test("interpolates params, nested messages and newline-joined lists", () => {
    const text = renderMessage(
      msg("assistant.valves.invalidValues", {
        command: "x",
        problems: [msg("assistant.pipe.emptyStage", { stage: 1, },), "plain line",],
        expected: "--a",
      },),
      createI18nContext("de",).t,
    );

    expect(text,).toBe(
      "**Ungültige Argumente für /x:** **Pipe fehlgeschlagen:** Stufe 1 ist leer.\nplain line. Erwartet: --a",
    );
  });

  test("apply preview renders effect params per locale (en byte-identical, de translated)", () => {
    const preview = (t: ReturnType<typeof createI18nContext>["t"],) =>
      renderMessage(
        msg("assistant.apply.preview", {
          name: "Hall",
          id: "loc-1",
          changes: "- **description** → larger",
          effects: msg("assistant.apply.effects", {
            effects: [
              msg("assistant.apply.effectItem", { effect: msg("assistant.apply.effectWorld",), },),
            ],
          },),
          confirm: msg("assistant.apply.confirm",),
        },),
        t,
      );

    expect(preview(createI18nContext("en",).t,),).toBe(
      "**Update preview** — **Hall** [loc-1] will change:\n\n- **description** → larger\n" +
        "**Effects:**\n- Touches `updated_at` on the world row.\n" +
        "Confirm in the dialog to apply.",
    );

    const de = preview(createI18nContext("de",).t,);
    expect(de,).toContain("- Berührt `updated_at` der Weltzeile.",);
    expect(de,).not.toContain("Touches `updated_at` on the world row.",);
  });

  test("sys() renders the English catalog text beside the descriptor", () => {
    const result = sys("assistant.dispatch.permissionDeniedRole", { command: "roll", role: "owner", },);

    expect(result.systemMessage,).toBe('**Permission denied:** `/roll` requires the "owner" role.',);
    expect(result.systemMessageKey,).toEqual({
      key: "assistant.dispatch.permissionDeniedRole",
      params: { command: "roll", role: "owner", },
    },);
  });
});

describe("message catalog parity", () => {
  test("every quoted message key resolves in every locale catalog", () => {
    const localesDir = join(import.meta.dir, "../../../public/locales",);
    const missing: string[] = [];
    for (const locale of getSupportedLocales()) {
      const catalog = JSON.parse(readFileSync(join(localesDir, `${locale}.json`,), "utf8",),);
      for (const key of quotedMessageKeys()) {
        const value = catalogValue(catalog, key,);
        if (typeof value !== "string" || value.length === 0) { missing.push(`${locale}: ${key}`,); }
      }
    }

    expect(missing,).toEqual([],);
  });
});
