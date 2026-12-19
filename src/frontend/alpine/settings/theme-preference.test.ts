// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for applyThemePreference: unknown ids are ignored, known
 * ids toggle the matching stylesheet link and the no-icons body class.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { applyThemePreference, } from "./api";

const host = globalThis as unknown as Record<string, unknown>;
const doc = globalThis as unknown as { document: unknown };
const originalDocument = doc.document;
const originalThemes = host["__THEMES"];

interface LinkStub {
  disabled: boolean;
}

function installDom(links: Record<string, LinkStub>, toggles: Array<{ token: string; force: boolean }>,): void {
  host["__THEMES"] = [
    { id: "dark", name: "Dark", },
    { id: "no-icons", name: "No icons", },
  ];

  (globalThis as Record<string, unknown>)["document"] = {
    querySelector: (selector: string,) => links[selector] ?? null,
    body: {
      classList: {
        toggle: (token: string, force?: boolean,) => {
          toggles.push({ token, force: force ?? false, },);
        },
      },
    },
  };
}

afterEach(() => {
  doc.document = originalDocument;
  if (originalThemes === undefined) { delete host["__THEMES"]; }
  else { host["__THEMES"] = originalThemes; }
},);

describe("applyThemePreference", () => {
  test("ignores unknown theme ids", () => {
    const toggles: Array<{ token: string; force: boolean }> = [];
    const links: Record<string, LinkStub> = {
      "#theme-dark": { disabled: false, },
      "#theme-no-icons": { disabled: false, },
    };

    installDom(links, toggles,);

    applyThemePreference("unknown",);

    expect(links["#theme-dark"]?.disabled,).toBe(false,);
    expect(links["#theme-no-icons"]?.disabled,).toBe(false,);
    expect(toggles,).toEqual([],);
  });

  test("enables the matching link and toggles the no-icons class", () => {
    const toggles: Array<{ token: string; force: boolean }> = [];
    const links: Record<string, LinkStub> = {
      "#theme-dark": { disabled: true, },
      "#theme-no-icons": { disabled: false, },
    };

    installDom(links, toggles,);

    applyThemePreference("dark",);

    expect(links["#theme-dark"]?.disabled,).toBe(false,);
    expect(links["#theme-no-icons"]?.disabled,).toBe(true,);
    expect(toggles,).toEqual([{ token: "theme-no-icons", force: false, },],);
  });

  test("marks the no-icons body class for the no-icons theme", () => {
    const toggles: Array<{ token: string; force: boolean }> = [];
    installDom({ "#theme-dark": { disabled: false, }, "#theme-no-icons": { disabled: true, }, }, toggles,);

    applyThemePreference("no-icons",);

    expect(toggles,).toEqual([{ token: "theme-no-icons", force: true, },],);
  });
});
